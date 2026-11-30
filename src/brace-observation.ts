/** Brace meaning is observed through public Go syntax operations, without changing caller records. */
import { InputError, splitBraces } from "sh-ast";
import type { Node, Word } from "sh-ast";
import { ShAnalyzeResourceError } from "./errors.js";
import type { ResolveWordOptions } from "./resolve-word.js";

/** Potential expansion is distinct from inability to trust escape or input interpretation. @internal */
export type BraceObservation = Word | false | "unbounded" | "unsupported";

/** Exact observed V8 stack refusal; other RangeError messages are not this known copy failure. */
const COPY_STACK_EXHAUSTION_MESSAGE = "Maximum call stack size exceeded";

/**
 * Isolate caller records using the host clone operation. Only its observed stack
 * exhaustion is adapted here; binding failures and unrelated clone exceptions
 * retain their own identity. No syntax-depth or schema policy is inferred.
 */
function copyWordForBraceObservation(word: Word): Word {
  try {
    return structuredClone(word);
  } catch (error) {
    if (
      error instanceof RangeError &&
      error.message === COPY_STACK_EXHAUSTION_MESSAGE
    ) {
      throw new ShAnalyzeResourceError("brace-observation-copy", error);
    }
    throw error;
  }
}

/** SplitBraces emits unpositioned literal delimiters for a group it could not expand. */
function retainedBrace(part: Node | null): "{" | "}" | undefined {
  if (
    part?.Type === "Lit" &&
    !part.ValuePos.IsValid &&
    !part.ValueEnd.IsValid &&
    (part.Value === "{" || part.Value === "}")
  )
    return part.Value;
  return undefined;
}

/** A separator left inside a recognized list makes its alternatives uncertain. */
function hasUnplacedBracePunctuation(part: Node | null): boolean {
  if (part?.Type === "Lit")
    return typeof part.Value === "string" && /[{},]/u.test(part.Value);
  return (
    part?.Type === "BraceExp" &&
    part.Elems?.some((word) =>
      word?.Parts?.some(hasUnplacedBracePunctuation),
    ) === true
  );
}

/** Bash can re-pair retained delimiters with neighboring brace lists. */
function observeBashBraceGroups(word: Word): BraceObservation {
  let retainedDepth = 0;
  let retainedGroup = false;
  let recognizedList = false;
  for (const part of word.Parts ?? []) {
    const delimiter = retainedBrace(part);
    if (delimiter === "{") {
      retainedDepth++;
      retainedGroup = true;
    } else if (delimiter === "}") {
      if (retainedDepth === 0) return "unbounded";
      retainedDepth--;
    } else if (part?.Type === "BraceExp") {
      recognizedList = true;
      if (hasUnplacedBracePunctuation(part)) return "unbounded";
    } else if (
      part?.Type === "Lit" &&
      typeof part.Value === "string" &&
      (/[{}]/u.test(part.Value) ||
        (retainedDepth === 0 && part.Value.includes(",")))
    ) {
      return "unbounded";
    }
  }
  if (retainedDepth !== 0 || (retainedGroup && recognizedList))
    return "unbounded";
  return recognizedList ? word : false;
}

/** mksh expands a nested list only when the containing group also expands. */
function observeMkshBraceGroups(word: Word): BraceObservation {
  let retainedDepth = 0;
  let retainedList = false;
  let expands = false;
  for (const part of word.Parts ?? []) {
    const delimiter = retainedBrace(part);
    if (delimiter === "{") retainedDepth++;
    if (delimiter === "}" && retainedDepth > 0) retainedDepth--;
    if (part?.Type !== "BraceExp") continue;
    if (retainedDepth > 0) retainedList = true;
    else {
      expands = true;
      if (
        part.Elems?.some((element) =>
          element?.Parts?.some(
            (child) =>
              child?.Type === "BraceExp" || retainedBrace(child) === "{",
          ),
        )
      )
        return "unbounded";
    }
  }
  if (!expands) return false;
  return retainedList ? "unbounded" : word;
}

/** Two unmatched openings make Zsh leave the remaining brace lists literal. */
function observeZshBraceGroups(word: Word): BraceObservation {
  const unmatched: number[] = [];
  let firstList = -1;
  let lastList = -1;
  for (const [index, part] of (word.Parts ?? []).entries()) {
    const delimiter = retainedBrace(part);
    if (delimiter === "{") unmatched.push(index);
    if (delimiter === "}") unmatched.pop();
    if (part?.Type === "BraceExp") {
      if (firstList === -1) firstList = index;
      lastList = index;
    }
  }
  if (firstList === -1) return false;
  const secondOpening = unmatched.at(1);
  if (secondOpening === undefined || lastList < secondOpening) return word;
  return firstList < secondOpening ? "unbounded" : false;
}

/**
 * Exclude protected openings locally, then let Go own brace grammar on an isolated copy.
 * Escape discrepancies remain uncertainty; this module never reparses brace syntax itself.
 * Current content is observed each time so edits cannot be hidden by an identity cache.
 * @internal
 */
export function observeBraces(
  word: Word,
  enabled = true,
  dialect?: ResolveWordOptions["dialect"],
): BraceObservation {
  let candidate = false;
  let unquotedClosing = false;
  let unquotedComma = false;
  let escaped = false;
  let escapeCrossesPart = false;
  let protectedNext = false;
  for (const part of word.Parts ?? []) {
    escapeCrossesPart ||= protectedNext;
    if (part?.Type !== "Lit" || typeof part.Value !== "string") {
      protectedNext = false;
      continue;
    }
    for (const character of part.Value) {
      if (protectedNext) {
        protectedNext = false;
      } else if (character === "\\") {
        protectedNext = true;
        escaped = true;
      } else if (character === "{") {
        candidate = true;
      } else if (character === "}") {
        unquotedClosing = true;
      } else if (character === ",") {
        unquotedComma = true;
      }
    }
  }
  if (escapeCrossesPart) {
    return "unsupported";
  }
  if (!enabled) return false;
  if (!candidate)
    return dialect === "bash" && unquotedClosing ? "unbounded" : false;
  if (escaped) {
    // mksh needs an unquoted comma. Protected commas alone cannot form a list.
    if (dialect === "mksh" && !unquotedComma) return false;
    return "unsupported";
  }
  const observed = copyWordForBraceObservation(word);
  try {
    splitBraces(observed);
  } catch (error) {
    if (error instanceof InputError) {
      return "unsupported";
    }
    throw error;
  }
  if (dialect === "bash") return observeBashBraceGroups(observed);
  if (dialect === "mksh") return observeMkshBraceGroups(observed);
  if (dialect === "zsh") return observeZshBraceGroups(observed);
  // SplitBraces' boolean reports processing, not necessarily a resulting BraceExp.
  return observed.Parts?.some((part) => part?.Type === "BraceExp")
    ? observed
    : false;
}
