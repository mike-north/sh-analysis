/**
 * Dialect-free compatibility against a committed golden from the branch's
 * merge base. The 110 scripts cover Bash, Bats, dash, Zsh and mksh. They
 * exercise 10,930 word results, 110 inventories and 168 argv0 results.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inspect, isDeepStrictEqual } from "node:util";
import { it } from "vitest";
import * as current from "sh-analysis";
import { object, objects } from "../support.js";
import {
  observeParity,
  parityCorpus,
  PARITY_SEED,
} from "./fixtures/parity-corpus.js";
import type { ScriptCase } from "./fixtures/parity-corpus.js";

const golden = object(
  JSON.parse(
    readFileSync(
      new URL("./fixtures/parity-baseline.json", import.meta.url),
      "utf8",
    ),
  ),
);
const cases = objects(golden.cases);

/** Print the reproducible script and both complete results on a mismatch. */
function compare(
  actual: unknown,
  expected: unknown,
  caseIndex: number,
  script: ScriptCase,
  operation: string,
): void {
  if (isDeepStrictEqual(actual, expected)) return;
  assert.fail(
    [
      `seed=0x${PARITY_SEED.toString(16)} case=${String(caseIndex)} ${operation}`,
      `script: ${inspect(script)}`,
      `current: ${inspect(actual, { depth: null, maxArrayLength: null })}`,
      `baseline: ${inspect(expected, { depth: null, maxArrayLength: null })}`,
    ].join("\n"),
  );
}

/**
 * sh-ast 0.16.0 added `ArithmExp.RightEnd`, which the baseline's parse lacks.
 * Drop it only where it is unset (no split closer), so a set value still fails.
 */
function withoutUnsetRightEnd(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value), (key, field: unknown) =>
    key === "RightEnd" &&
    typeof field === "object" &&
    field !== null &&
    "IsValid" in field &&
    field.IsValid === false
      ? undefined
      : field,
  );
}

/** Compare each row separately so word and command mismatches stay legible. */
function compareRows(
  actual: readonly unknown[],
  expected: unknown,
  caseIndex: number,
  script: ScriptCase,
  operation: string,
): void {
  assert.ok(Array.isArray(expected));
  compare(
    actual.length,
    expected.length,
    caseIndex,
    script,
    `${operation} count`,
  );
  for (const [index, row] of actual.entries()) {
    compare(
      row,
      expected[index],
      caseIndex,
      script,
      `${operation} row=${String(index)}`,
    );
  }
}

it("matches merge-base word resolution, inventory and argv0 without a dialect", () => {
  assert.equal(golden.seed, PARITY_SEED);
  assert.ok(typeof golden.commit === "string");
  assert.match(golden.commit, /^[0-9a-f]{40}$/u);
  const scripts = parityCorpus();
  assert.equal(cases.length, scripts.length);
  for (const [caseIndex, script] of scripts.entries()) {
    const actual = observeParity(current, script);
    const expected = cases[caseIndex];
    compareRows(actual.words, expected.words, caseIndex, script, "resolveWord");
    compare(
      withoutUnsetRightEnd(actual.inventory),
      expected.inventory,
      caseIndex,
      script,
      "enumerateCommands",
    );
    compareRows(
      actual.argv0,
      expected.argv0,
      caseIndex,
      script,
      "resolveArgv0",
    );
  }
});
