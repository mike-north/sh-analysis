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

  // GNU --max-lines takes an optional attached value. POSIX -L requires a value.
  it.each([
    ["xargs --max-lines /usr/bin/printf 'GNU\\n'", 2],
    ["xargs --max-lines=2 /usr/bin/printf 'GNU\\n'", 2],
    ["xargs -L 2 /usr/bin/printf 'GNU\\n'", 3],
    ["xargs -L2 /usr/bin/printf 'GNU\\n'", 2],
  ])(
    "locates the utility after the line limit in %s",
    (source, commandIndex) => {
      expect(resolveCommandLaunches(site(source))).toMatchObject([
        {
          state: "located",
          commandIndex,
          initialArgv0: {
            effective: { static: true, text: "/usr/bin/printf" },
          },
        },
      ]);
    },
  );

  it("uses the default utility with bare --max-lines", () => {
    expect(resolveCommandLaunches(site("xargs --max-lines"))).toMatchObject([
      { state: "default", command: "echo" },
    ]);
  });

  it("recognizes --help following bare --max-lines", () => {
    expect(resolveCommandLaunches(site("xargs --max-lines --help"))).toEqual(
      [],
    );
  });

  it("requires an operand for -L", () => {
    expect(resolveCommandLaunches(site("xargs -L"))).toMatchObject([
      { state: "unknown", reason: "missing-operand", atIndex: 1 },
    ]);
  });

  it.each([
    ["xargs -I{} {} x", 2],
    ["xargs -I '{}' {} x", 3],
    ["xargs -i {} x", 2],
    ["xargs -ti@@ /usr/bin/@@ x", 2],
    ["xargs --replace {} x", 2],
    ["xargs --replace=@ /usr/bin/@ x", 2],
  ])("reports an input-dependent command in %s", (source, atIndex) => {
    // BusyBox replaces the utility word too, so its literal spelling is only a template.
    expect(resolveCommandLaunches(site(source))).toEqual([
      {
        launcher: "xargs",
        launcherIndex: 0,
        state: "unknown",
        reason: "replacement-string",
        atIndex,
      },
    ]);
  });

  it.each([
    ["xargs -I{} env {} /usr/bin/true", 3],
    ["xargs -I{} env -u {} /usr/bin/true", 4],
    ["xargs -I{} env -u{} /usr/bin/true", 3],
    ["xargs -I{} env NAME={} /usr/bin/true", 3],
  ])(
    "stops at the input-dependent wrapper operand in %s",
    (source, operandIndex) => {
      // GNU xargs substitutes input into initial arguments before env receives them.
      expect(resolveCommandLaunches(site(source))).toMatchObject([
        {
          state: "located",
          commandIndex: 2,
          initialArgv0: {
            chain: [
              { static: true, text: "env" },
              { static: false, reason: "replacement-string" },
            ],
            chainIndices: [2, operandIndex],
            effective: { static: false, reason: "replacement-string" },
          },
        },
      ]);
    },
  );

  it("locates a utility whose ordinary arguments contain the replacement string", () => {
    expect(resolveCommandLaunches(site("xargs -I{} gx pull {}"))).toMatchObject(
      [
        {
          state: "located",
          commandIndex: 2,
          initialArgv0: {
            chainIndices: [2],
            effective: { static: true, text: "gx" },
          },
        },
      ],
    );
  });

  it("uses the last replacement string when xargs receives multiple selectors", () => {
    expect(
      resolveCommandLaunches(site("xargs -I{} --replace=@ env @ {}")),
    ).toMatchObject([
      {
        state: "located",
        commandIndex: 3,
        initialArgv0: {
          chainIndices: [3, 4],
          effective: { static: false, reason: "replacement-string" },
        },
      },
    ]);
  });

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

  it("locates the utility after a fixed long option with a dynamic attached operand", () => {
    // GNU xargs consumes the entire --delimiter=VALUE field as one option.
    expect(
      resolveCommandLaunches(
        site(`xargs --delimiter="$sep" printf '%s\\n'`, "bash"),
      ),
    ).toMatchObject([
      {
        state: "located",
        commandIndex: 2,
        initialArgv0: { effective: { static: true, text: "printf" } },
      },
    ]);
    expect(
      resolveCommandLaunches(site('xargs --delimiter="$@" printf', "bash")),
    ).toMatchObject([{ state: "unknown", reason: "dynamic-word", atIndex: 1 }]);
  });

  it("locates a dynamic one-field utility after the option terminator", () => {
    // GNU xargs treats the word after -- as the utility regardless of its text.
    expect(
      resolveCommandLaunches(site('xargs -- "$cmd"', "bash")),
    ).toMatchObject([
      {
        state: "located",
        commandIndex: 2,
        initialArgv0: {
          chainIndices: [2],
          effective: { static: false, reason: "expansion" },
        },
      },
    ]);
    expect(resolveCommandLaunches(site('xargs -- "$@"', "bash"))).toMatchObject(
      [{ state: "unknown", reason: "dynamic-word", atIndex: 2 }],
    );
  });

  it.each([
    ["command xargs /usr/bin/printf", 1, 2, [2], "/usr/bin/printf"],
    ["xargs command /usr/bin/printf", 0, 1, [1], "command"],
    ["xargs env command /usr/bin/printf", 0, 1, [1, 2], "command"],
    ["find . -maxdepth 0 -exec exec /usr/bin/printf {} \\;", 0, 5, [5], "exec"],
  ])(
    "distinguishes the shell invocation from executable lookup in %s",
    (source, launcherIndex, commandIndex, chainIndices, text) => {
      // GNU launchers use executable lookup. GNU env does the same after xargs launches it.
      expect(resolveCommandLaunches(site(source))).toMatchObject([
        {
          state: "located",
          launcherIndex,
          commandIndex,
          initialArgv0: { chainIndices, effective: { static: true, text } },
        },
      ]);
    },
  );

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

  it("locates both clauses when a dynamic argument cannot be a terminator", () => {
    // GNU find sees tag:; as one data argument even when label is a semicolon.
    const source = `find . -maxdepth 0 -exec printf '%s\\n' "tag:$label" \\; -exec echo second \\;`;
    expect(resolveCommandLaunches(site(source, "bash"))).toMatchObject([
      { state: "located", commandIndex: 5, endIndex: 8 },
      { state: "located", commandIndex: 10, endIndex: 12 },
    ]);
    expect(
      resolveCommandLaunches(
        site('find . -exec printf "$label:tag" \\;', "bash"),
      ),
    ).toMatchObject([{ state: "located", commandIndex: 3, endIndex: 5 }]);
    expect(
      resolveCommandLaunches(site('find . -exec printf "$arg" \\;', "bash")),
    ).toMatchObject([{ state: "unknown", reason: "dynamic-word", atIndex: 4 }]);
  });

  it("accepts the sole batch placeholder in command position", () => {
    // GNU find runs /usr/bin/true after substituting the starting path for argv0.
    expect(
      resolveCommandLaunches(
        site("find /usr/bin/true -maxdepth 0 -exec '{}' +"),
      ),
    ).toMatchObject([
      {
        state: "located",
        commandIndex: 5,
        endIndex: 6,
        initialArgv0: { effective: { static: true, text: "{}" } },
      },
    ]);
  });

  it.each(["{}", "tag:{}"])(
    "reports a duplicate batch placeholder in %s",
    (placeholder) => {
      // GNU find rejects a batch with an earlier placeholder, even when embedded in a word.
      expect(
        resolveCommandLaunches(
          site(
            `find . -maxdepth 0 -exec printf '%s\\n' '${placeholder}' '{}' +`,
          ),
        ),
      ).toEqual([
        {
          launcher: "find",
          launcherIndex: 0,
          state: "unknown",
          reason: "multiple-placeholders",
          atIndex: 8,
        },
      ]);
    },
  );

  it("preserves uncertainty when a dynamic word can change the batch grammar", () => {
    // An expansion can supply the standalone {} before +, or an extra placeholder.
    expect(
      resolveCommandLaunches(
        site('find . -exec printf "{$suffix" + \\;', "bash"),
      ),
    ).toMatchObject([{ state: "unknown", reason: "dynamic-word", atIndex: 4 }]);
    expect(
      resolveCommandLaunches(
        site('find . -exec printf "tag:$label" {} +', "bash"),
      ),
    ).toMatchObject([{ state: "unknown", reason: "dynamic-word", atIndex: 4 }]);
  });

  it.each(["help", "exec,help"])(
    "observes no launch when -D %s requests debug help",
    (debug) => {
      // GNU find exits after showing the debug flags without evaluating the expression.
      expect(
        resolveCommandLaunches(
          site(`find -D ${debug} . -maxdepth 0 -exec printf 'ran\\n' \\;`),
        ),
      ).toEqual([]);
    },
  );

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
