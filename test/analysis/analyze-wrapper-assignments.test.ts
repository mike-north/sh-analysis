/**
 * Wrapper assignment operands follow utility argument grammars, not shell
 * identifier syntax. Expected commands are hand-derived from GNU/BSD env and
 * sudo parse_args.c; no command in these fixtures is executed.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_TRANSPARENT_WRAPPERS,
  enumerateCommands,
  resolveArgv0,
} from "../../src/index.js";
import type {
  Argv0Resolution,
  ResolveArgv0Options,
  WrapperSpec,
} from "../../src/index.js";
import { LangMirBSDKorn, LangZsh, parseSync } from "sh-ast";
import { ShAnalyzeInvalidWrapperSpecError } from "../../src/index.js";

/** Resolve the sole outer command in a fixture without executing its source. */
function resolve(
  source: string,
  options?: ResolveArgv0Options,
): Argv0Resolution {
  const sites = enumerateCommands(parseSync(source)).commands.filter(
    (site) => site.context.length === 0,
  );
  expect(sites).toHaveLength(1);
  const site = sites.at(0);
  if (site === undefined) {
    throw new Error("fixture must contain one command");
  }
  return resolveArgv0(site, options);
}

/** Retrieve the documented env grammar for tests that copy or extend it. */
function defaultEnvSpec(): WrapperSpec {
  const spec = DEFAULT_TRANSPARENT_WRAPPERS.find(({ names }) =>
    names.includes("env"),
  );
  if (spec === undefined) throw new Error("expected a default env spec");
  return spec;
}

describe("utility assignment operands", () => {
  // env.c scans strchr(word, '='); sudo is_envar also rejects / and = prefixes.
  it.each([
    "env A-B=1 rm x",
    "env 1X=2 rm x",
    "env 名=🎉 rm x",
    "env A=1 B-C=2 rm x",
    "env é=中 rm x",
    "env /tmp/name=value rm x",
    "sudo A-B=1 rm x",
    "sudo 1X=2 rm x",
    "sudo 名=🎉 rm x",
    "env A=1 rm x",
    "env rm x",
  ])("%s identifies rm", (source) => {
    expect(resolve(source).effective).toEqual({ static: true, text: "rm" });
  });

  it("shell assignment counts exclude utility assignment operands", () => {
    expect(resolve("A=1 env B-C=2 rm x")).toEqual({
      chainIndices: [0, 2],
      chain: [
        { static: true, text: "env" },
        { static: true, text: "rm" },
      ],
      effective: { static: true, text: "rm" },
      assignmentsSkipped: 1,
    });
  });

  it.each(["env =x rm", "env -- =x rm", "env A=1 =x rm"])(
    "%s fails closed on a platform-dependent empty name",
    (source) => {
      // GNU env with glibc accepts empty names; FreeBSD setenv rejects them.
      expect(resolve(source).effective).toEqual({
        static: false,
        reason: "ambiguous-assignment",
      });
    },
  );

  it.each([
    ["sudo =x rm", "=x"],
    ["sudo /tmp/name=value rm", "/tmp/name=value"],
    ["sudo -- A-B=1 rm", "A-B=1"],
    ["sudo -- A=1 rm", "A=1"],
    ["sudo -- -u alice rm", "-u"],
    ["env -- A-B=1 rm", "rm"],
    ["env -- -u=alice rm", "rm"],
    ["env A-B=1 -u alice rm", "-u"],
    ["env A-B=1 -- rm", "--"],
    ["env A=1 --split-string=rm echo", "echo"],
    ["env A=1 -S rm", "-S"],
    ["sudo A-B=1 -u alice rm", "rm"],
    ["sudo -u alice A-B=1 rm", "rm"],
  ])("%s respects utility scanning boundaries", (source, command) => {
    expect(resolve(source).effective).toEqual({ static: true, text: command });
  });

  // GNU env consumes a lone dash once, right after getopt and before assignments.
  it.each([
    ["env - PATH=/usr/bin node server.js", "node", 3],
    ["env - -u HOME printenv", "-u", 2],
    ["env -- - PATH=/usr/bin printenv", "printenv", 4],
    ["env -i - PATH=/usr/bin printenv", "printenv", 4],
    ["env A=1 - printenv", "-", 2],
    ["env - - printenv", "-", 2],
  ])("%s identifies %s as the utility", (source, command, index) => {
    const result = resolve(source);
    expect(result.chainIndices).toEqual([0, index]);
    expect(result.effective).toEqual({ static: true, text: command });
  });

  it.each([
    ["a spread copy", { ...defaultEnvSpec() }],
    [
      "a fresh spec",
      { names: ["env"], assignmentOperands: "env", loneDashEndsOptions: true },
    ],
  ] satisfies readonly (readonly [string, WrapperSpec])[])(
    "preserves the GNU env dash operand with %s",
    (_label, spec) => {
      const result = resolve("env -- - PATH=/usr/bin printenv", {
        transparentWrappers: [spec],
      });
      expect(result.effective).toEqual({ static: true, text: "printenv" });
      expect(result.chainIndices).toEqual([0, 4]);
    },
  );

  it("preserves the GNU env dash operand when extending argFlags", () => {
    const env = defaultEnvSpec();
    const result = resolve("env --argv0=alias - /usr/bin/printf '%s\\n' OK", {
      transparentWrappers: [
        { ...env, argFlags: [...(env.argFlags ?? []), "--argv0"] },
      ],
    });
    expect(result.effective).toEqual({ static: true, text: "/usr/bin/printf" });
    expect(result.chainIndices).toEqual([0, 3]);
  });

  it("honors an explicit lone-dash flag with the env assignment grammar", () => {
    // A Bash relay that shifts the two flags invokes printf with the remaining arguments.
    const result = resolve('relay - -i /usr/bin/printf "%s\\n" OK', {
      transparentWrappers: [
        {
          names: ["relay"],
          assignmentOperands: "env",
          noArgFlags: ["-", "-i"],
        },
      ],
    });
    expect(result.effective).toEqual({ static: true, text: "/usr/bin/printf" });
    expect(result.chainIndices).toEqual([0, 3]);
  });

  it.each([
    ["relay - printenv", 1],
    ["relay -- - printenv", 2],
  ])(
    "%s treats a lone dash as the utility without a dash rule",
    (source, index) => {
      const result = resolve(source, {
        transparentWrappers: [{ names: ["relay"], assignmentOperands: "env" }],
      });
      expect(result.effective).toEqual({ static: true, text: "-" });
      expect(result.chainIndices).toEqual([0, index]);
    },
  );

  it("honors an explicit lone-dash flag on a spec derived from GNU env", () => {
    const relay = {
      ...defaultEnvSpec(),
      names: ["relay"],
      noArgFlags: ["-", "-i"],
    };
    const result = resolve('relay - -i /usr/bin/printf "%s\\n" OK', {
      transparentWrappers: [relay],
    });
    expect(result.effective).toEqual({ static: true, text: "/usr/bin/printf" });
    expect(result.chainIndices).toEqual([0, 3]);

    const afterOptions = resolve("relay -- - printenv", {
      transparentWrappers: [{ ...relay, loneDashEndsOptions: false }],
    });
    expect(afterOptions.effective).toEqual({ static: true, text: "-" });
    expect(afterOptions.chainIndices).toEqual([0, 2]);
  });

  it("env split-string remains unresolved while option parsing is active", () => {
    expect(resolve("env -S 'a b'").effective).toEqual({
      static: false,
      reason: "embedded-command",
    });
  });

  // Bash keeps a quoted scalar expansion in the same field as its prefix,
  // including when the value contains spaces. env and sudo consume that field.
  it.each([
    ['env FOO="$val" git push', 2],
    ['env FOO="$(date)" git push', 2],
    ['sudo FOO="$x" git push', 2],
    ['env -i A=1 FOO="$x" git push', 4],
    ['env A="pre${val}$(date)" git', 2],
    [String.raw`env A="$x"\# git`, 2],
  ])("%s finds git after the assignments", (source, index) => {
    const result = resolve(source);
    expect(result.chainIndices).toEqual([0, index]);
    expect(result.effective).toEqual({ static: true, text: "git" });
  });

  it("uses Bash word facts for a quoted scalar without runtime attributes", () => {
    const file = parseSync('r="x printf"; env A="$r" true');
    const [site] = enumerateCommands(file, { dialect: "bash" }).commands;
    expect(site.argvFacts?.[1]?.fields).toEqual({ min: 1, max: 1 });
    const result = resolveArgv0(site);
    expect(result.chainIndices).toEqual([0, 2]);
    expect(result.effective).toEqual({ static: true, text: "true" });
  });

  it.each([
    String.raw`env A=~/"\$" true`,
    String.raw`env A="$(printf x)\$" true`,
    String.raw`env A="$x\$" true`,
    String.raw`env A=~/"a\"b" true`,
    String.raw`env A=~/"a\\b" true`,
  ])(
    "%s preserves a quoted literal escape in the assignment field",
    (source) => {
      for (const options of [undefined, { dialect: "bash" }] as const) {
        const result = resolve(source, options);
        expect(result.chainIndices).toEqual([0, 2]);
        expect(result.effective).toEqual({ static: true, text: "true" });
      }
    },
  );

  // The wrapper proof is limited to a subset of quoted shell syntax.
  it.each([
    'env A="${x:-\\{}" true',
    'env A="${x:-\\}}" true',
    'env A="${!a[*]}" true',
    'env A="${u:-"$""{,@}"}" true',
    'env A="prefix' + "\\\n" + '$x" true',
  ])("%s stops outside the supported quoted syntax", (source) => {
    const result = resolve(source);
    expect(result.chainIndices).toEqual([0, 1]);
    expect(result.effective).toEqual({ static: false, reason: "expansion" });
  });

  it("keeps a quoted parameter default conservatively unresolved", () => {
    const result = resolve('env A="${x:-default}" true');
    expect(result.chainIndices).toEqual([0, 1]);
    expect(result.effective).toEqual({ static: false, reason: "expansion" });
  });

  // Bash keeps the default, an existing value with spaces, and arithmetic in one field.
  it.each([
    'env A="${x:-default}" true',
    'x="two words"; env A="${x:-default}" true',
    'env A="$((1+2))" true',
  ])("%s resolves a single field with the Bash dialect", (source) => {
    const [site] = enumerateCommands(parseSync(source), {
      dialect: "bash",
    }).commands;
    expect(site.argvFacts?.[1]?.fields).toEqual({ min: 1, max: 1 });
    const result = resolveArgv0(site);
    expect(result.chainIndices).toEqual([0, 2]);
    expect(result.effective).toEqual({ static: true, text: "true" });
  });

  it("resolves past a quoted multiline substitution without a dialect", () => {
    // Blank lines after `$(` are not continuations, so every shell, Zsh
    // included, runs printf inside the quotes and passes one field A=x.
    const result = resolve('env A="$(\n\nprintf x)" true');
    expect(result.chainIndices).toEqual([0, 2]);
    expect(result.effective).toEqual({ static: true, text: "true" });
  });

  // Bash passes A=v, /usr/bin/printf and true when the nameref targets a[@].
  it.each([
    "declare -n ref='a[@]'; env A=\"$ref\" true",
    'typeset -gn r="a[@]"; env A="$r" true',
    'f() { local -nr r="a[@]"; env A="$r" true; }; f',
    'builtin declare "-n" r="a[@]"; env A="$r" true',
  ])("%s leaves the wrapped command unresolved", (source) => {
    const file = parseSync(`a=(v /usr/bin/printf); ${source}`);
    for (const options of [undefined, { dialect: "bash" }] as const) {
      const site = enumerateCommands(file, options).commands.find(
        ({ argv0 }) => argv0.static && argv0.text === "env",
      );
      if (!site) throw new Error("fixture must contain env");
      const result = resolveArgv0(site);
      expect(result.chainIndices).toEqual([0, 1]);
      expect(result.effective).toEqual({ static: false, reason: "expansion" });
      expect(resolveArgv0({ ...site })).toEqual(result);
    }
  });

  it("keeps a different quoted variable scalar beside an array nameref", () => {
    const result = resolve(
      'a=(v /usr/bin/printf); declare -n other="a[@]"; r="two words"; env A="$r" true',
    );
    expect(result.chainIndices).toEqual([0, 2]);
    expect(result.effective).toEqual({ static: true, text: "true" });
  });

  it("keeps a quoted Bash default that forwards $@ unresolved", () => {
    const [site] = enumerateCommands(parseSync('env A="${x:-$@}" true'), {
      dialect: "bash",
    }).commands;
    const result = resolveArgv0(site);
    expect(result.chainIndices).toEqual([0, 1]);
    expect(result.effective).toEqual({ static: false, reason: "expansion" });
  });

  it("uses the same scalar-parameter assumption for mksh", () => {
    const file = parseSync('typeset -n r=x; env A="$r" true', {
      Variant: LangMirBSDKorn,
    });
    const [site] = enumerateCommands(file, { dialect: "mksh" }).commands;
    const result = resolveArgv0(site);
    expect(result.chainIndices).toEqual([0, 2]);
    expect(result.effective).toEqual({ static: true, text: "true" });
  });

  it("still accepts quoted command substitution in a tree with a nameref", () => {
    const file = parseSync('declare -n r="a[@]"; env A="$(date)" true');
    const [site] = enumerateCommands(file).commands;
    const result = resolveArgv0(site);
    expect(result.chainIndices).toEqual([0, 2]);
    expect(result.effective).toEqual({ static: true, text: "true" });
  });

  it.each(["declare +n r", "declare -- r=-n", "declare -x r=-n"])(
    "%s has no nameref-enabling option",
    (declaration) => {
      const [site] = enumerateCommands(
        parseSync(`${declaration}; env A="$r" true`),
      ).commands;
      const result = resolveArgv0(site);
      expect(result.chainIndices).toEqual([0, 2]);
      expect(result.effective).toEqual({ static: true, text: "true" });
    },
  );

  // Bash word splitting and the quoted "$@" and "${array[@]}" expansions
  // can each produce additional arguments before git.
  it.each([
    "env FOO=$val git push",
    'env FOO="$@" git push',
    'env FOO="${array[@]}" git push',
    'env FOO="${val:-$@}" git push',
    'env A="${!a[@]}" git',
    // A Bash message catalog can translate hello to $@ and forward a list.
    'env A="${x:-$"hello"}" git',
  ])("%s stops at a value that can produce multiple fields", (source) => {
    const result = resolve(source);
    expect(result.chainIndices).toEqual([0, 1]);
    expect(result.effective).toEqual({ static: false, reason: "expansion" });
  });

  it("requires a fixed scalar assignment prefix", () => {
    const result = resolve('env A-B="$x" rm');
    expect(result.chainIndices).toEqual([0, 1]);
    expect(result.effective).toEqual({ static: false, reason: "expansion" });
  });

  // Native Zsh can split ${=val} or match multiple paths with a numeric glob.
  it.each([
    'FOO="${=val}"',
    'FOO="$val"<1-2>',
    'FOO="${u:' + "\\\n" + '-$@}"',
    'FOO="${u:-$' + "\\\n" + '@}"',
  ])(
    "stops at a Zsh operand that can produce multiple fields (%s)",
    (operand) => {
      const file = parseSync(`env ${operand} git push`, { Variant: LangZsh });
      const [site] = enumerateCommands(file).commands;
      const result = resolveArgv0(site);
      expect(result.chainIndices).toEqual([0, 1]);
      expect(result.effective).toEqual({ static: false, reason: "expansion" });
    },
  );

  it("stops at an unquoted Zsh extended glob operator after a quoted value", () => {
    // With EXTENDED_GLOB and x empty, A="$x"# matches both A and A=.
    const file = parseSync('x=; env A="$x"# git', { Variant: LangZsh });
    const [site] = enumerateCommands(file).commands;
    for (const options of [undefined, { dialect: "zsh" }] as const) {
      const result = resolveArgv0(site, options);
      expect(result.chainIndices).toEqual([0, 1]);
      expect(result.effective).toEqual({ static: false, reason: "expansion" });
    }
  });

  it("stops at a Zsh split modifier after a line continuation", () => {
    // Zsh passes A=v, printf and true when x is 'v printf'.
    const source = 'x="v printf"; env A="${' + "\\\n" + '=x}" true';
    const file = parseSync(source, { Variant: LangZsh });
    const [site] = enumerateCommands(file).commands;
    for (const options of [undefined, { dialect: "zsh" }] as const) {
      const result = resolveArgv0(site, options);
      expect(result.chainIndices).toEqual([0, 1]);
      expect(result.effective).toEqual({ static: false, reason: "expansion" });
    }
    const [withFacts] = enumerateCommands(file, { dialect: "zsh" }).commands;
    expect(withFacts.argvFacts?.[1]?.fields).toEqual({ min: 0, max: null });
  });

  it.each(["A=~/x", "A=$'\\u00e9'", 'A=~"/x"'])(
    "finds the wrapped interpreter after the single assignment operand %s",
    (operand) => {
      const result = resolve(`env ${operand} bash -c 'printf hi'`);
      expect(result.chainIndices).toEqual([0, 2, 3]);
      expect(result.effective).toEqual({
        static: false,
        reason: "embedded-command",
      });
    },
  );

  it.each([
    ["A=~/x$fields", "tilde"],
    ["A=$'\\u00e9'$fields", "locale"],
    ["A=~/x*", "tilde"],
    ["A=$'\\u00e9'[ab]", "glob"],
  ])(
    "stops at an assignment-shaped word that can produce multiple fields (%s)",
    (operand, reason) => {
      const result = resolve(`env ${operand} bash -c 'printf hi'`);
      expect(result.chainIndices).toEqual([0, 1]);
      expect(result.effective).toEqual({ static: false, reason });
    },
  );

  it.each([
    [String.raw`A=$'\u00e9'/printf(:t) '%s\n' actual`, "locale"],
    [String.raw`A=é/printf(:t) '%s\n' actual`, "glob"],
    [String.raw`A=$'\u00e9'/missing(N) -i printf '%s\n' actual`, "locale"],
  ])(
    "stops at a Zsh glob-qualified assignment-shaped operand (%s)",
    (operands, reason) => {
      // Zsh can pass just the matched filename's tail to env or omit a null match.
      const file = parseSync(`env ${operands}`, { Variant: LangZsh });
      const [site] = enumerateCommands(file).commands;
      const result = resolveArgv0(site);
      expect(result.chainIndices).toEqual([0, 1]);
      expect(result.effective).toEqual({ static: false, reason });
    },
  );

  it.each([
    String.raw`A=$'\u00e9'/printf'(:t)'`,
    String.raw`A=$'\u00e9'/printf\(N\)`,
  ])(
    "skips a Zsh assignment with protected glob punctuation (%s)",
    (operand) => {
      const file = parseSync(`env ${operand} printf`, { Variant: LangZsh });
      const [site] = enumerateCommands(file).commands;
      const result = resolveArgv0(site);
      expect(result.chainIndices).toEqual([0, 2]);
      expect(result.effective).toEqual({ static: true, text: "printf" });
    },
  );

  it.each([
    "nice A-B=1 rm",
    "timeout 10 A-B=1 rm",
    "nohup A-B=1 rm",
    "command A-B=1 rm",
    "exec A-B=1 rm",
    '"time" A-B=1 rm',
  ])("%s does not invent assignment operands for other defaults", (source) => {
    expect(resolve(source).effective).toEqual({ static: true, text: "A-B=1" });
  });

  it.each([
    ["retry A=1 rm", "rm"],
    ["retry A-B=1 rm", "A-B=1"],
    ["retry -- A=1 rm", "A=1"],
  ])(
    "%s uses the explicit shell-identifier wrapper grammar",
    (source, command) => {
      expect(
        resolve(source, {
          transparentWrappers: [
            { names: ["retry"], assignmentOperands: "shell-identifier" },
          ],
        }).effective,
      ).toEqual({ static: true, text: command });
    },
  );

  it("explicit assignment grammars work independently of wrapper names", () => {
    expect(
      resolve("retry -- 名=🎉 rm", {
        transparentWrappers: [
          {
            names: ["retry"],
            assignmentOperands: "env",
          },
        ],
      }).effective,
    ).toEqual({ static: true, text: "rm" });
    expect(
      resolve("retry A-B=1 rm", {
        transparentWrappers: [{ names: ["retry"], assignmentOperands: "sudo" }],
      }).effective,
    ).toEqual({ static: true, text: "rm" });
    expect(
      resolve("retry A-B=1 rm", {
        transparentWrappers: [
          { names: ["retry"], assignmentOperands: "shell-identifier" },
        ],
      }).effective,
    ).toEqual({ static: true, text: "A-B=1" });
  });

  it.each(["contains-equals", true, {}, null])(
    "rejects an invalid grammar %j at the boundary",
    (assignmentOperands) => {
      // Deliberately inject untyped caller data to exercise the runtime boundary.
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Deliberately malformed JavaScript input must reach runtime validation despite the stricter public TypeScript contract.
      const spec = {
        names: ["retry"],
        assignmentOperands,
      } as unknown as WrapperSpec;
      expect(() =>
        resolve("retry rm", { transparentWrappers: [spec] }),
      ).toThrow(ShAnalyzeInvalidWrapperSpecError);
    },
  );
});

it("rejects the removed shorthand instead of silently applying or ignoring an assumption", () => {
  const removed = { names: ["retry"], skipAssignmentOperands: true };
  expect(() =>
    resolve("retry A=1 rm", { transparentWrappers: [removed] }),
  ).toThrow(/skipAssignmentOperands.*removed.*assignmentOperands/);
});
