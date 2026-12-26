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
 * The baseline followed the `command` builtin after an external wrapper. `env`
 * and `nohup` look up an executable of that name, so those chains now end there.
 */
function endingAtExternalCommand(row: unknown): unknown {
  const { chain, chainIndices, ...rest } = object(row);
  const words = objects(chain);
  const end = words.findIndex(
    ({ text }, index) =>
      text === "command" &&
      ["env", "nohup"].includes(String(words[index - 1]?.text)),
  );
  if (end === -1) return row;
  assert.ok(Array.isArray(chainIndices));
  return {
    ...rest,
    chain: words.slice(0, end + 1),
    chainIndices: chainIndices.slice(0, end + 1),
    effective: words[end],
  };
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
      actual.inventory,
      expected.inventory,
      caseIndex,
      script,
      "enumerateCommands",
    );
    compareRows(
      actual.argv0,
      objects(expected.argv0).map(endingAtExternalCommand),
      caseIndex,
      script,
      "resolveArgv0",
    );
  }
});
