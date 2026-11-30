/**
 * Decodes `$'...'` ANSI-C quoting within an explicit Unicode-text domain.
 * Unicode escapes support non-NUL ASCII scalars. The shell locale determines
 * the encoding of other scalars. Byte escapes require non-NUL ASCII. Literal
 * Unicode characters in the quoted part already carry text from the AST.
 *
 * mvdan/sh's parser does **not** perform this decoding: for a `SglQuoted`
 * word part with `Dollar: true`, the upstream `Value` field is the raw,
 * un-decoded source text between the quotes (verified empirically against
 * mvdan.cc/sh/v3 v3.13.1 — see `test/analyze-resolve-word.test.ts`'s module
 * comment for how this was confirmed). Bash, Zsh and mksh share common
 * escapes and differ in control notation, hex escape length and unknown
 * escapes.
 *
 * @see https://www.gnu.org/software/bash/manual/bash.html#ANSI_002dC-Quoting
 * @internal
 */

import type { ResolveWordOptions } from "./resolve-word.js";

/**
 * Hex digit predicate for `\xHH`/`\uHHHH`/`\UHHHHHHHH`. `ch` is expected to
 * come from `String.prototype.charAt`, which returns `''` (never
 * `undefined`) past the end of the string — `''` correctly fails this test,
 * so callers don't need a separate bounds check.
 */
function isHexDigit(ch: string): boolean {
  return /^[0-9a-fA-F]$/.test(ch);
}

/** Octal digit predicate for `\nnn`; see {@link isHexDigit}'s `charAt` note. */
function isOctalDigit(ch: string): boolean {
  return ch.length === 1 && ch >= "0" && ch <= "7";
}

/**
 * The highest Unicode scalar value `\uHHHH`/`\UHHHHHHHH` can validly decode
 * to. `\uHHHH` (max 4 hex digits, i.e. `0xFFFF`) can never exceed this, but
 * `\UHHHHHHHH` (up to 8 hex digits, i.e. up to `0xFFFFFFFF`) routinely does.
 *
 * The Bash Reference Manual's ANSI-C Quoting table documents `\UHHHHHHHH`
 * only as "the Unicode ... character whose value is the hexadecimal value
 * HHHHHHHH" — it does not say what happens when that value has no
 * corresponding Unicode character (i.e. is greater than `U+10FFFF`, the
 * highest code point Unicode defines). Real bash's behavior for this case
 * is undocumented and not a reasonable decode target: it falls back to a
 * pre-RFC-3629, up-to-6-byte "UTF-8-like" bit-packing with no range
 * validation (confirmed empirically — e.g. `$'\U00110000'` produces the
 * raw byte sequence `f4 90 80 80`, which is not valid UTF-8 text, and
 * `$'\UFFFFFFFF'` produces no output at all, exit 0). Neither of those is
 * representable as an exact JavaScript string, so this module does **not**
 * fall back to treating the escape as literal, un-decoded text the way it
 * does for other unrecognized escapes — that would silently claim a
 * `static: true` exact text that real bash never produces (a false
 * static). Surrogate values U+D800..U+DFFF likewise emit invalid UTF-8 bytes
 * in Bash, even though JavaScript permits lone UTF-16 code units. Two separate
 * surrogate escapes are encoded separately, not combined into a scalar.
 * Instead, {@link decodeAnsiCString} reports a non-scalar
 * `\u`/`\U` as *unrepresentable* via {@link AnsiCDecodeResult}, and
 * `resolveWord` propagates that as `{ static: false, reason: 'unsupported' }`
 * for the whole word. Completed classification does not pass a non-scalar to
 * `String.fromCodePoint` and fabricate a semantic `RangeError`. Operational
 * observation failures, including copy and binding refusals, still propagate.
 *
 * @see https://www.gnu.org/software/bash/manual/bash.html#ANSI_002dC-Quoting
 */
const MAX_UNICODE_CODE_POINT = 0x10ffff;

/** UTF-16 reserves this interval for code units; those values are not Unicode scalar text. */
const SURROGATE_START = 0xd800;
/** Inclusive upper boundary of the non-scalar surrogate interval. */
const SURROGATE_END = 0xdfff;

/** Only scalar values have the exact Unicode-text meaning this decoder promises. */
function isUnicodeScalar(value: number): boolean {
  return (
    value <= MAX_UNICODE_CODE_POINT &&
    (value < SURROGATE_START || value > SURROGATE_END)
  );
}

/** Byte-oriented escapes have exact Unicode meaning only for non-NUL ASCII bytes. */
function isSupportedByte(value: number): boolean {
  return value > 0 && value < 0x80;
}

/**
 * Greedily consumes up to `maxDigits` hex digits starting at `start`,
 * returning the parsed numeric value and how many digits were consumed (`0`
 * if none were valid).
 */
function readHexDigits(
  source: string,
  start: number,
  maxDigits: number,
): { readonly value: number; readonly length: number } {
  let digits = "";
  let index = start;
  while (digits.length < maxDigits) {
    const ch = source.charAt(index);
    if (!isHexDigit(ch)) {
      break;
    }
    digits += ch;
    index += 1;
  }
  return {
    value: digits.length > 0 ? parseInt(digits, 16) : 0,
    length: digits.length,
  };
}

/**
 * Greedily consumes up to `maxDigits` octal digits starting at `start`,
 * returning the parsed numeric value and how many digits were consumed.
 */
function readOctalDigits(
  source: string,
  start: number,
  maxDigits: number,
): { readonly value: number; readonly length: number } {
  let digits = "";
  let index = start;
  while (digits.length < maxDigits) {
    const ch = source.charAt(index);
    if (!isOctalDigit(ch)) {
      break;
    }
    digits += ch;
    index += 1;
  }
  return {
    value: digits.length > 0 ? parseInt(digits, 8) : 0,
    length: digits.length,
  };
}

/**
 * Supported Unicode text or the reason the shell output cannot be determined
 * as exact text. Non-ASCII Unicode scalars depend on the shell locale. NUL,
 * non-ASCII byte escapes and non-scalar Unicode escapes are unsupported.
 *
 * @internal
 */
export type AnsiCDecodeResult =
  | { readonly ok: true; readonly text: string }
  | {
      readonly ok: false;
      readonly reason: "locale" | "unsupported";
      readonly truncatesWord?: true;
    };

/**
 * Decodes the raw inner text of a `$'...'` string. Bash follows the
 * Reference Manual §3.1.2.4, "ANSI-C Quoting". `raw` is the text between
 * the quotes (mvdan/sh's `SglQuoted.Value` for a `Dollar: true` node),
 * exactly as it appears in source — not yet interpreted in any way.
 *
 * Recognized escapes: `\a \b \e \E \f \n \r \t \v \\ \' \" \?`, octal
 * `\nnn` (one to three digits), hex `\xHH` (one or two digits), Unicode
 * `\uHHHH` (one to four digits) and `\UHHHHHHHH` (one to eight digits), and
 * control-character `\cX`. Bash preserves unknown escapes. Zsh and mksh
 * remove the backslash from an unknown escape. Zsh uses `\C-X` for controls,
 * and mksh consumes all the hex digits of `\x`. The mksh decoder records a
 * NUL even after an earlier non-ASCII escape made the exact text uncertain.
 *
 * @internal
 */
function decodeDialectAnsiCString(
  raw: string,
  dialect: "bash" | "mksh" | "zsh",
): AnsiCDecodeResult {
  let text = "";
  let failure: "locale" | "unsupported" | undefined;
  const nulResult = (): AnsiCDecodeResult =>
    dialect === "mksh"
      ? { ok: false, reason: "unsupported", truncatesWord: true }
      : { ok: false, reason: "unsupported" };
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch !== "\\" || i + 1 >= raw.length) {
      // `i < raw.length` (the while guard) means indexing here is always
      // in-bounds and `ch` is a real character, not `undefined`.
      if (ch === "\0") return nulResult();
      text += ch;
      i += 1;
      continue;
    }
    // `i + 1 < raw.length` was just confirmed above, so this index is safe.
    const next = raw[i + 1];
    switch (next) {
      case "a":
        text += "\x07";
        i += 2;
        break;
      case "b":
        text += "\x08";
        i += 2;
        break;
      case "e":
      case "E":
        text += "\x1b";
        i += 2;
        break;
      case "f":
        text += "\x0c";
        i += 2;
        break;
      case "n":
        text += "\n";
        i += 2;
        break;
      case "r":
        text += "\r";
        i += 2;
        break;
      case "t":
        text += "\t";
        i += 2;
        break;
      case "v":
        text += "\x0b";
        i += 2;
        break;
      case "\\":
        text += "\\";
        i += 2;
        break;
      case "'":
        text += "'";
        i += 2;
        break;
      case '"':
        text += '"';
        i += 2;
        break;
      case "?":
        text += "?";
        i += 2;
        break;
      case "x": {
        const { value, length } = readHexDigits(
          raw,
          i + 2,
          dialect === "mksh" ? raw.length : 2,
        );
        if (length === 0) {
          if (dialect === "zsh") return nulResult();
          if (dialect === "bash") text += ch;
          i += 1;
          break;
        }
        if (value === 0) return nulResult();
        if (!isSupportedByte(value)) {
          if (dialect !== "mksh") return { ok: false, reason: "unsupported" };
          failure ??= isUnicodeScalar(value) ? "locale" : "unsupported";
        } else {
          text += String.fromCharCode(value);
        }
        i += 2 + length;
        break;
      }
      case "u":
      case "U": {
        const { value, length } = readHexDigits(
          raw,
          i + 2,
          next === "u" ? 4 : 8,
        );
        if (length === 0) {
          // Not a recognized numeric escape (no valid hex digit at all):
          // leave un-decoded, same as any other unrecognized escape.
          if (dialect === "zsh") return nulResult();
          if (dialect === "bash") text += ch;
          i += 1;
          break;
        }
        if (value === 0) return nulResult();
        if (!isUnicodeScalar(value)) {
          // A syntactically recognized escape can still name a non-scalar
          // value. Report uncertainty for the whole word instead of encoding
          // a replacement or merging independent surrogate escapes.
          if (dialect !== "mksh") return { ok: false, reason: "unsupported" };
          failure ??= "unsupported";
        } else if (!isSupportedByte(value)) {
          if (dialect !== "mksh") return { ok: false, reason: "locale" };
          failure ??= "locale";
        } else {
          text += String.fromCharCode(value);
        }
        i += 2 + length;
        break;
      }
      case "C":
      case "c": {
        const zshControl =
          dialect === "zsh" && next === "C" && raw[i + 2] === "-";
        const control = zshControl || (dialect !== "zsh" && next === "c");
        const operandStart = i + (zshControl ? 3 : 2);
        const controlChar = raw.charAt(operandStart);
        if (!control || controlChar === "") {
          if (dialect === "bash") text += ch;
          i += 1;
          break;
        }
        const operand = controlChar.charCodeAt(0);
        if (operand > 0x7f) {
          if (dialect !== "mksh") return { ok: false, reason: "unsupported" };
          failure ??= "unsupported";
        } else {
          const code = controlChar === "?" ? 0x7f : operand & 0x1f;
          if (code === 0) return nulResult();
          text += String.fromCharCode(code);
        }
        // A doubled backslash is one control operand.
        i =
          operandStart +
          (controlChar === "\\" && raw[operandStart + 1] === "\\" ? 2 : 1);
        break;
      }
      default:
        if (isOctalDigit(next)) {
          const { value, length } = readOctalDigits(raw, i + 1, 3);
          // Bash stores octal escape results as bytes, including modulo-256 wrapping.
          const byte = value & 0xff;
          if (byte === 0) return nulResult();
          if (!isSupportedByte(byte)) {
            if (dialect !== "mksh") return { ok: false, reason: "unsupported" };
            failure ??= "unsupported";
          } else {
            text += String.fromCharCode(byte);
          }
          i += 1 + length;
        } else {
          // Zsh's meta-character notation can emit non-ASCII bytes.
          if (dialect === "zsh" && next === "M" && raw[i + 2] === "-") {
            return { ok: false, reason: "unsupported" };
          }
          if (dialect === "bash") text += ch;
          i += 1;
        }
    }
  }
  return failure === undefined
    ? { ok: true, text }
    : { ok: false, reason: failure };
}

/**
 * Uses the selected shell's escape rules. In the cross-shell mode, exact text
 * requires agreement between the shells that represent this syntax as ANSI-C
 * quoting. Dash syntax normally arrives as an ordinary quoted part after a
 * literal dollar sign.
 *
 * @internal
 */
export function decodeAnsiCString(
  raw: string,
  dialect?: ResolveWordOptions["dialect"],
): AnsiCDecodeResult {
  if (dialect === "posix") {
    return raw.includes("'")
      ? { ok: false, reason: "unsupported" }
      : { ok: true, text: "$" + raw };
  }
  if (dialect !== undefined) return decodeDialectAnsiCString(raw, dialect);
  const bash = decodeDialectAnsiCString(raw, "bash");
  if (!raw.includes("\\") && !raw.includes("\0")) return bash;
  const mksh = decodeDialectAnsiCString(raw, "mksh");
  if (!mksh.ok && mksh.truncatesWord) {
    return {
      ok: false,
      reason: bash.ok ? "unsupported" : bash.reason,
      truncatesWord: true,
    };
  }
  if (!bash.ok) return bash;
  const zsh = decodeDialectAnsiCString(raw, "zsh");
  return mksh.ok && zsh.ok && bash.text === mksh.text && bash.text === zsh.text
    ? bash
    : { ok: false, reason: "unsupported" };
}
