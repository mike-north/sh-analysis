/** Describes the fields a shell word can produce from its represented syntax. */
import {
  AlternateUnset,
  AlternateUnsetOrNull,
  AssignUnset,
  AssignUnsetOrNull,
  Comma,
  DefaultUnset,
  DefaultUnsetOrNull,
  OptOn,
  OptUnset,
  nodeEnd,
  nodePos,
  walk,
} from "sh-ast";
import type { DblQuoted, Node, ParamExp, Word } from "sh-ast";
import { observeBraces } from "./brace-observation.js";
import { decodeUnquotedLit } from "./decode-lit.js";
import { nodeArray } from "./node-helpers.js";
import {
  assignmentArgumentKind,
  canExpandBraces,
  hasMkshAssignmentEquals,
  hasOpaqueZshParameter,
  hasUnquotedBracketExpression,
  hasUnsupportedWordSyntax,
  isProtectedDeclarationAssignment,
  measuredPosition,
  mkshDeclarationMaySplit,
  resolveObservedWord,
  resolvePart,
  resolveWord,
  scalarAssignmentPrefix,
  wordFilenameExpansions,
  zshAssignmentValueStart,
} from "./resolve-word.js";
import type {
  ResolveWordOptions,
  FilenameExpansionStart,
  WordQuoting,
  WordResolution,
  WordResolutionReason,
} from "./resolve-word.js";

/** A dialect is required for field, edge and basename guarantees. @public */
export interface DescribeWordOptions extends ResolveWordOptions {
  /** The shell dialect matching the parsed syntax. */
  readonly dialect: NonNullable<ResolveWordOptions["dialect"]>;
}

/** Exact resolution and additional guarantees about the fields produced by a word. @public */
export interface WordFacts {
  /** The result of calling `resolveWord` with the same word and options. */
  readonly resolution: WordResolution;
  /**
   * Distinct nonstatic features, in this order: expansion, tilde, glob, brace,
   * locale, unsupported. Empty exactly when resolution is static. Features
   * describe the word's own syntax, including value-producing parameter
   * operands, without descending into commands run by substitutions.
   */
  readonly features: readonly WordResolutionReason[];
  /** Bounds on field count after expansion and empty-field removal. A null maximum is unbounded. */
  readonly fields: { readonly min: number; readonly max: number | null };
  /** Literal text at the start of the field after quote removal when at most one can be produced. */
  readonly knownPrefix: string;
  /** Literal text at the end of the field after quote removal when at most one can be produced. */
  readonly knownSuffix: string;
  /** A nonempty final path component when exactly one field is guaranteed and the component is fixed. */
  readonly basename:
    { readonly known: true; readonly text: string } | { readonly known: false };
  /** Whether the word uses a quote or backslash escape in its own syntax. */
  readonly quoted: boolean;
}

/** A stable feature order independent of syntax visitation and resolution precedence. */
const FEATURE_ORDER = [
  "expansion",
  "tilde",
  "glob",
  "brace",
  "locale",
  "unsupported",
] as const;

/** The contribution of concatenated word parts before pathname expansion. */
interface Fragment {
  /** Whether some part retains a field even if all optional expansions are empty. */
  required: boolean;
  /** Whether any part can contribute multiple fields. */
  many: boolean;
  /** Whether the full fragment is known, so surrounding literal edges can join it. */
  exact: boolean;
  prefix: string;
  suffix: string;
}

/** Shared context for observing parts of one word and embedded value-producing operands. */
interface Observation {
  readonly options: DescribeWordOptions;
  readonly features: Set<WordResolutionReason>;
  quoted: boolean;
  /** A pattern may come from substituted data even if the syntax contains no glob. */
  generatedGlob: boolean;
  /** Missing syntax, unlike an unrepresentable quoted string, prevents a field count. */
  missing: boolean;
  /** The adjacent syntax records disagree with native Zsh's expansion boundary. */
  opaqueBraceOperand: boolean;
  /** Zsh parameters may remove fields or absorb text from a following literal. */
  zshParameter: boolean;
  /** mksh does not provide a reliable literal tail beyond an unquoted equals sign. */
  mkshEquals: boolean;
  /** mksh's NUL handling can discard text following an ANSI-C quote. */
  truncatesWord: boolean;
}

/** Builds a fragment with fixed literal text, optionally retained even when empty. */
function literal(text: string, required = text.length > 0): Fragment {
  return { required, many: false, exact: true, prefix: text, suffix: text };
}

/** Builds a fragment whose text depends on run-time expansion or unknown encoding. */
function dynamic(required: boolean, many = false): Fragment {
  return { required, many, exact: false, prefix: "", suffix: "" };
}

/** Concatenation joins adjacent fields and preserves the outside literal edges. */
function append(left: Fragment, right: Fragment): Fragment {
  return {
    required: left.required || right.required,
    many: left.many || right.many,
    exact: left.exact && right.exact,
    prefix: left.exact ? left.prefix + right.prefix : left.prefix,
    suffix: right.exact ? left.suffix + right.suffix : right.suffix,
  };
}

/** Value operands can themselves expand to a list, including inside double quotes. */
function valueOperand(part: ParamExp): Word | null {
  switch (part.Exp?.Op) {
    case AlternateUnset:
    case AlternateUnsetOrNull:
    case DefaultUnset:
    case DefaultUnsetOrNull:
    case AssignUnset:
    case AssignUnsetOrNull:
      return part.Exp.Word;
    default:
      return null;
  }
}

/** Alternate and default values can forward fields from their operands. */
function forwardsOperandFields(part: ParamExp): boolean {
  switch (part.Exp?.Op) {
    case AlternateUnset:
    case AlternateUnsetOrNull:
    case DefaultUnset:
    case DefaultUnsetOrNull:
      return true;
    default:
      return false;
  }
}

/** Explicit list subscripts are represented as a Word with a single unquoted Lit. */
function listSubscript(part: ParamExp): string | undefined {
  const index = part.Index;
  const literal =
    index?.Type === "Word" && index.Parts?.length === 1 && index.Parts[0];
  return literal && literal.Type === "Lit" && typeof literal.Value === "string"
    ? literal.Value
    : undefined;
}

/** Parameter bounds account for explicit list forms and Zsh expansion overrides. */
function parameter(
  part: ParamExp,
  quoting: WordQuoting,
  observation: Observation,
): Fragment {
  const quoted = quoting === "dblquoted";
  const { dialect, filenameGeneration } = observation.options;
  const zsh = dialect === "zsh";
  if (zsh) {
    observation.zshParameter = true;
    if (zshParameterContainsBrace(part)) {
      observation.opaqueBraceOperand = true;
      observation.features.add("brace");
    }
  }
  const operand = valueOperand(part);
  const value = operand && summarize(operand, quoting, observation);
  // The binding can represent literal single quote marks in an outer double
  // quote as an opaque SglQuoted. A dollar in that record may be a list
  // expansion. Widen without reconstructing its syntax from the literal.
  const opaqueQuotedValue =
    quoted &&
    operand?.Parts?.some(
      (item) =>
        item?.Type === "SglQuoted" &&
        typeof item.Value === "string" &&
        item.Value.includes("$"),
    ) === true;
  const operandMayForwardList =
    forwardsOperandFields(part) && (value?.many === true || opaqueQuotedValue);
  const nested =
    part.NestedParam &&
    summarizePart(part.NestedParam, quoting, observation, []);
  const subscript = listSubscript(part);
  const zshRange =
    zsh &&
    !quoted &&
    part.Index?.Type === "BinaryArithm" &&
    part.Index.Op === Comma;
  const special = part.Param?.Value;
  const zshNamedValue =
    zsh &&
    !quoted &&
    part.Index === null &&
    typeof special === "string" &&
    /^[a-zA-Z_][a-zA-Z_0-9]*$/.test(special);
  // sh-ast can represent a continued ${=name} as an assignment operator
  // without a target. That shape cannot rule out Zsh's split modifier.
  const mayExplicitlySplit =
    zsh &&
    (part.Split === OptOn ||
      (part.Param === null &&
        part.NestedParam === null &&
        part.Exp?.Op === AssignUnset));
  const explicitGlob = zsh && part.GlobSubst === OptOn && !quoted;
  if (explicitGlob && filenameGeneration !== false)
    observation.features.add("glob");
  const maySplit = !quoted && !zsh;
  if (maySplit || explicitGlob) observation.generatedGlob = true;
  // Bash's plain ${!array[*]} joins its indices inside double quotes.
  const joinedArrayIndices =
    quoted &&
    subscript === "*" &&
    part.Exp === null &&
    part.Repl === null &&
    part.Slice === null;
  const mayProduceList =
    (zsh &&
      (part.Flags !== null || mayExplicitlySplit || part.RcExpand === OptOn)) ||
    (!part.Length &&
      !part.IsSet &&
      (special === "@" ||
        subscript === "@" ||
        zshRange ||
        zshNamedValue ||
        (!quoted && zsh && (special === "*" || subscript === "*")) ||
        (part.Excl && !joinedArrayIndices) ||
        operandMayForwardList ||
        nested?.many === true));
  return dynamic(quoted && !mayProduceList, maySplit || mayProduceList);
}

/** The first unescaped delimiter ends a tilde prefix inside a literal part. */
function afterFilenamePrefix(
  raw: string,
  start: FilenameExpansionStart,
): string {
  for (let i = start.offset + 1; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\") {
      // An escaped slash can delimit a Zsh assignment tilde. Keeping the
      // slash and its literal tail is safe whether expansion occurs or not.
      if (raw[i + 1] === "/") return raw.slice(i);
      i++;
    } else if (ch === "/" || (start.assignment && ch === ":")) {
      return raw.slice(i);
    }
  }
  return "";
}

/** Keeps only literal edges whose quoting rules and filename boundaries are known. */
function filenameLiteral(
  raw: string,
  starts: readonly FilenameExpansionStart[],
  quoting: WordQuoting,
  observation: Observation,
): Fragment {
  for (const start of starts) observation.features.add(start.reason);
  const { dialect } = observation.options;
  const prefix = decodeUnquotedLit(
    raw.slice(0, starts[0].offset),
    dialect,
  ).text;
  const suffix = decodeUnquotedLit(
    afterFilenamePrefix(raw, starts[starts.length - 1]),
    dialect,
  ).text;
  const edgesKnown = quoting !== "unknown" || !raw.includes("\\");
  // Dash and mksh can remove a bare tilde with empty HOME.
  return {
    ...dynamic(
      prefix !== "" || suffix !== "" || dialect === "bash" || dialect === "zsh",
    ),
    prefix: edgesKnown ? prefix : "",
    suffix: edgesKnown ? suffix : "",
  };
}

/** Observes a word part without interpreting statements inside substitutions. */
function summarizePart(
  part: Node,
  quoting: WordQuoting,
  observation: Observation,
  filenameStarts: readonly FilenameExpansionStart[],
): Fragment {
  const { features, options } = observation;
  switch (part.Type) {
    case "Lit":
      if (typeof part.Value === "string" && part.Value.includes("\\"))
        observation.quoted = true;
      if (
        options.dialect === "mksh" &&
        quoting !== "dblquoted" &&
        typeof part.Value === "string"
      ) {
        const equals = part.Value.indexOf("=");
        if (
          equals !== -1 &&
          (filenameStarts.at(0)?.offset ?? Infinity) > equals
        ) {
          const throughEquals = part.Value.slice(0, equals + 1);
          return {
            ...dynamic(true),
            prefix:
              quoting === "unknown" && throughEquals.includes("\\")
                ? ""
                : decodeUnquotedLit(throughEquals, "mksh").text,
          };
        }
      }
      if (typeof part.Value === "string" && filenameStarts.length > 0) {
        return filenameLiteral(
          part.Value,
          filenameStarts,
          quoting,
          observation,
        );
      }
      break;
    case "SglQuoted":
      observation.quoted = true;
      break;
    case "DblQuoted": {
      observation.quoted = true;
      const inner = summarize(part, "dblquoted", observation);
      if (part.Dollar) {
        features.add("locale");
        // Bash expands translated text in double quotes, so a catalog can
        // supply a list expansion such as $@ even if the source has a scalar.
        return options.dialect === "bash"
          ? dynamic(false, true)
          : dynamic(inner.required || !inner.many, inner.many);
      }
      inner.required ||= !inner.many;
      return inner;
    }
    case "ParamExp":
      features.add("expansion");
      return parameter(part, quoting, observation);
    case "CmdSubst":
      features.add("expansion");
      if (quoting !== "dblquoted" && options.dialect !== "zsh")
        observation.generatedGlob = true;
      return dynamic(quoting === "dblquoted", quoting !== "dblquoted");
    case "ArithmExp":
      features.add("expansion");
      return quoting === "dblquoted" || options.dialect === "zsh"
        ? dynamic(true)
        : dynamic(false, true);
    case "ProcSubst":
      features.add("expansion");
      return dynamic(true);
    case "BraceExp":
      features.add("brace");
      for (const alternative of part.Elems ?? []) {
        if (alternative) summarize(alternative, quoting, observation);
        else observation.missing = true;
      }
      return dynamic(false, true);
    case "ExtGlob":
      features.add("glob");
      return dynamic(true);
    case "TypedNil":
      observation.missing = true;
      break;
    default:
      features.add("expansion");
      return dynamic(false, true);
  }
  const result = resolvePart(part, quoting, false, options.dialect);
  if (result.ok)
    return literal(
      result.text,
      part.Type === "SglQuoted" || result.text !== "",
    );
  features.add(result.reason);
  observation.truncatesWord ||= result.truncatesWord === true;
  return dynamic(part.Type === "SglQuoted", part.Type !== "SglQuoted");
}

/** An exposed brace under a Zsh parameter can invalidate the operand boundary. */
function zshParameterContainsBrace(part: ParamExp): boolean {
  let found = false;
  walk(part, (node) => {
    if (found || node?.Type === "CmdSubst" || node?.Type === "ProcSubst")
      return false;
    found =
      node?.Type === "BraceExp" ||
      (node?.Type === "Lit" &&
        typeof node.Value === "string" &&
        decodeUnquotedLit(node.Value, "zsh").hasBrace) ||
      (node?.Type === "SglQuoted" &&
        typeof node.Value === "string" &&
        /[{}]/.test(node.Value));
    return !found;
  });
  return found;
}

/** Accumulates field properties and features across adjacent syntax parts. */
function summarize(
  word: Pick<Word, "Parts">,
  quoting: WordQuoting,
  observation: Observation,
): Fragment {
  const parts = nodeArray(word.Parts);
  const filenameStarts =
    quoting === "dblquoted"
      ? []
      : wordFilenameExpansions(parts, observation.options);
  const { dialect } = observation.options;
  let merged = literal("");
  if (word.Parts?.includes(null)) {
    observation.features.add("unsupported");
    observation.missing = true;
  }
  if (dialect === "zsh" && hasOpaqueZshParameter(parts)) {
    observation.features.add("unsupported");
    observation.missing = true;
  }
  if (
    dialect === "mksh" &&
    quoting !== "dblquoted" &&
    hasMkshAssignmentEquals(parts)
  ) {
    observation.mkshEquals = true;
    observation.features.add("tilde");
  }
  if (
    quoting !== "dblquoted" &&
    observation.options.filenameGeneration !== false &&
    hasUnquotedBracketExpression(parts)
  )
    observation.features.add("glob");
  let filenameIndex = 0;
  for (const [index, part] of parts.entries()) {
    if (
      quoting !== "dblquoted" &&
      observation.options.filenameGeneration !== false &&
      part.Type === "Lit" &&
      typeof part.Value === "string" &&
      decodeUnquotedLit(part.Value, dialect).hasGlob
    )
      observation.features.add("glob");
    const start = filenameIndex;
    while (filenameStarts[filenameIndex]?.part === index) filenameIndex++;
    merged = append(
      merged,
      summarizePart(
        part,
        quoting,
        observation,
        filenameStarts.slice(start, filenameIndex),
      ),
    );
  }
  return merged;
}

const utf8 = new TextEncoder();

/** A Bash default can forward fields, so only a plain literal is admitted here. */
function scalarParameterEnd(
  part: ParamExp,
  nameEnd: number,
  dialect: ResolveWordOptions["dialect"],
): number | undefined {
  if (part.Exp === null) return nameEnd;
  if (dialect !== "bash" || part.Short) return undefined;
  const { Op, Word: operand } = part.Exp;
  if (Op !== DefaultUnset && Op !== DefaultUnsetOrNull) return undefined;
  const literal = operand?.Parts?.length === 1 ? operand.Parts[0] : undefined;
  if (
    literal?.Type !== "Lit" ||
    typeof literal.Value !== "string" ||
    !/^[A-Za-z_0-9 ./:+-]+$/u.test(literal.Value) ||
    !measuredPosition(literal.ValuePos) ||
    !measuredPosition(literal.ValueEnd) ||
    literal.ValuePos.Offset !== nameEnd + (Op === DefaultUnset ? 1 : 2) ||
    literal.ValueEnd.Offset !== literal.ValuePos.Offset + literal.Value.length
  )
    return undefined;
  return literal.ValueEnd.Offset;
}

/** Accepts an ordinary named parameter with an optional proven scalar default. */
function scalarNamedParameter(
  part: ParamExp,
  dialect: ResolveWordOptions["dialect"],
  arrayNamerefs: ReadonlySet<string> | undefined,
): boolean {
  const name = part.Param;
  return (
    name !== null &&
    typeof name.Value === "string" &&
    /^[A-Za-z_][A-Za-z_0-9]*$/u.test(name.Value) &&
    !arrayNamerefs?.has(name.Value) &&
    measuredPosition(name.ValuePos) &&
    measuredPosition(name.ValueEnd) &&
    name.ValuePos.Offset === part.Dollar.Offset + (part.Short ? 1 : 2) &&
    name.ValueEnd.Offset === name.ValuePos.Offset + name.Value.length &&
    (part.Short ||
      (measuredPosition(part.Rbrace) &&
        part.Rbrace.Offset ===
          scalarParameterEnd(part, name.ValueEnd.Offset, dialect))) &&
    (!part.Short || part.Exp === null) &&
    part.Flags === null &&
    part.Index === null &&
    part.Modifiers === null &&
    part.Names === 0 &&
    part.NestedParam === null &&
    part.Repl === null &&
    part.Slice === null &&
    part.GlobSubst === OptUnset &&
    part.RcExpand === OptUnset &&
    part.Split === OptUnset &&
    !part.Excl &&
    !part.IsSet &&
    !part.Length &&
    !part.Width
  );
}

/** Proves the field boundary from a restricted set of directly quoted parts. */
function quotedValueIsScalar(
  quote: DblQuoted,
  dialect: ResolveWordOptions["dialect"],
  arrayNamerefs: ReadonlySet<string> | undefined,
): boolean {
  if (
    quote.Dollar ||
    !measuredPosition(quote.Left) ||
    !measuredPosition(quote.Right)
  )
    return false;
  let offset = quote.Left.Offset + 1;
  for (const part of quote.Parts ?? []) {
    if (part === null || part.Type === "TypedNil") return false;
    const start = nodePos(part);
    const end = nodeEnd(part);
    // The parser can omit continuations from literal payloads or between parts.
    if (
      !measuredPosition(start) ||
      !measuredPosition(end) ||
      start.Offset !== offset
    )
      return false;
    switch (part.Type) {
      case "Lit":
        // sh-ast keeps the escape in the literal node. A protected dollar
        // contributes literal text without opening another expansion.
        if (
          typeof part.Value !== "string" ||
          part.Value.replaceAll("\\$", "").includes("\\") ||
          end.Offset - start.Offset !== utf8.encode(part.Value).length
        )
          return false;
        break;
      case "ParamExp":
        if (!scalarNamedParameter(part, dialect, arrayNamerefs)) return false;
        break;
      case "CmdSubst":
        break;
      case "ArithmExp":
        if (dialect !== "bash") return false;
        break;
      default:
        return false;
    }
    offset = end.Offset;
  }
  return offset === quote.Right.Offset;
}

/**
 * Whether a wrapper option's operand word supplies exactly one argument, so the
 * scan can step over it. An empty `"$@"` or unquoted parameter would make the
 * following word the operand instead. Without a dialect, Bash bounds apply.
 * {@link describeWord} gives every Zsh parameter a zero minimum, but a quoted
 * or literal part guarantees a field, so only the maximum matters there.
 * A quoted nameref to an array's `[@]` can supply any number of fields.
 * @internal
 */
export function occupiesOneField(
  word: Node | null | undefined,
  dialect: ResolveWordOptions["dialect"],
  arrayNamerefs: ReadonlySet<string> | undefined,
): boolean {
  if (word?.Type !== "Word") return false;
  const parts = nodeArray(word.Parts);
  const namesArray = parts.some(
    (part) =>
      part.Type === "DblQuoted" &&
      nodeArray(part.Parts).some(
        (inner) =>
          inner.Type === "ParamExp" &&
          typeof inner.Param?.Value === "string" &&
          arrayNamerefs?.has(inner.Param.Value) === true,
      ),
  );
  const { fields } = describeWord(word, {
    context: "command-argument",
    dialect: dialect ?? "bash",
  });
  if (namesArray || fields.max !== 1) return false;
  return (
    fields.min === 1 ||
    (dialect === "zsh" &&
      parts.some(({ Type }) => Type !== "ParamExp" && Type !== "CmdSubst"))
  );
}

/**
 * Returns the fixed scalar assignment prefix of a one-field wrapper operand.
 * The prefix anchors the field. Quoted scalar expansions and Bash tilde
 * replacements preserve its boundary, as do locale-dependent ANSI-C quotes.
 * Brace and pathname expansion must be ruled out for the full word.
 * @internal
 */
export function singleFieldAssignmentPrefix(
  word: Node | null | undefined,
  dialect: ResolveWordOptions["dialect"],
  arrayNamerefs?: ReadonlySet<string>,
): string | undefined {
  if (word?.Type !== "Word" || word.Parts?.includes(null)) return undefined;
  const parts = nodeArray(word.Parts);
  const prefix = scalarAssignmentPrefix(parts[0]);
  if (
    prefix === undefined ||
    hasUnsupportedWordSyntax(word, parts, dialect ?? "zsh") ||
    observeBraces(word, dialect !== "posix", dialect) !== false ||
    hasUnquotedBracketExpression(parts)
  ) {
    return undefined;
  }
  for (const part of parts) {
    if (part.Type === "Lit") {
      // Wrapper options do not establish whether EXTENDED_GLOB is enabled.
      if (
        typeof part.Value !== "string" ||
        decodeUnquotedLit(part.Value, dialect ?? "zsh", true).hasGlob
      )
        return undefined;
      continue;
    }
    const result = resolvePart(part, "unquoted", true, dialect);
    if (result.ok) continue;
    if (
      part.Type === "DblQuoted" &&
      quotedValueIsScalar(part, dialect, arrayNamerefs)
    )
      continue;
    if (part.Type === "SglQuoted" && part.Dollar && result.reason === "locale")
      continue;
    return undefined;
  }
  return prefix;
}

/** Counts literal brace alternatives and records how many lack a field anchor. */
function literalAlternatives(
  parts: readonly (Node | null)[] | null,
): { total: number; empty: number } | undefined {
  let total = 1;
  let empty = 1;
  for (const part of parts ?? []) {
    if (part?.Type === "BraceExp") {
      // Sequence endpoints do not give an explicit list, and shells disagree
      // on the syntax and interpretation of ranges.
      if (part.Sequence || !part.Elems?.length) return undefined;
      let alternatives = 0;
      let unanchored = 0;
      for (const item of part.Elems) {
        const count = item && literalAlternatives(item.Parts);
        if (!count) return undefined;
        alternatives += count.total;
        unanchored += count.empty;
      }
      total *= alternatives;
      empty *= unanchored;
      if (!Number.isSafeInteger(total)) return undefined;
    } else if (part?.Type === "Lit" && typeof part.Value === "string") {
      // An alternative can introduce a new leading tilde after brace expansion.
      if (part.Value.includes("~")) return undefined;
      if (decodeUnquotedLit(part.Value).text !== "") empty = 0;
    } else if (part?.Type === "SglQuoted" || part?.Type === "DblQuoted") {
      if (part.Type === "DblQuoted" && part.Dollar) return undefined;
      empty = 0;
    } else {
      return undefined;
    }
  }
  return { total, empty };
}

/** Gives supported literal brace lists finite counts without enumerating their Cartesian product. */
function braceFields(
  parts: Word["Parts"],
  observation: Observation,
): WordFacts["fields"] {
  if (
    [...observation.features].some(
      (feature) => feature !== "brace" && feature !== "locale",
    )
  ) {
    return { min: 0, max: null };
  }
  const count = literalAlternatives(parts);
  if (!count) return { min: 0, max: null };
  const dialect = observation.options.dialect;
  const bashCount = count.total - count.empty;
  if (dialect === "bash") return { min: bashCount, max: bashCount };
  return { min: count.total, max: count.total };
}

/** Observes a missing argument while retaining its slot in command inventory. */
function missingWordFacts(): WordFacts {
  return {
    resolution: { static: false, reason: "unsupported" },
    features: ["unsupported"],
    fields: { min: 0, max: null },
    knownPrefix: "",
    knownSuffix: "",
    basename: { known: false },
    quoted: false,
  };
}

/**
 * Observes the exact resolution, field bounds and literal edges of a syntax word.
 * Bounds concern successful expansion of a parser-produced tree for the
 * selected dialect, with the word's enclosing context supplied where relevant.
 * The shell is non-interactive and uses its default options: normal Bash,
 * native Zsh (`zsh -f`, with EXTENDED_GLOB, SH_WORD_SPLIT and GLOB_SUBST off),
 * mksh, or dash. Bash nullglob may be enabled. The caller can indicate
 * suppressed filename or brace expansion. Environment, variable values
 * (including array values) and message catalogs are arbitrary. A plain named
 * parameter in double quotes contributes one field under the assumption that
 * the name is not a nameref to an array. Field counts do not track runtime
 * variable attributes. Wrapper resolution uses the same assumption for names
 * without literal array-nameref evidence in the analyzed tree. Dynamic or
 * sourced declarations and changes to nameref targets are outside that model.
 * Builtin recognition assumes names such as command, builtin, export, readonly
 * and local refer to the shell's own utilities, with alias and function shadowing
 * outside the model. Other non-default options and caller-built or mutated
 * syntax are outside the guarantee. Unbounded cases retain no literal edge
 * guarantees.
 * Facts hold for the text delivered by the parser. Input containing a raw
 * carriage return anywhere, including quotes, unquoted words, text mixed
 * with expansions, and heredoc bodies, is outside the model until
 * {@link https://github.com/mike-north/sh-ast/issues/127 | sh-ast#127} is fixed.
 * The byte-span check still reports unsupported when it detects missing quoted bytes.
 *
 * @param word - A Word node from sh-ast.
 * @param options - Assumptions about the shell and the position of the word.
 * @throws TypeError if the dialect is missing or the node is neither Word nor TypedNil.
 * @throws `ShAnalyzeResourceError` if the host exhausts its stack while copying a brace observation.
 * @public
 */
export function describeWord(
  word: Node,
  options: DescribeWordOptions,
): WordFacts {
  if (typeof options.dialect !== "string")
    throw new TypeError("describeWord requires a dialect");
  if (word.Type === "TypedNil") return missingWordFacts();
  if (word.Type !== "Word") {
    throw new TypeError(
      `describeWord expects a "Word" node, got "${word.Type}"`,
    );
  }
  const parts = nodeArray(word.Parts);
  if (hasUnsupportedWordSyntax(word, parts, options.dialect))
    return { ...missingWordFacts(), quoted: true };
  const braceExpansion = canExpandBraces(options);
  const braces = word.Parts?.includes(null)
    ? "unsupported"
    : observeBraces(word, braceExpansion, options.dialect);
  const resolution = resolveObservedWord(word, options, braces);
  const declarationAssignment = isProtectedDeclarationAssignment(
    parts,
    options,
  );
  const observation: Observation = {
    options: declarationAssignment
      ? { ...options, filenameGeneration: false }
      : options,
    features: new Set(),
    quoted: false,
    generatedGlob: false,
    missing: false,
    opaqueBraceOperand: false,
    zshParameter: false,
    mkshEquals: false,
    truncatesWord: false,
  };
  const fragment = summarize(
    word,
    options.context === undefined ? "unknown" : "unquoted",
    observation,
  );
  const { features, quoted } = observation;
  if (!resolution.static) features.add(resolution.reason);
  const braceParts = typeof braces === "object" ? braces.Parts : word.Parts;
  const expanded =
    braceExpansion &&
    ((braces !== false && braces !== "unsupported") ||
      (word.Parts?.some((part) => part?.Type === "BraceExp") ?? false));
  const glob =
    observation.options.filenameGeneration !== false && features.has("glob");
  const nullglobFromExpansion =
    options.filenameGeneration !== false &&
    observation.generatedGlob &&
    options.dialect === "bash";
  let fields: WordFacts["fields"];
  if (resolution.static) {
    const count = fragment.required ? 1 : 0;
    fields = { min: count, max: count };
  } else if (
    observation.missing ||
    observation.opaqueBraceOperand ||
    (options.dialect === "mksh" &&
      options.context === "declaration-argument" &&
      mkshDeclarationMaySplit(parts)) ||
    braces === "unsupported" ||
    braces === "unbounded" ||
    glob
  )
    fields = { min: 0, max: null };
  else if (declarationAssignment) fields = { min: 1, max: 1 };
  else if (expanded) fields = braceFields(braceParts, observation);
  else
    fields = {
      min: fragment.required && !nullglobFromExpansion ? 1 : 0,
      max: fragment.many ? null : 1,
    };

  if (observation.zshParameter) fields = { min: 0, max: fields.max };

  const edges = fields.max === 1 && braces !== "unsupported" && !expanded;
  const knownPrefix = resolution.static
    ? resolution.text
    : edges
      ? fragment.prefix
      : "";
  const knownSuffix = resolution.static
    ? resolution.text
    : edges &&
        !observation.truncatesWord &&
        !observation.zshParameter &&
        !observation.mkshEquals
      ? fragment.suffix
      : "";
  const slash = knownSuffix.lastIndexOf("/");
  const component =
    resolution.static || slash !== -1 ? knownSuffix.slice(slash + 1) : "";
  const basename =
    fields.min === 1 && fields.max === 1 && component !== ""
      ? { known: true as const, text: component }
      : { known: false as const };
  return {
    resolution,
    features: resolution.static
      ? []
      : FEATURE_ORDER.filter((reason) => features.has(reason)),
    fields,
    knownPrefix,
    knownSuffix,
    basename,
    quoted,
  };
}

/** Declaration utility names that can be reached by each shell. */
const declarationUtilities: Record<
  DescribeWordOptions["dialect"],
  ReadonlySet<string>
> = {
  posix: new Set(["export", "readonly", "local"]),
  bash: new Set(["export", "readonly", "local", "typeset", "declare"]),
  mksh: new Set(["export", "readonly", "local", "typeset", "integer"]),
  zsh: new Set([
    "export",
    "readonly",
    "local",
    "typeset",
    "declare",
    "integer",
  ]),
};

/** Native Zsh modifiers can compose before the utility word. */
const zshPrecommands: ReadonlySet<string> = new Set([
  "noglob",
  "nocorrect",
  "-",
  "exec",
  "command",
  "builtin",
]);

/** Locate possible declaration operands and the first word after a Zsh modifier. */
function declarationOperands(
  args: readonly (Word | null)[],
  options: DescribeWordOptions,
): { first: number; certain: boolean; modifiedFrom: number } {
  const { dialect } = options;
  const text = (index: number): string | undefined => {
    const word = args.at(index);
    const resolved = word && resolveWord(word, options);
    return resolved?.static ? resolved.text : undefined;
  };
  let index = 0;
  let modifiedFrom = Infinity;
  const ordinary = () => ({ first: Infinity, certain: false, modifiedFrom });
  let utility = text(index);
  while (
    utility !== undefined &&
    (utility === "command" ||
      utility === "builtin" ||
      (dialect === "zsh" && zshPrecommands.has(utility)))
  ) {
    const command = utility === "command";
    const exec = utility === "exec";
    if (utility === "builtin" && dialect === "posix") return ordinary();
    if (dialect === "zsh") modifiedFrom = Math.min(modifiedFrom, index + 1);
    utility = text(++index);
    while (command && utility !== undefined && /^-p+$/.test(utility))
      utility = text(++index);
    while (exec && (utility === "-a" || utility === "-c" || utility === "-l")) {
      index += utility === "-a" ? 2 : 1;
      utility = text(index);
    }
    if (utility === "--") utility = text(++index);
    // Remaining flags cannot name a declaration utility.
    if (utility?.startsWith("-") && !(dialect === "zsh" && utility === "-"))
      return ordinary();
  }
  if (index >= args.length - 1) return ordinary();
  if (utility === undefined)
    return { first: index + 1, certain: false, modifiedFrom };
  return declarationUtilities[dialect].has(utility)
    ? { first: index + 1, certain: modifiedFrom === Infinity, modifiedFrom }
    : ordinary();
}

/** Keeps only the literal prefix or suffix shared by both expansion outcomes. */
function sharedEdge(left: string, right: string, suffix = false): string {
  let length = 0;
  while (length < Math.min(left.length, right.length)) {
    const index = suffix ? -length - 1 : length;
    if (left.at(index) !== right.at(index)) break;
    length++;
  }
  return suffix ? left.slice(left.length - length) : left.slice(0, length);
}

/** A dynamic utility can put the same word in either expansion context. */
function combineDeclarationFacts(
  ordinary: WordFacts,
  declaration: WordFacts,
): WordFacts {
  const ordinaryResolution = ordinary.resolution;
  const declarationResolution = declaration.resolution;
  let resolution = ordinaryResolution.static
    ? declarationResolution
    : ordinaryResolution;
  if (
    ordinaryResolution.static &&
    declarationResolution.static &&
    ordinaryResolution.text !== declarationResolution.text
  ) {
    resolution = { static: false, reason: "unsupported" };
  }
  const fields = {
    min: Math.min(ordinary.fields.min, declaration.fields.min),
    max:
      ordinary.fields.max === null || declaration.fields.max === null
        ? null
        : Math.max(ordinary.fields.max, declaration.fields.max),
  };
  const atMostOne = fields.max !== null && fields.max <= 1;
  const basename = ordinary.basename;
  return {
    resolution,
    features: resolution.static
      ? []
      : FEATURE_ORDER.filter(
          (reason) =>
            reason === resolution.reason ||
            ordinary.features.includes(reason) ||
            declaration.features.includes(reason),
        ),
    fields,
    knownPrefix: atMostOne
      ? sharedEdge(ordinary.knownPrefix, declaration.knownPrefix)
      : "",
    knownSuffix: atMostOne
      ? sharedEdge(ordinary.knownSuffix, declaration.knownSuffix, true)
      : "",
    basename:
      atMostOne &&
      fields.min === 1 &&
      basename.known &&
      declaration.basename.known &&
      basename.text === declaration.basename.text
        ? basename
        : { known: false },
    quoted: ordinary.quoted || declaration.quoted,
  };
}

/** Observe argument words with the declaration context supplied by their call. @internal */
export function commandWordFacts(
  args: readonly (Word | null)[],
  options: DescribeWordOptions,
): (index: number) => WordFacts {
  const operands = declarationOperands(args, options);
  const declaration = { ...options, context: "declaration-argument" } as const;
  const { dialect } = options;
  return (index) => {
    const word = args.at(index);
    if (word == null) return missingWordFacts();
    let facts: WordFacts | undefined;
    if (index >= operands.first) {
      const parts = nodeArray(word.Parts);
      const assignment = assignmentArgumentKind(parts);
      if (dialect === "mksh" && mkshDeclarationMaySplit(parts)) {
        facts = describeWord(word, declaration);
      } else if (
        assignment !== undefined ||
        (dialect === "zsh" && zshAssignmentValueStart(parts))
      ) {
        const declared = describeWord(word, declaration);
        // Dash does not recognize append or indexed names as scalar assignments.
        facts =
          operands.certain && (dialect !== "posix" || assignment === "scalar")
            ? declared
            : combineDeclarationFacts(describeWord(word, options), declared);
      }
    }
    facts ??= describeWord(word, options);
    if (index < operands.modifiedFrom) return facts;
    return {
      ...facts,
      fields: { min: 0, max: facts.fields.max },
      knownSuffix: facts.resolution.static ? facts.knownSuffix : "",
      basename: { known: false },
    };
  };
}
