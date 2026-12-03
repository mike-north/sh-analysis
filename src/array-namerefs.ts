/** Collects literal Bash nameref declarations that may expose an array as fields. */
import type { CallExpr, DeclClause, Word } from "sh-ast";
import { resolvePart } from "./resolve-word.js";

/** Evidence follows the original syntax node even when its command site is copied. */
const namesByCall = new WeakMap<CallExpr, ReadonlySet<string>>();

/** Retains positive evidence when the same call is enumerated in a smaller tree. @internal */
export function recordArrayNamerefs(
  call: CallExpr,
  names: ReadonlySet<string>,
): void {
  const previous = namesByCall.get(call);
  if (previous !== names)
    namesByCall.set(call, previous ? new Set([...previous, ...names]) : names);
}

/** Returns names with a literal array nameref declaration in an observed tree. @internal */
export function observedArrayNamerefs(
  call: CallExpr,
): ReadonlySet<string> | undefined {
  return namesByCall.get(call);
}

/** Reads only literal word parts, without expanding or walking declaration operands. */
function literalWord(word: Word | null | undefined): string | undefined {
  if (!word?.Parts?.length) return undefined;
  let text = "";
  for (const part of word.Parts) {
    if (
      part?.Type !== "Lit" &&
      part?.Type !== "SglQuoted" &&
      part?.Type !== "DblQuoted"
    )
      return undefined;
    if (
      part.Type === "DblQuoted" &&
      part.Parts?.some((inner) => inner?.Type !== "Lit")
    )
      return undefined;
    const value = resolvePart(part, "unquoted", false, "bash");
    if (!value.ok) return undefined;
    text += value.text;
  }
  return text;
}

/** Reports literal list-valued declarations in builtin syntax or a direct builtin call. @internal */
export function collectArrayNamerefs(
  node: DeclClause | CallExpr,
  names: Set<string>,
): void {
  const isBuiltin = (text: unknown) =>
    text === "declare" || text === "typeset" || text === "local";
  const operands: (string | undefined)[] = [];
  if (node.Type === "DeclClause") {
    if (!isBuiltin(node.Variant?.Value)) return;
    for (const arg of node.Args ?? []) {
      if (arg?.Name === null && arg.Naked)
        operands.push(literalWord(arg.Value));
      else if (
        typeof arg?.Name?.Value === "string" &&
        !arg.Append &&
        !arg.Index
      ) {
        const value = literalWord(arg.Value);
        operands.push(`${arg.Name.Value}=${value ?? ""}`);
      } else operands.push(undefined);
    }
  } else {
    const head = literalWord(node.Args?.[0]);
    const first = head === "builtin" || head === "command" ? 1 : 0;
    if (!isBuiltin(literalWord(node.Args?.[first]))) return;
    for (const arg of (node.Args ?? []).slice(first + 1))
      operands.push(literalWord(arg));
  }
  let enablesNameref = false;
  for (const operand of operands) {
    if (operand === undefined) return;
    if (operand === "--" || !/^[+-][A-Za-z]+$/u.test(operand)) break;
    if (/^-[A-Za-z]*n/u.test(operand)) enablesNameref = true;
  }
  if (!enablesNameref) return;
  for (const operand of operands) {
    const name = /^([A-Za-z_][A-Za-z_0-9]*)=[A-Za-z_][A-Za-z_0-9]*\[@\]$/u.exec(
      operand ?? "",
    )?.[1];
    if (name) names.add(name);
  }
}
