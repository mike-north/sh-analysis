/** Captures the legacy observation contract from an isolated build of a Git commit. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  observeParity,
  parityCorpus,
  PARITY_SEED,
} from "../test/analysis/fixtures/parity-corpus.ts";
import type { ParityAnalyzer } from "../test/analysis/fixtures/parity-corpus.ts";

const root = resolve(import.meta.dirname, "..");
const ref = process.argv.at(2);
assert.ok(process.argv.length <= 3, "Usage: scripts/gen-parity-baseline [ref]");
const revision =
  ref === undefined
    ? ["merge-base", "HEAD", "origin/main"]
    : ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"];
const commit = execFileSync("git", revision, {
  cwd: root,
  encoding: "utf8",
}).trim();

function isParityAnalyzer(module: unknown): module is ParityAnalyzer {
  return (
    typeof module === "object" &&
    module !== null &&
    "resolveWord" in module &&
    typeof module.resolveWord === "function" &&
    "enumerateCommands" in module &&
    typeof module.enumerateCommands === "function" &&
    "resolveArgv0" in module &&
    typeof module.resolveArgv0 === "function"
  );
}

const temp = mkdtempSync(join(tmpdir(), "sh-analysis-parity-"));
const checkout = join(temp, "baseline");
try {
  execFileSync("git", ["worktree", "add", "--detach", checkout, commit], {
    cwd: root,
    stdio: "inherit",
  });
  try {
    execFileSync("pnpm", ["install", "--frozen-lockfile"], {
      cwd: checkout,
      stdio: "inherit",
    });
    execFileSync("pnpm", ["build"], { cwd: checkout, stdio: "inherit" });
    const analyzer: unknown = await import(
      pathToFileURL(join(checkout, "dist/index.js")).href
    );
    assert.ok(
      isParityAnalyzer(analyzer),
      "baseline build must export the parity API",
    );
    const cases = parityCorpus().map((script) =>
      observeParity(analyzer, script),
    );
    // Keep one generated record per script for localized diffs.
    const records = cases
      .map((value) => `    ${JSON.stringify(value)}`)
      .join(",\n");
    const fixture = join(root, "test/analysis/fixtures");
    mkdirSync(fixture, { recursive: true });
    writeFileSync(
      join(fixture, "parity-baseline.json"),
      `{\n  "commit": ${JSON.stringify(commit)},\n  "seed": ${String(PARITY_SEED)},\n  "cases": [\n${records}\n  ]\n}\n`,
    );
    const words = cases.reduce((count, value) => count + value.words.length, 0);
    const argv0 = cases.reduce((count, value) => count + value.argv0.length, 0);
    process.stdout.write(
      `Recorded ${String(cases.length)} inventories, ${String(words)} words, and ${String(argv0)} argv0 results from ${commit}.\n`,
    );
  } finally {
    execFileSync("git", ["worktree", "remove", "--force", checkout], {
      cwd: root,
      stdio: "inherit",
    });
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
