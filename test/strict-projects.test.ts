/** Aggregate validation must type-check helper files in every authored test project, preserving tsd's negative assertions. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { object } from "./support.ts";

/** Each check gets its own sources and generated files so the scenarios can overlap. */
const root = resolve(import.meta.dirname, "..");

function snapshot(t: TestContext, source: string): string {
  const temp = join(root, "temp");
  mkdirSync(temp, { recursive: true });
  const dir = mkdtempSync(join(temp, "strict-project-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  for (const name of readdirSync(source)) {
    if (
      !["node_modules", "temp", "scratch", ".git", ".pnpm-store"].includes(name)
    )
      cpSync(join(source, name), join(dir, name), { recursive: true });
  }
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  return dir;
}

interface CommandResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Preserve process diagnostics, including normal nonzero exits from negative controls. */
function run(cwd: string, ...args: string[]): Promise<CommandResult> {
  return new Promise((resolveRun, reject) => {
    execFile(
      "pnpm",
      args,
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, pnpm_config_verify_deps_before_run: "false" },
      },
      (error, stdout, stderr) => {
        if (error === null) resolveRun({ status: 0, stdout, stderr });
        else if (typeof error.code === "number")
          resolveRun({ status: error.code, stdout, stderr });
        else reject(new Error("could not run pnpm", { cause: error }));
      },
    );
  });
}

/** Optional audit receipts retain command output outside the ordinary test artifacts. */
function receipt(name: string, output: string): void {
  if (process.env.GATE_AUDIT_DIR)
    writeFileSync(join(process.env.GATE_AUDIT_DIR, name), output);
}

await test(
  "all test projects enforce strict noImplicitAny and aggregate check rejects helper TS7006",
  { concurrency: true },
  async (t) => {
    const clean = snapshot(t, root);
    const build = await run(clean, "build");
    assert.equal(build.status, 0, build.stdout + build.stderr);
    const fixtures = [
      { helper: "test/analysis/implicit-helper.ts", imported: false },
      { helper: "test-d/implicit-helper.ts", imported: true },
      { helper: "test-d/unimported-helper.ts", imported: false },
    ].map((fixture) => ({ ...fixture, dir: snapshot(t, clean) }));

    await Promise.all([
      t.test("clean aggregate and strict configuration", async () => {
        const baseline = await run(clean, "check");
        receipt("strict-baseline.log", baseline.stdout + baseline.stderr);
        assert.equal(baseline.status, 0, baseline.stdout + baseline.stderr);
        for (const config of [
          "tsconfig.json",
          "tsconfig.test.json",
          "test-d/tsconfig.json",
        ]) {
          const result = await run(
            clean,
            "exec",
            "tsc",
            "-p",
            config,
            "--showConfig",
          );
          assert.equal(result.status, 0, result.stdout + result.stderr);
          receipt(
            config.replaceAll("/", "-") + ".showConfig.json",
            result.stdout,
          );
          const options = object(
            object(JSON.parse(result.stdout)).compilerOptions,
          );
          assert.equal(options.strict, true);
          assert.equal(options.noImplicitAny, true);
        }
      }),
      ...fixtures.map(({ helper, imported, dir }) =>
        t.test(`aggregate rejects ${helper}`, async (subtest) => {
          const path = join(dir, helper);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(
            path,
            '/** A helper boundary must require an explicit input type. */\nexport function identity(value): boolean { return typeof value === "string"; }\n',
          );
          if (imported) {
            const entry = join(dir, "test-d/index.test-d.ts");
            writeFileSync(
              entry,
              readFileSync(entry, "utf8") +
                '\nimport { identity } from "./implicit-helper.js";\nexpectType<boolean>(identity("x"));\n',
            );
          }
          const format = await run(
            dir,
            "exec",
            "prettier",
            "--write",
            helper,
            "test-d/index.test-d.ts",
          );
          assert.equal(format.status, 0, format.stdout + format.stderr);

          const result = await run(dir, "check");
          const output = result.stdout + result.stderr;
          receipt(helper.replaceAll("/", "-") + ".check.log", output);
          subtest.diagnostic(`aggregate status ${String(result.status)}`);
          assert.notEqual(
            result.status,
            0,
            `aggregate check passed an implicit parameter in ${helper}`,
          );
          assert.ok(output.includes(helper), output);
          assert.match(
            output,
            /TS7006|Parameter ['"]?value['"]? implicitly has an ['"]?any['"]? type/,
          );

          if (imported) {
            // Ordinary tsc is a diagnostic oracle, with the negative tsd assertions intact.
            const compiler = await run(
              dir,
              "exec",
              "tsc",
              "-p",
              "test-d/tsconfig.json",
              "--pretty",
              "false",
            );
            const diagnostics = compiler.stdout + compiler.stderr;
            receipt("declaration-helper-tsc.log", diagnostics);
            assert.match(diagnostics, /implicit-helper\.ts.*TS7006/);
          }
        }),
      ),
    ]);
  },
);
