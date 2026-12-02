/** Launcher boundaries follow the GNU findutils, POSIX and FreeBSD utility manuals. */
import { describe, expect, it } from "vitest";
import { parseSync } from "sh-ast";
import {
  DEFAULT_COMMAND_LAUNCHERS,
  DEFAULT_TRANSPARENT_WRAPPERS,
  enumerateCommands,
  resolveArgv0,
  resolveCommandLaunches,
} from "../../src/index.js";
import type { CommandSite } from "../../src/index.js";

/** The fixtures place every launcher and its initial argv in one simple command. */
function site(source: string, dialect?: CommandSite["dialect"]): CommandSite {
  const result = enumerateCommands(
    parseSync(source),
    dialect === undefined ? undefined : { dialect },
  ).commands.at(0);
  if (!result) throw new Error("Expected invocation");
  return result;
}

describe("xargs command launches", () => {
  it.each([
    ["xargs gh api", 1],
    ["xargs -n1 -P4 gh api", 3],
    ["xargs -I{} gh api {}", 2],
    ["xargs -0 -- gh api", 3],
    ["xargs -E '' -L 2 -s4096 -ptx gh api", 7],
    ["xargs -a input -d ':' --max-procs=4 --process-slot-var SLOT gh api", 8],
    ["xargs -0tn2 gh api", 2],
    ["xargs -ti -l2 --eof gh api", 4],
    ["xargs -J % -R 7 -S1024 -o gh api %", 7],
    ["xargs --show-limits gh api", 2],
    ["/usr/bin/xargs gh api", 1],
  ])("locates the initial utility in %s", (source, commandIndex) => {
    const input = site(source);
    expect(resolveCommandLaunches(input)).toEqual([
      {
        launcher: input.argv0.static && input.argv0.text,
        launcherIndex: 0,
        state: "located",
        commandIndex,
        initialArgv0: {
          chain: [{ static: true, text: "gh" }],
          chainIndices: [commandIndex],
          effective: { static: true, text: "gh" },
          assignmentsSkipped: 0,
        },
      },
    ]);
  });

  it("ends option recognition at -- or the first utility operand", () => {
    expect(resolveCommandLaunches(site("xargs -- --help"))).toMatchObject([
      {
        state: "located",
        commandIndex: 2,
        initialArgv0: { effective: { static: true, text: "--help" } },
      },
    ]);
    expect(resolveCommandLaunches(site("xargs gh --version"))).toMatchObject([
      { state: "located", commandIndex: 1 },
    ]);
  });

  it.each(["xargs", "xargs -r -n 10", "xargs --"])(
    "observes the default echo for %s",
    (source) => {
      expect(resolveCommandLaunches(site(source))).toEqual([
        {
          launcher: "xargs",
          launcherIndex: 0,
          state: "default",
          command: "echo",
        },
      ]);
    },
  );

  it.each(["xargs --help gh", "xargs -t --version"])(
    "observes no launch for %s",
    (source) => {
      expect(resolveCommandLaunches(site(source))).toEqual([]);
    },
  );

  it.each([
    ['xargs "$opts" gh', "dynamic-word", 1],
    ['xargs -- "$cmd"', "dynamic-word", 2],
    ["xargs -Z gh", "unknown-option", 1],
    ["xargs --null=unexpected gh", "unknown-option", 1],
    ["xargs -n", "missing-operand", 1],
  ])("preserves the uncertainty in %s", (source, reason, atIndex) => {
    expect(resolveCommandLaunches(site(source))).toEqual([
      {
        launcher: "xargs",
        launcherIndex: 0,
        state: "unknown",
        reason,
        atIndex,
      },
    ]);
  });

  it("skips a dynamic required option operand when it produces exactly one field", () => {
    expect(
      resolveCommandLaunches(site('xargs -a "$file" gh', "bash")),
    ).toMatchObject([{ state: "located", commandIndex: 3 }]);
    expect(
      resolveCommandLaunches(site('xargs -a "$@" gh', "bash")),
    ).toMatchObject([{ state: "unknown", reason: "dynamic-word", atIndex: 2 }]);
  });

  it("resolves the launcher's and the launched utility's wrappers on their own argv", () => {
    const input = site("A=1 env xargs sudo -n gh api");
    expect(resolveArgv0(input).effective).toEqual({
      static: true,
      text: "xargs",
    });
    expect(resolveCommandLaunches(input)).toMatchObject([
      {
        launcher: "xargs",
        launcherIndex: 1,
        state: "located",
        commandIndex: 2,
        initialArgv0: {
          chainIndices: [2, 4],
          effective: { static: true, text: "gh" },
          assignmentsSkipped: 0,
        },
      },
    ]);
    expect(resolveCommandLaunches(input, { transparentWrappers: [] })).toEqual(
      [],
    );
  });

  it("honors caller wrapper and interpreter tables for the launched words", () => {
    const input = site("xargs retry bash -c code");
    const transparentWrappers = [
      ...DEFAULT_TRANSPARENT_WRAPPERS,
      { names: ["retry"] },
    ];
    expect(
      resolveCommandLaunches(input, { transparentWrappers }),
    ).toMatchObject([
      {
        initialArgv0: {
          chainIndices: [1, 2, 3],
          effective: { static: false, reason: "embedded-command" },
        },
      },
    ]);
    expect(
      resolveCommandLaunches(input, {
        transparentWrappers,
        embeddedCommandInterpreters: [],
      }),
    ).toMatchObject([
      {
        initialArgv0: {
          chainIndices: [1, 2],
          effective: { static: true, text: "bash" },
        },
      },
    ]);
  });
});

describe("find command launches", () => {
  it.each([
    ["find . -exec gh api {} \\;", 3, 6, "gh"],
    ["find . -execdir rm {} +", 3, 5, "rm"],
    ["find . -ok echo {} ';'", 3, 5, "echo"],
    ["find . -okdir echo {} + ';'", 3, 6, "echo"],
    ["find . -exec printf + {} +", 3, 6, "printf"],
    ["find . -name '*.json' -exec gh api {} \\;", 5, 8, "gh"],
  ])(
    "locates the utility and terminator in %s",
    (source, commandIndex, endIndex, text) => {
      expect(resolveCommandLaunches(site(source))).toMatchObject([
        {
          launcher: "find",
          launcherIndex: 0,
          state: "located",
          commandIndex,
          endIndex,
          initialArgv0: { effective: { static: true, text } },
        },
      ]);
    },
  );

  it("reports each action in source order and bounds wrapper resolution at its terminator", () => {
    expect(
      resolveCommandLaunches(site("find . -exec sudo \\; -exec env gh {} +")),
    ).toMatchObject([
      {
        commandIndex: 3,
        endIndex: 4,
        initialArgv0: {
          chainIndices: [3],
          effective: { static: true, text: "sudo" },
        },
      },
      {
        commandIndex: 6,
        endIndex: 9,
        initialArgv0: {
          chainIndices: [6, 7],
          effective: { static: true, text: "gh" },
        },
      },
    ]);
  });

  it("preserves original launch and wrapper indices when a dialect removes a word", () => {
    // An empty unquoted word in an AST contributes no field in Bash.
    const file = parseSync("find . -exec placeholder env gh {} +");
    const call = file.Stmts?.[0]?.Cmd;
    const placeholder =
      call?.Type === "CallExpr" ? call.Args?.[3]?.Parts?.[0] : undefined;
    if (placeholder?.Type !== "Lit")
      throw new Error("Expected a literal argument");
    placeholder.Value = "";
    const [input] = enumerateCommands(file, { dialect: "bash" }).commands;
    expect(resolveCommandLaunches(input)).toMatchObject([
      {
        launcherIndex: 0,
        commandIndex: 4,
        endIndex: 7,
        initialArgv0: { chainIndices: [4, 5] },
      },
    ]);
  });

  it("treats action-shaped words in primary operands or launched arguments as data", () => {
    expect(
      resolveCommandLaunches(
        site(
          "find . -name -exec -fprintf out -ok -exec printf -exec \\; -print",
        ),
      ),
    ).toMatchObject([{ commandIndex: 8, endIndex: 10 }]);
  });

  it.each([
    ['find . "$expr" -exec gh \\;', "dynamic-word", 2],
    ['find . -exec gh "$arg" \\;', "dynamic-word", 4],
    ["find . -unmodelled -exec gh \\;", "unknown-option", 2],
    ["find . -exec gh +", "missing-terminator", 2],
    ["find . -exec \\;", "missing-command", 2],
  ])("preserves the uncertainty in %s", (source, reason, atIndex) => {
    expect(resolveCommandLaunches(site(source))).toEqual([
      { launcher: "find", launcherIndex: 0, state: "unknown", reason, atIndex },
    ]);
  });

  it("preserves earlier clauses when a later boundary is unknown", () => {
    expect(
      resolveCommandLaunches(site("find . -exec echo \\; -exec gh")),
    ).toMatchObject([
      { state: "located", commandIndex: 3, endIndex: 4 },
      { state: "unknown", reason: "missing-terminator", atIndex: 5 },
    ]);
  });

  it("has no launch for a find expression without a launch action", () => {
    expect(resolveCommandLaunches(site("find . -name -exec -print"))).toEqual(
      [],
    );
  });
});

describe("launcher table configuration", () => {
  it("deeply freezes the defaults and accepts a replacement table", () => {
    expect(Object.isFrozen(DEFAULT_COMMAND_LAUNCHERS)).toBe(true);
    for (const spec of DEFAULT_COMMAND_LAUNCHERS) {
      expect(Object.isFrozen(spec)).toBe(true);
      for (const value of Object.values(spec)) {
        if (typeof value === "object")
          expect(Object.isFrozen(value)).toBe(true);
      }
    }
    expect(
      resolveCommandLaunches(site("xargs gh"), { commandLaunchers: [] }),
    ).toEqual([]);
    expect(
      resolveCommandLaunches(site("batch -j4 gh"), {
        commandLaunchers: [
          { kind: "options", names: ["batch"], argFlags: ["-j"] },
        ],
      }),
    ).toMatchObject([{ launcher: "batch", state: "located", commandIndex: 2 }]);
  });
});
