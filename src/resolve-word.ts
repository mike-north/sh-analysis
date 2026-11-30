/** Resolves faithful upstream word records without evaluating shell expansions. */
import { nodeEnd, nodePos, walk } from "sh-ast";
import type {
  ArithmExp,
  CmdSubst,
  DblQuoted,
  Node,
  ParamExp,
  SyntaxPos,
  Word,
} from "sh-ast";
import { observeBraces } from "./brace-observation.js";
import { decodeAnsiCString } from "./ansi-c-escapes.js";
import { decodeDblQuotedLit, decodeUnquotedLit } from "./decode-lit.js";
import { nodeArray } from "./node-helpers.js";

/**
 * Why a {@link resolveWord} result is `static: false`: the word's exact
 * value cannot be classified as one reliably known literal word.
 *
 * - `'expansion'` — the word contains a `ParamExp` (`$x`, `${x}`), a
 *   `CmdSubst` (command substitution, either `$(...)` or backtick form), an
 *   `ArithmExp` (`$((expr))`), or a `ProcSubst` (`<(cmd)`/`>(cmd)`) part:
 *   its value depends on program state (variables, command output, process
 *   substitution) that only exists at run time. Zsh's leading unquoted
 *   equals expansion also depends on runtime command lookup.
 * - `'tilde'` — an unquoted, unescaped `~` can trigger tilde expansion.
 *   This includes a word-initial tilde, plus eligible tildes after `:` in assignment values
 *   or after `=` or `:` in assignment-shaped command arguments. The result
 *   depends on the environment or user database. See
 *   {@link ResolveWordOptions.context} for the applicable positions.
 * - `'glob'` — an `ExtGlob` part or possible filename generation from
 *   unquoted literal text. The literal check recognizes unescaped `*`,
 *   `?`, and Zsh's `(` for pattern groups or qualifiers and `<1-3>` style
 *   numeric ranges. It also recognizes
 *   a bracket expression when an unquoted `[` has a later unquoted `]`
 *   in the same word. The result depends on the filesystem at run time.
 * - `'brace'` — the word contains a `BraceExp` part or the pinned upstream
 *   `syntax.SplitBraces` produces one on a private observation copy (Bash
 *   Reference Manual §3.5.1, "Brace Expansion"). Parser output is unchanged.
 *   This reports potential expansion in supporting dialects; a bare Word has
 *   no dialect or shell-option state, so even POSIX-parsed words receive the
 *   conservative classification. It does not claim POSIX sh expands braces.
 * - `'locale'` — the word contains an ANSI-C Unicode escape for a non-ASCII
 *   scalar, whose output depends on the shell locale, or a `$"..."` string
 *   translated using the current locale's catalog (Bash Reference Manual
 *   §3.1.2.5, "Locale-Specific Translation"). For a locale-translated string,
 *   the analyzer checks its `DblQuoted.Dollar` flag before visiting any
 *   children, so `$"hi $x"` reports `'locale'`.
 * - `'unsupported'` — the input cannot support an exact Unicode-text claim:
 *   a literal contains a backslash whose meaning depends on missing context;
 *   an escape crosses caller-constructed word-part boundaries; a brace candidate
 *   has escape handling this analyzer cannot trust; a word contains nil/typed
 *   nil parts or byte-valued strings; measured quote spans show missing bytes;
 *   measured positions show a continuation immediately after a dollar; or ANSI-C
 *   quoting produces NUL, non-ASCII byte escapes, or non-scalar Unicode escapes
 *   (U+D800..U+DFFF or values above
 *   U+10FFFF, such as `$'\\uD800'` and `$'\\UFFFFFFFF'`). This analyzer
 *   reports exact text only for escapes whose output can be represented
 *   faithfully as a JavaScript string.
 *
 * Reason descriptions do not establish universal precedence among features.
 * Whole-word `unsupported` preflight takes precedence even when a caller has
 * already supplied a `BraceExp`: an escape crossing parts can invalidate the
 * apparent quoting boundaries, and an escape-uncertain brace candidate remains
 * uncertain. A known `BraceExp` remains observable alongside independently
 * quoted literals and escapes with known quoting rules. After preflight, an
 * earlier uncertainty can determine the result before visiting that part.
 *
 * This union may grow in a **minor** release — new mvdan/sh word-part node
 * types, or new statically-shaped-but-dynamic categories, can add new reason
 * strings without that being a breaking change. It is deliberately not
 * sealed against extension elsewhere in the codebase. A reason string this
 * version of the package doesn't yet know about only ever accompanies
 * `static: false`, never changes the meaning of `static: true`, so runtime
 * consumers that only branch on `.static` are safe by construction across
 * such additions; an exhaustive compile-time `switch` over `.reason` should
 * still include a `default` case to stay forward-compatible.
 *
 * @public
 */
export type WordResolutionReason =
  "expansion" | "tilde" | "glob" | "brace" | "locale" | "unsupported";

/**
 * The result of statically resolving a `Word` node's text. Reports facts
 * only — never a safety verdict, never a hardcoded command/wrapper list.
 * `static: false` ("unknowable") is a first-class, valid result, not an
 * error condition.
 *
 * @public
 */
export type WordResolution =
  | {
      /** The word is a compile-time-known string. */
      readonly static: true;
      /** The word's exact resolved text (quotes and escapes removed). */
      readonly text: string;
    }
  | {
      /** The word has potential expansion or cannot be resolved reliably by this analyzer. */
      readonly static: false;
      /** Why this word cannot be statically resolved. */
      readonly reason: WordResolutionReason;
    };

/**
 * Options controlling word observations and escape decoding.
 *
 * @public
 */
export interface ResolveWordOptions {
  /**
   * Which grammar position `word` occupies. All positions allow
   * tilde expansion at the start of the word.
   *
   * - `'command-argument'` — a simple-command word. In normal Bash mode,
   *   assignment-shaped arguments can expand tilde after the assignment
   *   operator or a colon. In mksh, any unquoted equals sign is treated as
   *   a possible tilde boundary. Ordinary arguments such as `a:~/x` keep
   *   that tilde literal.
   * - `'declaration-argument'` — a command operand in a known declaration
   *   position, such as an assignment after dash's `command export` or Zsh's
   *   `builtin export`. Dash protects scalar declaration assignments from
   *   pathname expansion. mksh observations include ordinary expansion when
   *   the argument can be a declaration assignment.
   * - `'assignment-value'` — the value side of a shell assignment (e.g.
   *   the `/foo:~/bar` in `PATH=/foo:~/bar`). Bash additionally expands an
   *   unquoted tilde immediately following an unquoted colon in the value.
   *   POSIX sh and mksh follow the same rule for unquoted colons. Zsh can
   *   also expand a tilde after a quoted or escaped colon or before a quoted
   *   or escaped slash. Scalar assignments suppress brace expansion.
   *
   * These positions also establish the escape rules for top-level `Lit` parts.
   * With the option omitted, either position can trigger a tilde result, and
   * a top-level literal with a backslash can report `'unsupported'` because
   * the enclosing escape rules are unknown.
   *
   * @see https://www.gnu.org/software/bash/manual/bash.html#Tilde-Expansion
   * @see https://zsh.sourceforge.io/Doc/Release/Expansion.html#Filename-Expansion
   */
  readonly context?:
    "command-argument" | "assignment-value" | "declaration-argument";
  /**
   * Shell expansion rules to assume. Bash means normal, non-POSIX mode.
   * Zsh means native defaults, including SH_WORD_SPLIT and GLOB_SUBST off.
   * POSIX follows dash and skips brace expansion. Omitting the dialect
   * preserves the historical resolution rules.
   */
  readonly dialect?: "posix" | "bash" | "mksh" | "zsh";
  /**
   * Whether brace expansion applies in the enclosing syntax. Set to `false`
   * for heredoc delimiters or bodies, independently of filename generation.
   * Applies only with an explicit dialect. Scalar assignment values and POSIX
   * mode suppress braces automatically. In mksh, disabling filename
   * generation also suppresses braces.
   */
  readonly braceExpansion?: boolean;
  /**
   * Whether to check literal text for filename generation. Defaults to
   * `true`, which covers possible Zsh pattern groups and glob qualifiers
   * even when the word's position is unknown.
   *
   * Set to `false` when the enclosing syntax suppresses filename
   * generation, as with heredoc bodies and heredoc delimiters. Escape decoding
   * is independent of this option. Represented expansions still produce uncertainty.
   *
   * An operand detached from inside a double-quoted parameter expansion loses
   * the enclosing quoting context. Resolving the detached operand can produce
   * text that differs from the shell's output. Pass the enclosing word to
   * observe the parameter expansion.
   */
  readonly filenameGeneration?: boolean;
}

/** Literal text determined without running any expansion. */
interface PartOk {
  readonly ok: true;
  readonly text: string;
}
/** A fragment that prevents a reliable whole-word text claim. */
interface PartFail {
  readonly ok: false;
  readonly reason: WordResolutionReason;
  readonly truncatesWord?: true;
}
/** Internal resolution preserves the first reason text cannot be determined. */
type PartResult = PartOk | PartFail;

/** Immediate quoting context for interpreting syntax-provided Lit text. @internal */
export type WordQuoting = "unquoted" | "dblquoted" | "unknown";

/** A filename expansion starts at this offset within a syntax-provided Lit. @internal */
export interface FilenameExpansionStart {
  readonly part: number;
  readonly offset: number;
  readonly assignment: boolean;
  readonly reason: "tilde" | "expansion";
}

/** The start of a value within an unquoted literal part. */
interface AssignmentValueStart {
  readonly part: number;
  readonly offset: number;
}

/** Finds assignment candidates without interpreting the contents of a subscript. */
function bracketAssignmentStarts(
  parts: readonly Node[],
): readonly AssignmentValueStart[] {
  const starts: AssignmentValueStart[] = [];
  let bracket = false;
  for (const [index, part] of parts.entries()) {
    if (part.Type === "Lit" && typeof part.Value === "string") {
      const raw = part.Value;
      for (let offset = 0; offset < raw.length; offset++) {
        if (raw[offset] === "[") bracket = true;
        if (bracket && raw[offset] === "=")
          starts.push({ part: index, offset: offset + 1 });
      }
    } else if (
      !bracket &&
      (part.Type === "SglQuoted" || part.Type === "DblQuoted")
    ) {
      const literal = resolvePart(part, "unquoted", false);
      bracket = literal.ok && literal.text.includes("[");
    }
  }
  return starts;
}

/** Recognizes the assignment shapes that can follow a declaration utility. @internal */
export function assignmentArgumentKind(
  parts: readonly Node[],
): "scalar" | "append" | "indexed" | undefined {
  const first = parts.at(0);
  const scalar = scalarAssignmentPrefix(first);
  if (scalar !== undefined) return scalar.endsWith("+=") ? "append" : "scalar";
  if (
    first?.Type === "Lit" &&
    typeof first.Value === "string" &&
    /^[a-zA-Z_][a-zA-Z_0-9]*(?=\\?\[|$)/.test(first.Value) &&
    bracketAssignmentStarts(parts).length > 0
  )
    return "indexed";
  return undefined;
}

/** An equals sign in an unquoted mksh literal is an ambiguous tilde boundary. @internal */
export function hasMkshAssignmentEquals(parts: readonly Node[]): boolean {
  return parts.some(
    (part) =>
      part.Type === "Lit" &&
      typeof part.Value === "string" &&
      part.Value.includes("="),
  );
}

/** Quoting can still leave an mksh declaration operand subject to ordinary expansion. @internal */
export function mkshDeclarationMaySplit(parts: readonly Node[]): boolean {
  function containsEquals(part: Node): boolean {
    if (part.Type === "DblQuoted")
      return nodeArray(part.Parts).some(containsEquals);
    return (
      (part.Type === "Lit" || part.Type === "SglQuoted") &&
      typeof part.Value === "string" &&
      part.Value.includes("=")
    );
  }
  return (
    parts.some(containsEquals) &&
    !parts.every(
      (part) =>
        (part.Type === "SglQuoted" || part.Type === "DblQuoted") &&
        resolvePart(part, "unquoted", false, "mksh").ok,
    )
  );
}

/** Zsh declaration names can be assembled from quoted and unquoted literals. @internal */
export function zshAssignmentValueStart(
  parts: readonly Node[],
): AssignmentValueStart | undefined {
  let name = "";
  for (const [index, part] of parts.entries()) {
    if (part.Type === "Lit" && typeof part.Value === "string") {
      const raw = part.Value;
      for (let offset = 0; offset < raw.length; offset++) {
        if (raw[offset] === "\\") offset++;
        else if (raw[offset] === "=") {
          name += decodeUnquotedLit(raw.slice(0, offset), "zsh").text;
          return /^[\p{L}_][\p{L}\p{N}_]*(?:\[[\s\S]*\])?\+?$/u.test(name)
            ? { part: index, offset: offset + 1 }
            : undefined;
        }
      }
    }
    const literal = resolvePart(part, "unquoted", false, "zsh");
    if (!literal.ok) return undefined;
    name += literal.text;
  }
  return undefined;
}

/**
 * Finds selected-shell filename expansion within syntax-provided literals.
 * Zsh can recognize assignment delimiters after quote removal and substitution.
 * The dialect-free call keeps the original tilde-only observation rules.
 * @internal
 */
export function wordFilenameExpansions(
  parts: readonly Node[],
  options?: ResolveWordOptions,
): readonly FilenameExpansionStart[] {
  const first = parts.at(0);
  const { context, dialect } = options ?? {};
  const starts: FilenameExpansionStart[] = [];
  let leading = 0;
  if (dialect === "zsh") {
    while (possiblyEmptyZshQuote(parts.at(leading))) leading++;
  }
  const initial = parts.at(leading);
  if (initial?.Type === "Lit" && typeof initial.Value === "string") {
    const raw = initial.Value;
    if (raw.startsWith("~"))
      starts.push({
        part: leading,
        offset: 0,
        assignment: false,
        reason: "tilde",
      });
    if (
      dialect === "zsh" &&
      raw.startsWith("=") &&
      (raw.length > 1 || leading + 1 < parts.length)
    ) {
      starts.push({
        part: leading,
        offset: 0,
        assignment: false,
        reason: "expansion",
      });
    }
  }

  if (dialect === "mksh" && context === "declaration-argument") return starts;
  const declaration =
    dialect !== undefined && context === "declaration-argument";
  const acceptsAssignmentPrefix =
    context !== "assignment-value" &&
    (dialect === undefined || dialect === "bash" || declaration);
  const scalar = acceptsAssignmentPrefix
    ? scalarAssignmentPrefix(first)
    : undefined;
  const values: readonly AssignmentValueStart[] =
    dialect !== undefined &&
    context !== "assignment-value" &&
    (dialect === "bash" ||
      (declaration && assignmentArgumentKind(parts) === "indexed"))
      ? bracketAssignmentStarts(parts)
      : [];
  const prefix =
    scalar !== undefined
      ? { part: 0, offset: scalar.length }
      : ((dialect === "zsh" && declaration
          ? zshAssignmentValueStart(parts)
          : undefined) ?? values.at(0));
  if ((context === "command-argument" || declaration) && prefix === undefined)
    return starts;

  const zshAssignment =
    context !== "command-argument" &&
    (dialect === undefined || dialect === "zsh");
  let valueIndex = 0;
  let value = values.at(0);
  let i = prefix?.offset ?? 0;
  let followsDelimiter = i > 0;
  let pending: FilenameExpansionStart | undefined;
  for (const [index, part] of parts.entries()) {
    if (prefix && index < prefix.part) continue;
    if (part.Type !== "Lit") {
      followsDelimiter =
        dialect === "zsh" &&
        zshAssignment &&
        followsZshAssignmentDelimiter(part, followsDelimiter);
      pending = undefined;
      continue;
    }
    const raw = part.Value;
    if (typeof raw !== "string") return starts;

    while (i < raw.length) {
      while (
        value &&
        (value.part < index || (value.part === index && value.offset < i))
      )
        value = values.at(++valueIndex);
      if (value?.part === index && value.offset === i) followsDelimiter = true;
      const ch = raw[i];
      if (ch === "\\" && i + 1 < raw.length) {
        followsDelimiter = zshAssignment && raw[i + 1] === ":";
        pending = undefined;
        i += 2;
        continue;
      }
      if (pending && (ch === "/" || ch === ":")) {
        starts.push(pending);
        pending = undefined;
      }
      if (followsDelimiter && ch === "~") {
        const start = {
          part: index,
          offset: i,
          assignment: true,
          reason: "tilde",
        } as const;
        if (zshAssignment) starts.push(start);
        else pending = start;
      }
      if (
        followsDelimiter &&
        ch === "=" &&
        zshAssignment &&
        dialect === "zsh" &&
        (i + 1 < raw.length || index + 1 < parts.length)
      )
        starts.push({
          part: index,
          offset: i,
          assignment: true,
          reason: "expansion",
        });
      followsDelimiter = ch === ":";
      i += 1;
    }
    if (value?.part === index && value.offset === i) followsDelimiter = true;
    i = 0;
  }
  if (pending) starts.push(pending);
  return starts;
}

/** Zsh starts filename expansion after removing leading quotes that can be empty. */
function possiblyEmptyZshQuote(part: Node | undefined): boolean {
  if (part?.Type !== "SglQuoted" && part?.Type !== "DblQuoted") return false;
  const literal = resolvePart(part, "unquoted", false, "zsh");
  return !literal.ok || literal.text === "";
}

/** Zsh tests assignment delimiters after quote removal and scalar substitution. */
function followsZshAssignmentDelimiter(part: Node, before: boolean): boolean {
  if (part.Type === "SglQuoted" || part.Type === "DblQuoted") {
    const literal = resolvePart(part, "unquoted", false, "zsh");
    return (
      !literal.ok ||
      literal.text.endsWith(":") ||
      (before && literal.text === "")
    );
  }
  return (
    part.Type === "ParamExp" ||
    part.Type === "CmdSubst" ||
    part.Type === "ArithmExp"
  );
}

/** Whether this word occupies a position where literal brace lists can expand. @internal */
export function canExpandBraces(options?: ResolveWordOptions): boolean {
  if (options?.dialect === undefined) return true;
  return (
    options.braceExpansion !== false &&
    options.context !== "assignment-value" &&
    options.dialect !== "posix" &&
    (options.dialect !== "mksh" || options.filenameGeneration !== false)
  );
}

/** Whether a declaration gives the assignment value scalar expansion. @internal */
export function isProtectedDeclarationAssignment(
  parts: readonly Node[],
  options?: ResolveWordOptions,
): boolean {
  return (
    options?.context === "declaration-argument" &&
    options.dialect === "posix" &&
    assignmentArgumentKind(parts) === "scalar"
  );
}

/** Identifies the scalar assignment prefix represented in the leading literal. */
function scalarAssignmentPrefix(first: Node | undefined): string | undefined {
  if (first?.Type === "Lit" && typeof first.Value === "string") {
    return /^[a-zA-Z_][a-zA-Z_0-9]*\+?=/.exec(first.Value)?.[0];
  }
  return undefined;
}

/**
 * True iff `parts` contains an unquoted bracket expression: an unescaped
 * `[` with a later unescaped `]` anywhere in the same word (POSIX 2.13.1 /
 * Bash Reference Manual §3.5.8.1, "Pattern Matching"). `a[bc` (no closing
 * bracket) is a *literal* filename in Bash; `a[bc]d` is a pattern. The
 * closing `]` may live in a different, concatenated `Lit` part than the
 * opening `[` (`decodeUnquotedLit`'s `brackets` output is concatenated,
 * in part order, across every top-level `Lit` part first) — and content
 * *between* the two, even if it came from an unquoted or quoted part, does
 * not prevent them from forming a bracket expression (`a["b"]` matches
 * real bash's file `ab`, verified empirically: quoting `"b"` doesn't
 * suppress the surrounding unquoted `[`/`]`). Only `Lit` parts contribute
 * to the scan — `SglQuoted`/`DblQuoted` text is fully quoted and never
 * glob-significant (`a'['bc']'d`'s brackets are both quoted, so it stays
 * literal).
 * @internal
 */
export function hasUnquotedBracketExpression(parts: readonly Node[]): boolean {
  let brackets = "";
  for (const part of parts) {
    if (part.Type !== "Lit") {
      continue;
    }
    if (typeof part.Value !== "string") {
      return false;
    }
    brackets += decodeUnquotedLit(part.Value).brackets;
  }
  const openIndex = brackets.indexOf("[");
  if (openIndex === -1) {
    return false;
  }
  return brackets.includes("]", openIndex + 1);
}

/** Interprets one fragment within its quoting and filename-generation context. @internal */
export function resolvePart(
  part: Node,
  quoting: WordQuoting,
  filenameGeneration = true,
  dialect?: ResolveWordOptions["dialect"],
): PartResult {
  switch (part.Type) {
    case "TypedNil":
      return { ok: false, reason: "unsupported" };
    case "Lit": {
      const raw = part.Value;
      if (typeof raw !== "string") {
        return { ok: false, reason: "unsupported" };
      }
      if (quoting === "dblquoted") {
        return { ok: true, text: decodeDblQuotedLit(raw) };
      }
      const { text, hasGlob } = decodeUnquotedLit(raw, dialect);
      if (filenameGeneration && hasGlob) {
        return { ok: false, reason: "glob" };
      }
      // A bare Lit can also come from a heredoc or quoted parameter operand,
      // where a backslash can survive unquoting.
      if (quoting === "unknown" && raw.includes("\\")) {
        return { ok: false, reason: "unsupported" };
      }
      return { ok: true, text };
    }
    case "SglQuoted": {
      const raw = part.Value;
      if (typeof raw !== "string") {
        return { ok: false, reason: "unsupported" };
      }
      // ANSI-C quoting ($'...') is flagged by SglQuoted.Dollar (mvdan/sh
      // v3.13.1's `syntax.SglQuoted.Dollar bool`); plain single-quoted
      // text ('...') never has any escapes interpreted at all.
      if (part.Dollar) {
        const decoded = decodeAnsiCString(raw, dialect);
        // Explicit Bash mode leaves the encoding of non-ASCII ANSI-C
        // text open. The context-free API preserves literal multibyte text.
        return dialect === "bash" &&
          decoded.ok &&
          /[^\x00-\x7f]/u.test(decoded.text)
          ? { ok: false, reason: "locale" }
          : decoded;
      }
      return { ok: true, text: raw };
    }
    case "DblQuoted": {
      // Locale translation ($"...") is flagged by DblQuoted.Dollar
      // (mvdan/sh v3.13.1's `syntax.DblQuoted.Dollar bool`) and is checked
      // before descending into this node's children: the whole construct
      // is locale-dependent regardless of its contents (Bash Reference
      // Manual §3.1.2.5), so 'locale' deterministically takes precedence
      // over any 'expansion' (or other reason) its contents would
      // otherwise report — see WordResolutionReason's 'locale' doc.
      if (part.Dollar) {
        return { ok: false, reason: "locale" };
      }
      if (part.Parts?.includes(null)) {
        return { ok: false, reason: "unsupported" };
      }
      const parts = nodeArray(part.Parts);
      if (dialect === "zsh" && hasOpaqueZshParameter(parts))
        return { ok: false, reason: "unsupported" };
      let text = "";
      for (const inner of parts) {
        const result = resolvePart(
          inner,
          "dblquoted",
          filenameGeneration,
          dialect,
        );
        if (!result.ok) {
          return result;
        }
        text += result.text;
      }
      return { ok: true, text };
    }
    case "ParamExp":
    case "CmdSubst":
    case "ArithmExp":
    case "ProcSubst":
      return { ok: false, reason: "expansion" };
    case "ExtGlob":
      return { ok: false, reason: "glob" };
    case "BraceExp":
      // Caller-constructed or transformed records can already contain braces.
      return { ok: false, reason: "brace" };
    default:
      // Any word-part node type this module doesn't specifically know
      // about. "Unknowable" must stay a first-class result for well-formed
      // input rather than a thrown error — 'expansion' is the closest
      // neutral bucket (some run-time-dependent mechanism) until the type
      // is specifically handled.
      return { ok: false, reason: "expansion" };
  }
}

/** A short Unicode parameter may be represented as adjacent Lit records in Zsh. @internal */
export function hasOpaqueZshParameter(parts: readonly Node[]): boolean {
  let escaped = false;
  let dollar = false;
  let parameter = false;
  for (const part of parts) {
    if (part.Type !== "Lit" || typeof part.Value !== "string") {
      escaped = false;
      dollar = false;
      parameter = part.Type === "ParamExp";
      continue;
    }
    if (
      parameter &&
      /^[^\x00-\x7f]/u.test(part.Value) &&
      /^\p{L}/u.test(part.Value)
    )
      return true;
    parameter = false;
    for (const character of part.Value) {
      if (dollar && character.charCodeAt(0) > 0x7f) return true;
      dollar = !escaped && character === "$";
      escaped = !escaped && character === "\\";
    }
  }
  return false;
}

/** A source position can establish a byte span only when the parser recorded it. */
function measuredPosition(position: SyntaxPos): boolean {
  return position.IsValid && !position.IsRecovered && !position.OffsetOverflow;
}

const utf8 = new TextEncoder();

/** A represented newline can hide a dropped CR when the source span is wider. */
function quotedSpanLosesBytes(
  value: string,
  start: SyntaxPos,
  end: SyntaxPos,
  openerBytes = 0,
): boolean {
  return (
    value.includes("\n") &&
    measuredPosition(start) &&
    measuredPosition(end) &&
    end.Line > start.Line &&
    end.Offset - start.Offset - openerBytes > utf8.encode(value).length
  );
}

/** Double-quoted Lit spans can also include the start of a line continuation. */
function doubleQuoteLosesBytes(quote: DblQuoted): boolean {
  const parts = quote.Parts ?? [];
  for (const [index, part] of parts.entries()) {
    if (
      part?.Type !== "Lit" ||
      typeof part.Value !== "string" ||
      !part.Value.includes("\n")
    )
      continue;
    const { ValuePos: start, ValueEnd: end, Value: value } = part;
    const next = parts.at(index + 1);
    const right = next ? nodePos(next) : quote.Right;
    // A removed continuation separates this Lit from the next syntax boundary.
    if (
      measuredPosition(right) &&
      end.Offset === right.Offset &&
      end.Line === right.Line &&
      quotedSpanLosesBytes(value, start, end)
    )
      return true;

    // A leading CR can shift the Lit's own start to the LF. A normal leading
    // continuation puts the Lit on a later line instead.
    if (!value.startsWith("\n") || !measuredPosition(start)) continue;
    const previous = index === 0 ? undefined : parts.at(index - 1);
    const left = previous ? nodeEnd(previous) : quote.Left;
    const openerBytes = previous ? 0 : quote.Dollar ? 2 : 1;
    if (
      measuredPosition(left) &&
      start.Line === left.Line &&
      start.Offset === left.Offset + openerBytes + 1
    )
      return true;
  }
  return false;
}

/** Detects quoted bytes lost by the parser using only trustworthy syntax spans. */
function hasOmittedQuotedBytes(parts: readonly Node[]): boolean {
  return parts.some((part) => {
    if (part.Type === "DblQuoted") return doubleQuoteLosesBytes(part);
    return (
      part.Type === "SglQuoted" &&
      typeof part.Value === "string" &&
      quotedSpanLosesBytes(
        part.Value,
        part.Left,
        part.Right,
        part.Dollar ? 2 : 1,
      )
    );
  });
}

/** sh-ast records a short name after a continued dollar at the backslash's end offset. */
function shortParameterStartsAfterContinuation(part: ParamExp): boolean {
  if (!part.Short || !part.Param) return false;
  const {
    Dollar: dollar,
    Param: { ValuePos: start, ValueEnd: end },
  } = part;
  return (
    measuredPosition(dollar) &&
    measuredPosition(start) &&
    measuredPosition(end) &&
    start.Line === dollar.Line &&
    start.Col === dollar.Col + 1 &&
    start.Offset === dollar.Offset + 2 &&
    end.Line > dollar.Line
  );
}

/**
 * Zsh joins only one backslash-LF between a dollar and `(`; with two or more it
 * reads `(` as a subshell or function-definition parentheses. sh-ast joins them
 * all (sh-ast#133), so a substitution whose content starts two or more lines
 * after its dollar is withheld in Zsh. Blank lines after `$(` match too; that
 * conservative overlap only withholds a fact.
 */
function zshContinuedParenthesis(part: CmdSubst | ArithmExp): boolean {
  if (part.Type === "ArithmExp" && part.Bracket) return false;
  const left = part.Left;
  let content: SyntaxPos = part.Right;
  if (part.Type === "ArithmExp" && part.X) content = nodePos(part.X);
  if (part.Type === "CmdSubst") {
    const first = part.Stmts?.find((stmt) => stmt !== null);
    if (first) content = nodePos(first);
  }
  return (
    measuredPosition(left) &&
    measuredPosition(content) &&
    content.Line - left.Line >= 2
  );
}

/** Inspect the word's own syntax, including operands under parameter and arithmetic expansions. */
function hasContinuedDollar(
  word: Word,
  dialect?: ResolveWordOptions["dialect"],
): boolean {
  let found = false;
  walk(word, (part) => {
    if (
      dialect === "zsh" &&
      !found &&
      (part?.Type === "CmdSubst" || part?.Type === "ArithmExp") &&
      zshContinuedParenthesis(part)
    ) {
      found = true;
      return false;
    }
    // Substitutions own their command bodies. BraceExp is created by SplitBraces,
    // outside the parser-produced tree, and upstream Walk cannot descend into it.
    if (
      found ||
      !part ||
      part.Type === "CmdSubst" ||
      part.Type === "ProcSubst" ||
      part.Type === "BraceExp" ||
      part.Type === "TypedNil"
    )
      return false;

    if (part.Type === "Lit" && part.Value === "$") {
      const { ValuePos: start, ValueEnd: end } = part;
      const continuedLines = end.Line - start.Line;
      found =
        measuredPosition(start) &&
        measuredPosition(end) &&
        continuedLines > 0 &&
        end.Col === 1 &&
        end.Offset - start.Offset === 1 + 2 * continuedLines;
    } else if (part.Type === "ParamExp") {
      found = shortParameterStartsAfterContinuation(part);
    }
    return !found;
  });
  return found;
}

/** Source positions can expose discarded quoted bytes or a continued dollar. @internal */
export function hasUnsupportedWordSyntax(
  word: Word,
  parts: readonly Node[],
  dialect?: ResolveWordOptions["dialect"],
): boolean {
  return hasOmittedQuotedBytes(parts) || hasContinuedDollar(word, dialect);
}

/**
 * Determines whether a `Word` node is statically a known string, and if
 * so, what that string is — the atom of shell-AST static analysis (e.g.
 * "is this word literally `rm`"). A word is static iff every part is a
 * literal after shell unquoting: a bare `Lit` (backslash escapes decoded
 * when the grammar position is known), a `SglQuoted` (including decoded
 * `$'...'` ANSI-C escapes),
 * or a `DblQuoted` containing only literal parts (and not itself a
 * `$"..."` locale translation) — including concatenations of these (`'r'm`
 * resolves to `"rm"`). A word containing any expansion (`ParamExp`,
 * `CmdSubst`, `ArithmExp`, `ProcSubst`), a triggering unquoted `~` (see
 * `options.context`), an unquoted glob metacharacter/bracket
 * expression/`ExtGlob`, potential brace expansion, a `$"..."` locale translation,
 * or a locale-dependent or unrepresentable ANSI-C escape has a nonstatic
 * resolution (see {@link WordResolution}). Failure to complete an observation is
 * separate: host-copy resource refusal and binding failures propagate explicitly
 * rather than becoming a word-resolution result.
 *
 * @param word - A `Word` node, e.g. `parseSync(...).Stmts[0].Cmd.Args[0]`.
 * @param options - See {@link ResolveWordOptions}.
 * @throws TypeError if `word.Type` is neither `"Word"` nor `"TypedNil"` — a programmer-error
 * misuse of the API, not an unknown dynamic word value.
 * @throws {@link ShAnalyzeResourceError} when the host exhausts its stack
 * while copying a brace-observation input. This is not a fixed syntax-depth
 * guarantee. Binding and unrelated host failures preserve their own categories.
 *
 * @public
 */
export function resolveWord(
  word: Node,
  options?: ResolveWordOptions,
): WordResolution {
  // A concrete nil pointer inside an interface retains its kind, but carries no text.
  if (word.Type === "TypedNil") {
    return { static: false, reason: "unsupported" };
  }
  if (word.Type !== "Word") {
    throw new TypeError(
      `resolveWord expects a "Word" node, got "${word.Type}"`,
    );
  }
  return resolveObservedWord(word, options);
}

/** Resolves text using the same brace observation that can also supply word facts. @internal */
export function resolveObservedWord(
  word: Extract<Node, { Type: "Word" }>,
  options?: ResolveWordOptions,
  braces?: ReturnType<typeof observeBraces>,
): WordResolution {
  // A nil slice is an empty word; a nil element is a missing semantic fragment.
  if (word.Parts?.includes(null)) {
    return { static: false, reason: "unsupported" };
  }
  const parts = nodeArray(word.Parts);
  if (parts.length === 0) {
    return { static: true, text: "" };
  }
  if (
    options?.dialect !== undefined &&
    hasUnsupportedWordSyntax(word, parts, options.dialect)
  )
    return { static: false, reason: "unsupported" };
  if (options?.dialect === "zsh" && hasOpaqueZshParameter(parts))
    return { static: false, reason: "unsupported" };
  if (options?.dialect === "mksh" && hasMkshAssignmentEquals(parts))
    return { static: false, reason: "tilde" };
  if (
    options?.dialect === "mksh" &&
    options.context === "declaration-argument" &&
    mkshDeclarationMaySplit(parts)
  )
    return { static: false, reason: "unsupported" };
  braces ??= observeBraces(word, canExpandBraces(options), options?.dialect);
  if (braces === "unsupported") {
    return { static: false, reason: "unsupported" };
  }
  if (braces) {
    return { static: false, reason: "brace" };
  }
  const filename = wordFilenameExpansions(parts, options).at(0);
  if (filename) return { static: false, reason: filename.reason };
  const filenameGeneration =
    options?.filenameGeneration !== false &&
    !isProtectedDeclarationAssignment(parts, options);
  if (filenameGeneration && hasUnquotedBracketExpression(parts)) {
    return { static: false, reason: "glob" };
  }
  const context = options?.context;
  const quoting = context === undefined ? "unknown" : "unquoted";
  let text = "";
  for (const part of parts) {
    const result = resolvePart(
      part,
      quoting,
      filenameGeneration,
      options?.dialect,
    );
    if (!result.ok) {
      return { static: false, reason: result.reason };
    }
    text += result.text;
  }
  return { static: true, text };
}

/**
 * Returns a fixed scalar assignment prefix when the operand is one shell
 * field. Bash treats tilde replacement as quoted, and ANSI-C quotes preserve
 * field boundaries even when a Unicode escape's encoding depends on locale.
 * Other parts must resolve as literals, with brace and pathname expansion
 * ruled out for the full word. Zsh glob qualifiers can remove the prefix
 * or the entire operand.
 *
 * @internal
 */
export function singleFieldAssignmentPrefix(
  word: Node | null | undefined,
  dialect?: ResolveWordOptions["dialect"],
): string | undefined {
  if (word?.Type !== "Word" || word.Parts?.includes(null)) return undefined;
  const parts = nodeArray(word.Parts);
  const prefix = scalarAssignmentPrefix(parts[0]);
  if (
    prefix === undefined ||
    (dialect !== undefined && hasUnsupportedWordSyntax(word, parts, dialect)) ||
    observeBraces(word, dialect !== "posix", dialect) !== false ||
    hasUnquotedBracketExpression(parts)
  ) {
    return undefined;
  }
  for (const part of parts) {
    const result = resolvePart(part, "unquoted", true, dialect);
    if (
      !result.ok &&
      !(part.Type === "SglQuoted" && part.Dollar && result.reason === "locale")
    ) {
      return undefined;
    }
  }
  return prefix;
}
