/**
 * Decodes `Lit` word-part text and detects unquoted glob metacharacters.
 * mvdan/sh's `Lit.Value` is raw source text for ordinary backslash escapes
 * — a non-quoted backslash and the character it escapes both remain in
 * `Lit.Value` exactly as written, undecoded (verified empirically; see
 * `test/analyze-resolve-word.test.ts`) — so this module performs the two
 * context-dependent decodings Bash defines for a `Lit` depending on whether
 * it is a direct child of a `Word` ("unquoted") or nested inside a `DblQuoted`
 * ("double-quoted"). `Lit.Value` can also contain a backslash-newline line
 * continuation after an escaped backslash. Both decoders remove any such
 * continuation that remains in the literal value.
 *
 * @see https://www.gnu.org/software/bash/manual/bash.html#Escape-Character
 * @see https://www.gnu.org/software/bash/manual/bash.html#Double-Quotes
 * @see https://www.gnu.org/software/bash/manual/bash.html#Pattern-Matching
 * @internal
 */

import type { ResolveWordOptions } from "./resolve-word.js";

/**
 * Unescaped characters with glob meaning across dialects: `*` and `?`.
 * Zsh pattern groups and qualifiers are enabled separately. Bracket expressions
 * (`[...]`) are handled separately by {@link decodeUnquotedLit}'s
 * `brackets` output, since — per POSIX 2.13.1 and Bash §3.5.8.1 — a lone
 * unquoted `[` is only glob-significant when a later unquoted `]` closes
 * it (`a[bc` with no closing bracket is a *literal* filename in Bash,
 * while `a[bc]` is a pattern), and that closing `]` may live in a
 * different, concatenated `Lit` part of the same `Word` (see
 * `resolveWord`'s cross-part bracket scan).
 */
const GLOB_METACHARACTERS: ReadonlySet<string> = new Set(["*", "?"]);

/** The two characters {@link decodeUnquotedLit} tracks for cross-part bracket-expression detection. */
const BRACKET_CHARACTERS: ReadonlySet<string> = new Set(["[", "]"]);

/**
 * The result of decoding a `Lit` part that is a direct (unquoted) child of
 * a `Word`.
 *
 * @internal
 */
export interface UnquotedLitResult {
  /** The decoded literal text (escapes resolved, glob chars included verbatim). */
  readonly text: string;
  /** An unescaped character with possible glob meaning. */
  readonly hasGlob: boolean;
  /** An unescaped opening or closing brace in the literal payload. */
  readonly hasBrace: boolean;
  /**
   * Every unescaped `[` or `]` in `raw`, concatenated in source order (e.g.
   * `raw`'s unescaped occurrences in `"a[b]c]"` yield `"[]]"`). A caller
   * assembling a `Word`'s full bracket-expression classification
   * concatenates this across all of a word's top-level `Lit` parts, in
   * part order, then checks for a `[` with a later `]` — see
   * `resolveWord`'s bracket scan and POSIX 2.13.1 / Bash §3.5.8.1.
   */
  readonly brackets: string;
}

/**
 * Decodes a `Lit` part's raw value when it is an unquoted, direct child of
 * a `Word` (not nested inside `DblQuoted`). Per Bash Reference Manual
 * §3.1.2.1, "Escape Character": a non-quoted backslash preserves the
 * literal value of the very next character, except that backslash-newline
 * is a continuation and both characters are removed. Escaping a glob
 * metacharacter or bracket character suppresses its special meaning, so
 * `hasGlob` and `brackets` only ever reflect *unescaped* occurrences.
 * The caller decides whether filename generation can occur in the word's
 * enclosing syntax. When Zsh's EXTENDED_GLOB may be active, unescaped `#`
 * and `^` are also pattern operators.
 *
 * @internal
 */
export function decodeUnquotedLit(
  raw: string,
  dialect?: ResolveWordOptions["dialect"],
  zshExtendedGlob = false,
): UnquotedLitResult {
  let text = "";
  let hasGlob = false;
  let hasBrace = false;
  let brackets = "";
  const zshPatterns = dialect === undefined || dialect === "zsh";
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next !== "\n") {
        text += next;
      }
      i += 2;
      continue;
    }
    if (ch === "\\" && (dialect === "zsh" || dialect === "mksh")) break;
    if (
      GLOB_METACHARACTERS.has(ch) ||
      (zshPatterns && ch === "(") ||
      (zshPatterns && zshExtendedGlob && (ch === "#" || ch === "^")) ||
      (dialect === "zsh" && ch === "<" && /^<\d*-\d*>/.test(raw.slice(i)))
    ) {
      hasGlob = true;
    }
    if (BRACKET_CHARACTERS.has(ch)) {
      brackets += ch;
    }
    hasBrace ||= ch === "{" || ch === "}";
    text += ch;
    i += 1;
  }
  return { text, hasGlob, hasBrace, brackets };
}

/** Characters that a backslash can escape inside double quotes. */
const DBLQUOTED_ESCAPABLE: ReadonlySet<string> = new Set([
  "$",
  "`",
  '"',
  "\\",
  "\n",
]);

/**
 * Decodes a `Lit` part's raw value when nested inside a `DblQuoted`. Per
 * Bash Reference Manual §3.1.2.3, "Double Quotes": inside double quotes, a
 * backslash retains its special meaning only when followed by `$`, `` ` ``,
 * `"`, `\`, or newline. Backslash-newline is a continuation and both
 * characters are removed. Before other characters, the backslash stays
 * literal. Double-quoted `Lit` text does not contribute to a word's glob
 * classification because quoting suppresses filename expansion.
 *
 * @internal
 */
export function decodeDblQuotedLit(raw: string): string {
  let text = "";
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (DBLQUOTED_ESCAPABLE.has(next)) {
        if (next !== "\n") {
          text += next;
        }
        i += 2;
        continue;
      }
    }
    text += ch;
    i += 1;
  }
  return text;
}
