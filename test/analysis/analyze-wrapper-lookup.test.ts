/**
 * Which command a wrapper finds, and when it runs none. Expected values were
 * checked with stub executables on Bash 5.2, dash, mksh R59, zsh 5.9 and GNU
 * coreutils 9.4. sudo expectations come from its manual.
 *
 * @see https://www.gnu.org/software/coreutils/manual/html_node/timeout-invocation.html
 * @see https://www.gnu.org/software/coreutils/manual/html_node/env-invocation.html
 * @see https://www.gnu.org/software/coreutils/manual/html_node/stdbuf-invocation.html
 * @see https://www.gnu.org/software/bash/manual/bash.html#Bourne-Shell-Builtins
 * @see https://zsh.sourceforge.io/Doc/Release/Shell-Grammar.html#Precommand-Modifiers
 * @see https://www.sudo.ws/docs/man/sudo.man/
 */
import { LangMirBSDKorn, LangPOSIX, LangZsh, parseSync } from "sh-ast";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_TRANSPARENT_WRAPPERS,
  enumerateCommands,
  resolveArgv0,
  resolveCommandLaunches,
  ShAnalyzeInvalidWrapperSpecError,
} from "../../src/index.js";
import type {
  CommandSite,
  EnumerateCommandsOptions,
  ResolveArgv0Options,
  WrapperSpec,
} from "../../src/index.js";

type Dialect = NonNullable<EnumerateCommandsOptions["dialect"]>;

const variants = {
  posix: LangPOSIX,
  mksh: LangMirBSDKorn,
  zsh: LangZsh,
} as const;

/** The last command in `source`, so that setup commands can precede it. */
function lastSite(source: string, dialect?: Dialect): CommandSite {
  const file = parseSync(
    source,
    dialect === undefined || dialect === "bash"
      ? undefined
      : { Variant: variants[dialect] },
  );
  const last = enumerateCommands(
    file,
    dialect === undefined ? undefined : { dialect },
  ).commands.at(-1);
  if (last === undefined) throw new Error(`No command in: ${source}`);
  return last;
}

/** Chain words with their argv positions; unresolved words appear as `<reason>`. */
function chain(
  source: string,
  dialect?: Dialect,
  options?: ResolveArgv0Options,
): readonly string[] {
  const { chain: words, chainIndices } = resolveArgv0(
    lastSite(source, dialect),
    options,
  );
  return words.map(
    (word, index) =>
      `${String(chainIndices[index])}:${word.static ? word.text : `<${word.reason}>`}`,
  );
}

describe("timeout DURATION", () => {
  it.each([
    // DURATION ends option parsing.
    ["timeout 5 -- tool", ["0:timeout", "2:--"]],
    ["timeout 5 -k tool", ["0:timeout", "2:-k"]],
    ["timeout -- 5 tool", ["0:timeout", "3:tool"]],
    ["timeout -k 3 5 tool", ["0:timeout", "4:tool"]],
    // An invalid duration exits before running the command.
    ["timeout nope tool", ["0:timeout", "1:<rejected-invocation>"]],
    ["timeout -- -5 tool", ["0:timeout", "2:<rejected-invocation>"]],
    ["timeout nope", ["0:timeout"]],
    ['timeout "$t" tool', ["0:timeout", "1:<expansion>"]],
  ])("%s", (source, expected) => {
    expect(chain(source)).toEqual(expected);
  });

  it.each([
    "5",
    "+5",
    "0",
    ".5m",
    "5.",
    "1.5h",
    "1e1",
    "2d",
    "0x10",
    "0x1p3",
    "inf",
    "infinityd",
    "-- -.0",
    "-- -0x0",
    "-- -0e5",
    "' 5'",
  ])("accepts the duration %s", (duration) => {
    expect(chain(`timeout ${duration} tool`).at(-1)).toMatch(/:tool$/u);
  });

  it("checks a long malformed duration in linear time", () => {
    // Quadratic matching takes minutes at this length.
    const digits = "1".repeat(200_000);
    expect(chain(`timeout ${digits}x tool`).at(-1)).toBe(
      "1:<rejected-invocation>",
    );
    expect(chain(`timeout 0x${digits}x tool`).at(-1)).toBe(
      "1:<rejected-invocation>",
    );
  });

  it.each(["''", "nan", "5M", "5ms", "'5 '", "1,5", "1e", "0x", "."])(
    "rejects the duration %s",
    (duration) => {
      expect(chain(`timeout ${duration} tool`).at(-1)).toBe(
        "1:<rejected-invocation>",
      );
    },
  );
});

describe("env --null", () => {
  it.each([
    ["env -0 tool", ["0:env", "1:<rejected-invocation>"]],
    ["env --null A=1 tool", ["0:env", "1:<rejected-invocation>"]],
    ["env -i -v0 tool", ["0:env", "2:<rejected-invocation>"]],
    ["env -0u HOME tool", ["0:env", "1:<rejected-invocation>"]],
    // Without a command, env prints the environment.
    ["env -0", ["0:env"]],
    ["env -0 A=1", ["0:env"]],
    // The zero belongs to -u here.
    ["env -u0 tool", ["0:env", "2:tool"]],
    // The expansion might supply no command.
    ["env -0 $maybe", ["0:env", "2:<expansion>"]],
  ])("%s", (source, expected) => {
    expect(chain(source)).toEqual(expected);
  });
});

describe("option operands of uncertain extent", () => {
  it.each([
    ['set --; exec -a "$@" tool', "2:<expansion>"],
    ['exec -ca "$@" tool', "2:<expansion>"],
    ["sudo -u $user tool", "2:<expansion>"],
    ["env -C * tool", "2:<glob>"],
    ['exec -a "${names[@]}" tool', "2:<expansion>"],
    [`a=(); declare -n r='a[@]'; exec -a "$r" tool`, "2:<expansion>"],
    // A quoted scalar is one argument even when empty.
    ['exec -a "$name" tool', "3:tool"],
    ['sudo -u "$(id -un)" tool', undefined],
    ['env -C "$dir/sub" tool', "3:tool"],
  ])("%s", (source, expected) => {
    for (const dialect of [undefined, "bash"] as const) {
      if (expected === undefined) {
        const file = parseSync(source);
        const [outer] = enumerateCommands(
          file,
          dialect && { dialect },
        ).commands;
        expect(resolveArgv0(outer).effective).toEqual({
          static: true,
          text: "tool",
        });
      } else {
        expect(chain(source, dialect).at(-1)).toBe(expected);
      }
    }
  });

  it.each([
    ['sudo -u "$user" tool', "3:tool"],
    ['sudo -u "${user}" tool', "3:tool"],
    ["sudo -u $user tool", "2:<expansion>"],
    ['sudo -u "$@" tool', "2:<expansion>"],
    ['sudo -u "${names[@]}" tool', "2:<expansion>"],
    ['sudo -u "$1" tool', "3:tool"],
    ['env -C "$d"/sub tool', "3:tool"],
    ['env -C pre"$d" tool', "3:tool"],
    ['env -C "${d:-x}" tool', "3:tool"],
  ])("Zsh: %s", (source, expected) => {
    expect(chain(source, "zsh").at(-1)).toBe(expected);
  });
});

describe("builtin wrappers after another wrapper", () => {
  it.each<[string, Dialect | undefined, readonly string[]]>([
    ["env command tool", undefined, ["0:env", "1:command"]],
    ["sudo exec tool", undefined, ["0:sudo", "1:exec"]],
    ["exec command tool", undefined, ["0:exec", "1:command"]],
    ["exec exec tool", "bash", ["0:exec", "1:exec"]],
    ["exec command tool", "posix", ["0:exec", "1:command"]],
    // mksh and zsh exec still find builtins.
    ["exec command tool", "mksh", ["0:exec", "1:command", "2:tool"]],
    ["exec command tool", "zsh", ["0:exec", "1:command", "2:tool"]],
    // `command` runs builtins, except in zsh.
    ["command exec tool", undefined, ["0:command", "1:exec", "2:tool"]],
    ["command exec tool", "zsh", ["0:command", "1:exec"]],
    // The lookup stays external for the rest of the chain.
    [
      "command nohup env command tool",
      undefined,
      ["0:command", "1:nohup", "2:env", "3:command"],
    ],
  ])("%s (%s)", (source, dialect, expected) => {
    expect(chain(source, dialect)).toEqual(expected);
  });

  it.each(["bash", "zsh", undefined] as const)(
    "builtin runs only builtins (%s)",
    (dialect) => {
      expect(chain("builtin cd /tmp", dialect)).toEqual(["0:builtin", "1:cd"]);
      expect(chain("builtin env tool", dialect)).toEqual([
        "0:builtin",
        "1:env",
      ]);
      // `command` restores external lookup.
      expect(chain("builtin command env tool", dialect)).toEqual([
        "0:builtin",
        "1:command",
        "2:env",
        "3:tool",
      ]);
      expect(chain("env builtin cd", dialect)).toEqual(["0:env", "1:builtin"]);
    },
  );

  it("uses the first entry for a name, in every dialect", () => {
    const names = DEFAULT_TRANSPARENT_WRAPPERS.flatMap((spec) => spec.names);
    // Consumers merge tables by name, so each name has one default entry.
    expect(new Set(names).size).toBe(names.length);
    const custom: WrapperSpec = {
      names: ["exec"],
      shellBuiltin: true,
      noArgFlags: ["-z"],
    };
    for (const dialect of [undefined, "bash", "mksh", "zsh"] as const) {
      expect(
        chain("exec -z tool", dialect, {
          transparentWrappers: [custom, ...DEFAULT_TRANSPARENT_WRAPPERS],
        }),
      ).toEqual(["0:exec", "2:tool"]);
    }
  });

  it("matches a stateful caller pattern from the start each time", () => {
    expect(
      chain("w 1 2 tool", undefined, {
        transparentWrappers: [
          {
            names: ["w"],
            positionalOperandsBeforeCommand: 2,
            positionalOperandPattern: /^\d$/gu,
          },
        ],
      }),
    ).toEqual(["0:w", "3:tool"]);
  });

  it("follows builtins after a custom wrapper unless it looks up an executable", () => {
    const retry: WrapperSpec = { names: ["retry"] };
    const table = (spec: WrapperSpec): ResolveArgv0Options => ({
      transparentWrappers: [...DEFAULT_TRANSPARENT_WRAPPERS, spec],
    });
    expect(chain("retry command tool", undefined, table(retry))).toEqual([
      "0:retry",
      "1:command",
      "2:tool",
    ]);
    expect(
      chain(
        "retry command tool",
        undefined,
        table({ ...retry, commandLookup: "executable" }),
      ),
    ).toEqual(["0:retry", "1:command"]);
  });
});

describe("Zsh precommand modifiers", () => {
  it.each([
    ["noglob git status", ["0:noglob", "1:git"]],
    ["nocorrect git status", ["0:nocorrect", "1:git"]],
    ["- git status", ["0:-", "1:git"]],
    ["builtin cd /tmp", ["0:builtin", "1:cd"]],
    ["noglob - exec -a x git", ["0:noglob", "1:-", "2:exec", "5:git"]],
    ["noglob sudo -n git status", ["0:noglob", "1:sudo", "3:git"]],
    // These modifiers take no options.
    ["noglob -- git", ["0:noglob", "1:--"]],
    ["- -- git", ["0:-", "1:--"]],
    ["noglob -x git", ["0:noglob", "1:-x"]],
    // Modifiers are builtins, invisible to external lookup.
    ["env noglob git", ["0:env", "1:noglob"]],
    ["command noglob git", ["0:command", "1:noglob"]],
    ["/opt/bin/noglob git", ["0:/opt/bin/noglob"]],
    // `builtin env` fails: env is not a builtin.
    ["builtin env git", ["0:builtin", "1:env"]],
    ["builtin command git", ["0:builtin", "1:command", "2:git"]],
    // nocorrect is a reserved word: bare, and at the start only.
    ["nocorrect noglob git", ["0:nocorrect", "1:noglob", "2:git"]],
    ["nocorrect nocorrect git", ["0:nocorrect", "1:nocorrect", "2:git"]],
    ["nocorrect A=1 git", ["0:nocorrect", "2:git"]],
    ["nocorrect A+=1 B=$x git", ["0:nocorrect", "3:git"]],
    ['nocorrect "A=1" git', ["0:nocorrect", "1:A=1"]],
    ["A=1 nocorrect git", ["0:nocorrect", "1:git"]],
    ["noglob nocorrect git", ["0:noglob", "1:nocorrect"]],
    ['"nocorrect" git', ["0:nocorrect"]],
    ['"noglob" git', ["0:noglob", "1:git"]],
  ])("%s", (source, expected) => {
    expect(chain(source, "zsh")).toEqual(expected);
  });

  it.each(["noglob", "nocorrect", "-"])(
    "%s is an ordinary command name outside Zsh",
    (name) => {
      expect(chain(`${name} git status`)).toEqual([`0:${name}`]);
      expect(chain(`${name} git status`, "bash")).toEqual([`0:${name}`]);
    },
  );
});

describe("sudo long options and stdbuf", () => {
  it.each([
    ["sudo --non-interactive git status", ["0:sudo", "2:git"]],
    ["sudo --user=root git status", ["0:sudo", "2:git"]],
    ["sudo --user root git status", ["0:sudo", "3:git"]],
    ["sudo --group=wheel --prompt '' git", ["0:sudo", "4:git"]],
    // The list is optional and must be attached.
    ["sudo --preserve-env git status", ["0:sudo", "2:git"]],
    ["sudo --preserve-env=HOME,PATH git status", ["0:sudo", "2:git"]],
    ["sudo --chdir=/tmp git status", ["0:sudo", "1:<unknown-flag>"]],
    ["sudo --login git status", ["0:sudo", "1:<unknown-flag>"]],
    ["sudo --user $user git", ["0:sudo", "2:<expansion>"]],
    ["stdbuf -oL git status", ["0:stdbuf", "2:git"]],
    ["stdbuf -o L -e0 git status", ["0:stdbuf", "4:git"]],
    ["stdbuf --output=L -- git status", ["0:stdbuf", "3:git"]],
    // stdbuf exits when no option names a buffering mode.
    ["stdbuf git status", ["0:stdbuf", "1:<rejected-invocation>"]],
    ["stdbuf -- git status", ["0:stdbuf", "2:<rejected-invocation>"]],
    ["stdbuf -x git", ["0:stdbuf", "1:<unknown-flag>"]],
    ["env -S 'git status'", ["0:env", "1:<embedded-command>"]],
  ])("%s", (source, expected) => {
    expect(chain(source)).toEqual(expected);
  });
});

describe("commands launched by xargs", () => {
  /** The first launch reduced to its position or unknown reason. */
  function launch(source: string): unknown {
    const [first] = resolveCommandLaunches(lastSite(source));
    return first.state === "located"
      ? [first.commandIndex, first.initialArgv0.effective]
      : first.state === "default"
        ? first.command
        : first.reason;
  }

  it.each([
    ["xargs git status", [1, { static: true, text: "git" }]],
    ["xargs -n 1 -I {} git log {}", [5, { static: true, text: "git" }]],
    ["xargs -0 -- git status", [3, { static: true, text: "git" }]],
    ["xargs", "echo"],
    ['xargs "$opt" git status', "dynamic-word"],
    // xargs and the wrappers it runs look up executables.
    ["xargs env command git", [1, { static: true, text: "command" }]],
    // The replacement can be an assignment, so env need not see a command.
    [
      "xargs -I {} env -0 {}",
      [3, { static: false, reason: "replacement-string" }],
    ],
    ["xargs command git", [1, { static: true, text: "command" }]],
  ])("%s", (source, expected) => {
    expect(launch(source)).toEqual(expected);
  });
});

describe("wrapper table validation", () => {
  it.each([
    ["commandLookup", "path"],
    ["commandLookupByDialect", { zsh: "path" }],
    ["commandLookupByDialect", { fish: "shell" }],
    ["requiresOption", 1],
    ["dialects", []],
    ["dialects", ["fish"]],
    ["reservedWord", "yes"],
    ["noOptions", 1],
    ["optionalArgFlags", "-x"],
    ["noCommandFlags", [0]],
    ["positionalOperandPattern", "\\d+"],
    ["positionalOperandsEndOptions", "yes"],
  ])("rejects %s: %j", (field, value) => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Malformed JavaScript input must reach runtime validation.
    const spec = { names: ["x"], [field]: value } as unknown as WrapperSpec;
    expect(() =>
      resolveArgv0(lastSite("x tool"), { transparentWrappers: [spec] }),
    ).toThrow(ShAnalyzeInvalidWrapperSpecError);
  });
});
