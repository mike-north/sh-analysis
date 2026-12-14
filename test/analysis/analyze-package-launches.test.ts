/**
 * Package-runner launch boundaries follow each runner's command-line grammar.
 * @see https://docs.npmjs.com/cli/v11/commands/npm-exec/
 * @see https://docs.npmjs.com/cli/v11/using-npm/config/
 * @see https://pnpm.io/cli/exec
 * @see https://pnpm.io/cli/dlx
 * @see https://yarnpkg.com/cli/dlx
 * @see https://yarnpkg.com/cli/exec
 * @see https://bun.com/docs/pm/bunx
 * @see https://github.com/oven-sh/bun/blob/bun-v1.4.5/src/runtime/cli/bunx_command.rs
 * @see https://docs.astral.sh/uv/guides/tools/
 * @see https://docs.astral.sh/uv/reference/cli/#uv-tool-run
 * @see https://github.com/astral-sh/uv/blob/main/crates/uv-tool-commands/src/run.rs
 */
import { describe, expect, it } from "vitest";
import { parseSync } from "sh-ast";
import { enumerateCommands, resolveCommandLaunches } from "../../src/index.js";

function site(source: string) {
  const result = enumerateCommands(parseSync(source), {
    dialect: "bash",
  }).commands.at(0);
  if (!result) throw new Error("Expected an invocation");
  return result;
}

describe("package-runner launch arguments", () => {
  it.each([
    ["npx --yes -p typescript -- tsc --help", "tsc", [5, 6]],
    ["npx --package=typescript tsc -- --help", "tsc", [2, 3, 4]],
    ["npx --no-install -p typescript tsc", "tsc", [4]],
    ["npx -p typescript --yes false", "false", [4]],
    ["npx --shell bash -p typescript tsc --package=argument", "tsc", [5, 6]],
    [
      "npm --prefix project exec --workspace app --package typescript -- tsc --help",
      "tsc",
      [9, 10],
    ],
    [
      "npm x tsc --loglevel silent --package=typescript -- --showConfig",
      "tsc",
      [2, 7],
    ],
    [
      "npm exec -p --package typescript tsc before -- -- after",
      "tsc",
      [5, 6, 8, 9],
    ],
    [
      "npm exec -gp --registr=https://example.test --package=typescript -- tsc",
      "tsc",
      [6],
    ],
    ["npm exec --version=false --package=typescript tsc", "tsc", [4]],
    ["npm exec --yes false --package=typescript tsc", "tsc", [5]],
    [
      "pnpm -C project -r exec --filter app -- eslint . -r",
      "eslint",
      [8, 9, 10],
    ],
    [
      "pnpm exec --workspace-concurrency=4 --resume-from app tool -- --version",
      "tool",
      [5, 6, 7],
    ],
    [
      "pnpm dlx --allow-build esbuild --package @example/pkg -- tool --help",
      "tool",
      [7, 8],
    ],
    [
      "pnpm dlx --config.registry=https://example.test --package=typescript tsc",
      "tsc",
      [4],
    ],
    [
      "pnpm dlx --minimum-release-age 1440 --package=typescript tsc",
      "tsc",
      [5],
    ],
    ["yarn --cwd=project exec -- echo --help", "echo", [4, 5]],
    ["yarn exec echo -- --version", "echo", [2, 3, 4]],
    [
      "yarn --cwd project dlx -q -p typescript --package=ts-node ts-node --transpile-only",
      "ts-node",
      [8, 9],
    ],
    [
      "bunx --no-install --env-file .env -- -p typescript tsc --version",
      "tsc",
      [7, 8],
    ],
    [
      "bun x --cwd project --minimum-release-age=3600 -p=typescript tsc --help",
      "tsc",
      [6, 7],
    ],
    ["bunx --version -p typescript tsc --help", "tsc", [4, 5]],
    [
      "uvx --with rich --with-requirements requirements.txt -p3.12 -- ruff check --help",
      "ruff",
      [7, 8, 9],
    ],
    [
      "uv --directory project tool --offline run --from httpie http GET",
      "http",
      [8, 9],
    ],
    [
      "uv tool run --index https://pypi.org/simple ruff@0.8.0 check .",
      "ruff",
      [5, 6, 7],
    ],
    ["uvx ruff@latest -- --help", "ruff", [1, 2, 3]],
    ["uvx 'mypy[reports]>=1.13.0' check", "mypy", [1, 2]],
    ["uvx python3 --version", "python", [1, 2]],
    ["uvx --from ruff ruff@0.8.0", "ruff@0.8.0", [3]],
  ])(
    "projects the executable and source indices in %s",
    (source, program, argvIndices) => {
      expect(resolveCommandLaunches(site(source))).toMatchObject([
        {
          state: "located",
          commandIndex: argvIndices[0],
          argvIndices,
          initialArgv0: {
            chainIndices: [argvIndices[0]],
            effective: { static: true, text: program },
          },
        },
      ]);
    },
  );

  /** @see https://pnpm.io/10.x/cli/dlx#--package-name */
  it.each([
    ["pnpm --package=typescript dlx tsc --version", [3, 4]],
    ["pnpm --package typescript dlx tsc exec", [4, 5]],
    ["pnpm --package exec dlx tsc --version", [4, 5]],
  ])(
    "selects dlx after a leading package option in %s",
    (source, argvIndices) => {
      expect(resolveCommandLaunches(site(source))).toMatchObject([
        {
          state: "located",
          commandIndex: argvIndices[0],
          argvIndices,
          initialArgv0: { effective: { static: true, text: "tsc" } },
        },
      ]);
    },
  );

  it("resolves outer and inner wrappers using original indices across npm options", () => {
    expect(
      resolveCommandLaunches(
        site(
          "sudo -u build /usr/bin/npm exec --package my-tool env --loglevel=silent LABEL=ci tool -- --help",
        ),
      ),
    ).toMatchObject([
      {
        launcher: "/usr/bin/npm",
        launcherIndex: 3,
        commandIndex: 7,
        argvIndices: [7, 9, 10, 12],
        initialArgv0: {
          chainIndices: [7, 10],
          effective: { static: true, text: "tool" },
        },
      },
    ]);
  });

  it.each([
    ["npx pkg@1.2 --help", 1, [1, 2]],
    ["npx pkg --help", 1, [1, 2]],
    ["npm x -- @scope/name@latest --help", 3, [3, 4]],
    ["npm exec foo@latest bar --package=@npmcli/foo", 2, [2, 3], "foo@latest"],
    ["pnpm dlx --allow-build esbuild @scope/tool@next build", 4, [4, 5]],
    ["yarn dlx -q pkg@1.2 argument", 3, [3, 4]],
    ["yarn dlx -p pkg @scope/tool@next argument", 4, [4, 5], "tool"],
    ["bun x https://example.test/tool.tgz argument", 2, [2, 3]],
    ["uvx git+https://example.test/tool.git argument", 1, [1, 2]],
  ] as const)(
    "keeps the operand provenance in %s",
    (source, operand, argvIndices, program?: string) => {
      expect(resolveCommandLaunches(site(source))).toMatchObject([
        program === undefined
          ? {
              state: "unknown",
              reason: "package-bin",
              atIndex: operand,
              argvIndices,
            }
          : {
              state: "located",
              commandIndex: operand,
              argvIndices,
              initialArgv0: { effective: { static: true, text: program } },
            },
      ]);
    },
  );

  it("keeps dynamic arguments and exactly one dynamic binary word in the projection", () => {
    const input = site('pnpm dlx --package="$PACKAGE" -- "$BIN" "$ARG" *.js');
    expect(resolveCommandLaunches(input)).toMatchObject([
      {
        state: "located",
        commandIndex: 4,
        argvIndices: [4, 5, 6],
        initialArgv0: { effective: { static: false, reason: "expansion" } },
      },
    ]);
    expect(input.argv.slice(5)).toEqual([
      { static: false, reason: "expansion" },
      { static: false, reason: "glob" },
    ]);
  });
});

describe("package-runner grammar boundaries", () => {
  it.each([
    "npx --help typescript",
    "npx --version",
    "npm exec tsc --help",
    "npm x --version -- tsc",
    "pnpm --version exec tool",
    "pnpm exec --help tool",
    "pnpm dlx --version",
    "yarn --version",
    "yarn dlx --help pkg",
    "yarn exec --help echo",
    "bunx --version",
    "bun x --help -p typescript tsc",
    "uvx --help ruff",
    "uvx --version",
    "uv --version",
    "uv tool run --help ruff",
    "uv tool run --version",
    "uv tool run",
    "npm --version",
    "npm install pkg",
    "pnpm --frozen-lockfile install",
    "pnpm install",
    "pnpm -r build",
    "pnpm --dir exec install",
    "pnpm --unmodelled=on install dlx",
    "pnpm --unmodelled=on --dir exec install",
    "pnpm run exec tool",
    'pnpm "$SUBCOMMAND" tool',
    "yarn --cwd x install",
    "yarn --cwd=dlx install",
    "yarn run dlx tool",
    "bun --revision",
    "bun run test",
    "bun run x tool",
    "uv tool install ruff",
    'uv tool "$ACTION" ruff',
    "uv --unmodelled=on tool install run",
  ])("finds no package launch in %s", (source) => {
    expect(resolveCommandLaunches(site(source))).toEqual([]);
  });

  it.each([
    ["npx $FLAGS tool", "dynamic-word", 1],
    ['uvx "$FIRST" ruff', "dynamic-word", 1],
    ['pnpm exec "$FIRST" tool', "dynamic-word", 2],
    ["npx -p", "missing-operand", 1],
    ["npx --package=typescript", "missing-command", 0],
    ["npm exec --package -- tsc", "missing-operand", 2],
    ["npm x tool --unknown-opt value", "unknown-option", 3],
    ['npm exec --package pkg tool "$ARG" -- flag', "dynamic-word", 5],
    ["npm exec -c 'printf hello'", "embedded-command", 2],
    ["pnpm --unmodelled exec tool", "unknown-option", 1],
    ["pnpm --unmodelled value dlx tool", "unknown-option", 1],
    ['pnpm "$OPTIONS" exec tool', "dynamic-word", 1],
    ["pnpm exec -- *.js", "dynamic-word", 3],
    ["yarn exec 'echo first && echo second'", "embedded-command", 2],
    ["bunx --package *.tgz tool", "dynamic-word", 2],
    ["uv tool run --with", "missing-operand", 3],
    ["uv --unmodelled tool --offline run ruff", "unknown-option", 1],
    ["uvx --unmodelled value ruff", "unknown-option", 1],
  ])(
    "retains uncertainty at the responsible word in %s",
    (source, reason, atIndex) => {
      expect(resolveCommandLaunches(site(source))).toMatchObject([
        { state: "unknown", reason, atIndex },
      ]);
    },
  );

  it("locates a single dynamic binary after the option separator", () => {
    expect(
      resolveCommandLaunches(site('uvx -- "$FIRST" --help')),
    ).toMatchObject([
      {
        state: "located",
        commandIndex: 2,
        initialArgv0: { effective: { static: false, reason: "expansion" } },
      },
    ]);
  });

  it("lets replacement launcher tables select a literal sequence of subcommands", () => {
    const input = site("pkg tool run -- echo hi");
    expect(
      resolveCommandLaunches(input, {
        commandLaunchers: [
          { kind: "options", names: ["pkg"], subcommands: ["tool", "run"] },
        ],
      }),
    ).toMatchObject([{ state: "located", commandIndex: 4 }]);
    expect(
      resolveCommandLaunches(input, {
        commandLaunchers: [
          { kind: "options", names: ["pkg"], subcommands: ["tool", "list"] },
        ],
      }),
    ).toEqual([]);
    expect(
      resolveCommandLaunches(site("uvx ruff"), { commandLaunchers: [] }),
    ).toEqual([]);
  });
});
