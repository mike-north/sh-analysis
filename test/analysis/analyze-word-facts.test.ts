/** Field and text expectations are derived from real shell expansion, with POSIX exercised by dash. */
import {
  LangBash,
  LangMirBSDKorn,
  LangPOSIX,
  LangZsh,
  parseSync,
  printSync,
} from "sh-ast";
import type { Word } from "sh-ast";
import { describe, expect, it } from "vitest";
import {
  describeWord,
  enumerateCommands,
  resolveArgv0,
  resolveWord,
} from "../../src/index.js";
import type {
  DescribeWordOptions,
  ResolveWordOptions,
  WordResolutionReason,
} from "../../src/index.js";

type Dialect = NonNullable<ResolveWordOptions["dialect"]>;
const variants = {
  bash: LangBash,
  mksh: LangMirBSDKorn,
  posix: LangPOSIX,
  zsh: LangZsh,
};

function word(
  source: string,
  dialect: Dialect = "bash",
  assignment = false,
): Word {
  const cmd = parseSync(assignment ? `A=${source}` : `cmd ${source}`, {
    Variant: variants[dialect],
  }).Stmts?.[0]?.Cmd;
  const result =
    cmd?.Type === "CallExpr" &&
    (assignment ? cmd.Assigns?.[0]?.Value : cmd.Args?.[1]);
  if (!result) throw new Error(`expected word: ${source}`);
  return result;
}

interface Case {
  readonly source: string;
  readonly dialect: Dialect;
  readonly fields: readonly [number, number | null];
  readonly features?: readonly WordResolutionReason[];
  readonly prefix?: string;
  readonly suffix?: string;
  readonly basename?: string;
  readonly quoted?: boolean;
  readonly text?: string;
  readonly filenameGeneration?: false;
}

describe("word facts", () => {
  it("bounds quoted Bash array indices joined with star separately from at-sign", () => {
    // Bash with indices 2 and 4 passes <2 4> for star and <2> <4> for at-sign.
    expect(
      describeWord(word('"${!a[*]}"'), { dialect: "bash" }).fields,
    ).toEqual({ min: 1, max: 1 });
    expect(
      describeWord(word('"${!a[@]}"'), { dialect: "bash" }).fields,
    ).toEqual({ min: 0, max: null });
  });
  // Bash 5.3.9, dash 0.5.12, Zsh 5.9 and mksh R59. Bash nullglob and Zsh (N)
  // demonstrate a zero-field match. Bash IFS=2 splits the arithmetic result 123.
  const cases: readonly Case[] = [
    {
      source: "$'é'",
      dialect: "bash",
      fields: [1, 1],
      features: ["locale"],
      quoted: true,
    },
    {
      source: String.raw`$'\u00e9'`,
      dialect: "bash",
      fields: [1, 1],
      features: ["locale"],
      quoted: true,
    },
    {
      source: '$"hi $x"',
      dialect: "bash",
      fields: [0, null],
      features: ["expansion", "locale"],
      quoted: true,
    },
    {
      source: '$"$@"',
      dialect: "bash",
      fields: [0, null],
      features: ["expansion", "locale"],
      quoted: true,
    },
    {
      source: "~/bin/foo",
      dialect: "bash",
      fields: [1, 1],
      features: ["tilde"],
      suffix: "/bin/foo",
      basename: "foo",
    },
    { source: "~", dialect: "bash", fields: [1, 1], features: ["tilde"] },
    { source: "~", dialect: "posix", fields: [0, 1], features: ["tilde"] },
    { source: "~", dialect: "mksh", fields: [0, 1], features: ["tilde"] },
    {
      source: '"$dir"/foo',
      dialect: "bash",
      fields: [1, 1],
      features: ["expansion"],
      suffix: "/foo",
      basename: "foo",
      quoted: true,
    },
    {
      source: '"${HOME}/x/foo"',
      dialect: "posix",
      fields: [1, 1],
      features: ["expansion"],
      suffix: "/x/foo",
      basename: "foo",
      quoted: true,
    },
    {
      source: '"$x"foo',
      dialect: "bash",
      fields: [1, 1],
      features: ["expansion"],
      suffix: "foo",
      quoted: true,
    },
    {
      source: "pre${x}post",
      dialect: "bash",
      fields: [1, null],
      features: ["expansion"],
      filenameGeneration: false,
    },
    {
      source: "$dir/foo",
      dialect: "bash",
      fields: [0, null],
      features: ["expansion"],
    },
    {
      source: "$dir/foo",
      dialect: "posix",
      fields: [1, null],
      features: ["expansion"],
    },
    {
      source: "$dir/foo",
      dialect: "zsh",
      fields: [0, null],
      features: ["expansion"],
    },
    {
      source: '"prefix${x}/foo"',
      dialect: "bash",
      fields: [1, 1],
      features: ["expansion"],
      prefix: "prefix",
      suffix: "/foo",
      basename: "foo",
      quoted: true,
    },
    { source: "foo/", dialect: "bash", fields: [1, 1], text: "foo/" },
    {
      source: String.raw`tw\o`,
      dialect: "bash",
      fields: [1, 1],
      text: "two",
      basename: "two",
      quoted: true,
    },
    {
      source: "' 3'",
      dialect: "bash",
      fields: [1, 1],
      text: " 3",
      basename: " 3",
      quoted: true,
    },
    {
      source: "00",
      dialect: "mksh",
      fields: [1, 1],
      text: "00",
      basename: "00",
    },
    { source: '""', dialect: "bash", fields: [1, 1], text: "", quoted: true },
    {
      source: '"$@"',
      dialect: "posix",
      fields: [0, null],
      features: ["expansion"],
      quoted: true,
    },
    {
      source: 'x"$@"',
      dialect: "bash",
      fields: [1, null],
      features: ["expansion"],
      quoted: true,
    },
    {
      source: '"${arr[@]}"',
      dialect: "bash",
      fields: [0, null],
      features: ["expansion"],
      quoted: true,
    },
    {
      source: '"${@:2}"',
      dialect: "bash",
      fields: [0, null],
      features: ["expansion"],
      quoted: true,
    },
    {
      source: '"${x:-$@}"',
      dialect: "bash",
      fields: [0, null],
      features: ["expansion"],
      quoted: true,
    },
    {
      source: '"${(@)arr}"',
      dialect: "zsh",
      fields: [0, null],
      features: ["expansion"],
      quoted: true,
    },
    {
      source: '"${=x}"',
      dialect: "zsh",
      fields: [0, null],
      features: ["expansion"],
      quoted: true,
    },
    {
      source: '"$x"',
      dialect: "bash",
      fields: [1, 1],
      features: ["expansion"],
      quoted: true,
    },
    {
      source: '"$(printf foo)"',
      dialect: "mksh",
      fields: [1, 1],
      features: ["expansion"],
      quoted: true,
    },
    {
      source: "$x",
      dialect: "bash",
      fields: [0, null],
      features: ["expansion"],
    },
    {
      source: "$x",
      dialect: "zsh",
      fields: [0, null],
      features: ["expansion"],
    },
    {
      source: "$(printf 'a b')",
      dialect: "zsh",
      fields: [0, null],
      features: ["expansion"],
    },
    {
      source: "$((123))",
      dialect: "bash",
      fields: [0, null],
      features: ["expansion"],
    },
    {
      source: "<(printf foo)",
      dialect: "bash",
      fields: [1, 1],
      features: ["expansion"],
    },
    { source: "*.sh", dialect: "bash", fields: [0, null], features: ["glob"] },
    {
      source: "*.sh",
      dialect: "bash",
      fields: [1, 1],
      text: "*.sh",
      basename: "*.sh",
      filenameGeneration: false,
    },
    { source: "{a,b}", dialect: "bash", fields: [2, 2], features: ["brace"] },
    {
      source: "{a,b}",
      dialect: "posix",
      fields: [1, 1],
      text: "{a,b}",
      basename: "{a,b}",
    },
    {
      source: "{a,{b,c}}{d,e}",
      dialect: "bash",
      fields: [6, 6],
      features: ["brace"],
    },
    { source: "{,}", dialect: "bash", fields: [0, 0], features: ["brace"] },
    { source: "{,}", dialect: "zsh", fields: [2, 2], features: ["brace"] },
    { source: "x{,}", dialect: "bash", fields: [2, 2], features: ["brace"] },
    {
      source: "{x,$dir}",
      dialect: "bash",
      fields: [0, null],
      features: ["expansion", "brace"],
    },
    {
      source: '~/{a,b}/*"$x"$"msg"$x',
      dialect: "bash",
      fields: [0, null],
      features: ["expansion", "tilde", "glob", "brace", "locale"],
      quoted: true,
    },
    {
      source: "anything(N)",
      dialect: "zsh",
      fields: [0, null],
      features: ["glob"],
    },
    {
      source: "${~x}",
      dialect: "zsh",
      fields: [0, null],
      features: ["expansion", "glob"],
    },
  ];

  it.each(cases)("$dialect $source -> $fields", (row) => {
    const options: DescribeWordOptions = {
      dialect: row.dialect,
      context: "command-argument",
      ...(row.filenameGeneration === false && { filenameGeneration: false }),
    };
    const input = word(row.source, row.dialect);
    const facts = describeWord(input, options);
    expect(facts).toEqual({
      resolution: resolveWord(input, options),
      fields: { min: row.fields[0], max: row.fields[1] },
      features: row.features ?? [],
      knownPrefix: row.prefix ?? row.text ?? "",
      knownSuffix: row.suffix ?? row.text ?? "",
      basename:
        row.basename === undefined
          ? { known: false }
          : { known: true, text: row.basename },
      quoted: row.quoted ?? false,
    });
    expect(facts.resolution.static).toBe(row.features === undefined);
    if (row.text !== undefined)
      expect(facts.resolution).toEqual({ static: true, text: row.text });
  });

  it.each(["posix", "zsh", "mksh", "bash"] as const)(
    "assignment-shaped argument in %s",
    (dialect) => {
      const input = word("ARG=~/x", dialect);
      const facts = describeWord(input, {
        dialect,
        context: "command-argument",
      });
      expect(facts.resolution).toEqual(
        dialect === "bash" || dialect === "mksh"
          ? { static: false, reason: "tilde" }
          : { static: true, text: "ARG=~/x" },
      );
      expect(facts.fields).toEqual({ min: 1, max: 1 });
      expect(facts.knownPrefix).toBe(
        dialect === "bash" || dialect === "mksh" ? "ARG=" : "ARG=~/x",
      );
      expect(facts.basename).toEqual(
        dialect === "mksh" ? { known: false } : { known: true, text: "x" },
      );
    },
  );

  it.each(["posix", "zsh", "mksh", "bash"] as const)(
    "tilde after colon in an assignment in %s",
    (dialect) => {
      const options = { dialect, context: "assignment-value" } as const;
      expect(resolveWord(word("p:~/x", dialect, true), options)).toEqual({
        static: false,
        reason: "tilde",
      });
      for (const source of [
        String.raw`p\:~/x`,
        'p:~"/x"',
        String.raw`p:~\/x`,
      ]) {
        expect(resolveWord(word(source, dialect, true), options)).toEqual(
          dialect === "zsh"
            ? { static: false, reason: "tilde" }
            : { static: true, text: "p:~/x" },
        );
      }
    },
  );

  it("retains the historical resolver rules when the dialect is omitted", () => {
    expect(resolveWord(word("x(N)", "zsh"))).toEqual({
      static: false,
      reason: "glob",
    });
    expect(resolveWord(word("x(N)", "zsh"), { dialect: "bash" })).toEqual({
      static: true,
      text: "x(N)",
    });
    expect(resolveWord(word("{a,b}", "posix"))).toEqual({
      static: false,
      reason: "brace",
    });
    expect(resolveWord(word("ARG=~/x", "posix"))).toEqual({
      static: false,
      reason: "tilde",
    });
  });

  it("applies the dialect to aligned argv observations, including nested commands", () => {
    const file = parseSync('cmd ARG=~/x "$(cmd {a,b})"', {
      Variant: LangPOSIX,
    });
    const [outer, inner] = enumerateCommands(file, {
      dialect: "posix",
    }).commands;
    expect(outer.argv[1]).toEqual({ static: true, text: "ARG=~/x" });
    expect(inner.argv[1]).toEqual({ static: true, text: "{a,b}" });
    for (const site of [outer, inner]) {
      const facts = site.argvFacts;
      if (!facts) throw new Error("missing dialect word facts");
      expect(site.argv).toEqual(facts.map(({ resolution }) => resolution));
      expect(facts).toHaveLength(site.node.Args?.length ?? 0);
      expect(site.argv0).toBe(facts[0].resolution);
    }
  });

  it("can apply an explicit dialect to argv0 and wrapper operands", () => {
    const [site] = enumerateCommands(
      parseSync("env -- {a,b} make", { Variant: LangPOSIX }),
    ).commands;
    expect(resolveArgv0(site).effective.static).toBe(false);
    expect(resolveArgv0(site, { dialect: "posix" }).effective).toEqual({
      static: true,
      text: "{a,b}",
    });
    const [name] = enumerateCommands(
      parseSync("{a,b}", { Variant: LangPOSIX }),
    ).commands;
    expect(resolveArgv0(name, { dialect: "posix" }).effective).toEqual({
      static: true,
      text: "{a,b}",
    });
  });
});

describe("PR #26 shell regressions", () => {
  const argument = { context: "command-argument" } as const;

  // Zsh 5.9 traced /usr/bin/printf; Bash, dash, and mksh keep the argument =printf.
  it("observes Zsh equals expansion in inventory and argv0", () => {
    const file = parseSync('command -- =printf "%s\\n" OK', {
      Variant: LangZsh,
    });
    const [zsh] = enumerateCommands(file, { dialect: "zsh" }).commands;
    expect(zsh.argvFacts?.[2]).toMatchObject({
      resolution: { static: false, reason: "expansion" },
      features: ["expansion"],
      basename: { known: false },
    });
    expect(resolveArgv0(zsh).effective).toEqual({
      static: false,
      reason: "expansion",
    });
    const [legacy] = enumerateCommands(file).commands;
    expect(resolveArgv0(legacy).effective).toEqual({
      static: true,
      text: "=printf",
    });
    for (const dialect of ["bash", "posix", "mksh"] as const) {
      const [site] = enumerateCommands(file, { dialect }).commands;
      expect(resolveArgv0(site, { dialect }).effective).toEqual(
        dialect === "mksh"
          ? { static: false, reason: "tilde" }
          : { static: true, text: "=printf" },
      );
    }
  });

  // Zsh 5.9 matched a1 and a2 for the first pattern and zero files under NULL_GLOB for the second.
  it.each(["a<1-3>", "no<1-3>"])("observes the numeric glob %s", (pattern) => {
    const input = word(pattern, "zsh");
    expect(describeWord(input, { ...argument, dialect: "zsh" })).toMatchObject({
      resolution: { static: false, reason: "glob" },
      fields: { min: 0, max: null },
      basename: { known: false },
    });
    expect(resolveWord(input, argument)).toEqual({
      static: true,
      text: pattern,
    });
    for (const dialect of ["bash", "posix"] as const) {
      expect(resolveWord(input, { ...argument, dialect })).toEqual({
        static: true,
        text: pattern,
      });
    }
    expect(
      resolveWord(word(`'${pattern}'`, "zsh"), { dialect: "zsh" }),
    ).toEqual({ static: true, text: pattern });
  });

  // mksh R59 prints <ARG=/home/probe/x> and <ARG+=/home/probe/x>.
  it("observes tilde in both mksh assignment-shaped command arguments", () => {
    const [site] = enumerateCommands(
      parseSync("f ARG=~/x ARG+=~/x", { Variant: LangMirBSDKorn }),
      { dialect: "mksh" },
    ).commands;
    expect(site.argvFacts?.slice(1)).toMatchObject([
      {
        resolution: { static: false, reason: "tilde" },
        fields: { min: 1, max: 1 },
        knownPrefix: "ARG=",
      },
      {
        resolution: { static: false, reason: "tilde" },
        fields: { min: 1, max: 1 },
        knownPrefix: "ARG+=",
      },
    ]);
  });

  // dash 0.5.12 traces ARG=/home/probe/x for command export, including -p and --.
  it.each([
    "command export",
    "command -p export",
    "command -- export",
    'command "export"',
  ])("uses the dash declaration context after %s", (command) => {
    const [site] = enumerateCommands(
      parseSync(`${command} ARG=~/x`, { Variant: LangPOSIX }),
      { dialect: "posix" },
    ).commands;
    expect(site.argvFacts?.at(-1)).toMatchObject({
      resolution: { static: false, reason: "tilde" },
      fields: { min: 1, max: 1 },
    });
  });

  // Zsh 5.9 prints p:/home/probe/x; Bash, dash, and mksh print p:~/x.
  it("observes Zsh assignment tilde after a quoted colon", () => {
    const input = word('p":"~/x', "zsh", true);
    const context = { context: "assignment-value" } as const;
    expect(resolveWord(input, context)).toEqual({
      static: true,
      text: "p:~/x",
    });
    expect(resolveWord(input, { ...context, dialect: "zsh" })).toEqual({
      static: false,
      reason: "tilde",
    });
    for (const dialect of ["bash", "posix", "mksh"] as const) {
      expect(resolveWord(input, { ...context, dialect })).toEqual({
        static: true,
        text: "p:~/x",
      });
    }
  });

  // Zsh 5.9 prints three fields unquoted and one joined field in ordinary double quotes.
  it("observes a Zsh array range as potentially multiple fields", () => {
    const options = { ...argument, dialect: "zsh" } as const;
    expect(describeWord(word("${arr[1,3]}", "zsh"), options).fields).toEqual({
      min: 0,
      max: null,
    });
    expect(describeWord(word('"${arr[1,3]}"', "zsh"), options).fields).toEqual({
      min: 0,
      max: 1,
    });
  });

  // Zsh 5.9 prints two fields when x is unset and <yes> when set.
  // Bash 5.3.9, dash and mksh preserve the final } when x is set.
  it("does not claim a trailing brace or a scalar bound for the Zsh default operand", () => {
    const input = word("${x:-{a,b}}", "zsh");
    expect(describeWord(input, { ...argument, dialect: "zsh" })).toMatchObject({
      fields: { min: 0, max: null },
      knownSuffix: "",
      basename: { known: false },
    });
    for (const dialect of ["bash", "posix", "mksh", "zsh"] as const) {
      const quoted = word('"${x:-{a,b}}"', dialect);
      expect(describeWord(quoted, { ...argument, dialect }).knownSuffix).toBe(
        dialect === "zsh" ? "" : "}",
      );
    }
  });

  // mksh R59 prints <abc>, Bash prints <abc/foo>, and Zsh preserves the NUL before /foo.
  it("withholds text past the possible mksh NUL truncation", () => {
    const input = word(String.raw`$'abc\u0000'/foo`, "mksh");
    expect(describeWord(input, { ...argument, dialect: "mksh" })).toMatchObject(
      {
        resolution: { static: false, reason: "unsupported" },
        fields: { min: 1, max: 1 },
        knownSuffix: "",
        basename: { known: false },
      },
    );
    for (const dialect of ["bash", "zsh"] as const) {
      expect(describeWord(input, { ...argument, dialect })).toMatchObject({
        knownSuffix: "/foo",
        basename: { known: true, text: "foo" },
      });
    }
  });

  // Each row is from printf '%s' WORD | od -An -tx1 with LC_ALL=C.UTF-8.
  it.each([
    [String.raw`$'\cA'`, "\x01", String.raw`$\cA`, "cA", "\x01"],
    [String.raw`$'\C-A'`, String.raw`\C-A`, String.raw`$\C-A`, "\x01", "C-A"],
    [String.raw`$'\x041'`, "\x041", String.raw`$\x041`, "\x041", "A"],
    [String.raw`$'\q'`, String.raw`\q`, String.raw`$\q`, "q", "q"],
  ])(
    "applies native ANSI-C escapes and keeps the omitted dialect compatible for %s",
    (source, bash, posix, zsh, mksh) => {
      const expected = { bash, posix, zsh, mksh };
      for (const dialect of ["bash", "posix", "zsh", "mksh"] as const) {
        expect(
          resolveWord(word(source, dialect), { ...argument, dialect }),
        ).toEqual({ static: true, text: expected[dialect] });
      }
      expect(resolveWord(word(source), argument)).toEqual({
        static: true,
        text: bash,
      });
    },
  );

  // A Bash 5.3.9 gettext catalog translating msg to $@ produces zero or two fields.
  it("accounts for expansion after Bash locale translation", () => {
    const input = word('$"msg"');
    expect(describeWord(input, { ...argument, dialect: "bash" })).toMatchObject(
      {
        resolution: { static: false, reason: "locale" },
        fields: { min: 0, max: null },
        knownPrefix: "",
        knownSuffix: "",
      },
    );
  });

  // Bash, Zsh and mksh print one scalar assignment value <{a,b}>.
  it.each(["bash", "mksh", "zsh"] as const)(
    "suppresses brace expansion in a %s scalar assignment",
    (dialect) => {
      const input = word("{a,b}", dialect, true);
      expect(resolveWord(input, { context: "assignment-value" })).toEqual({
        static: false,
        reason: "brace",
      });
      expect(
        describeWord(input, { context: "assignment-value", dialect }),
      ).toMatchObject({
        resolution: { static: true, text: "{a,b}" },
        fields: { min: 1, max: 1 },
        features: [],
      });
    },
  );

  // Bash 5.3.9 reads the {,} delimiter and prints marker, and prints {a,b} verbatim as body.
  it("can suppress brace expansion for heredoc delimiters and bodies separately from globbing", () => {
    const delimiter = parseSync("cat <<{,}\nmarker\n{,}\n").Stmts?.[0]
      ?.Redirs?.[0]?.Word;
    const body = parseSync("cat <<'EOF'\n{a,b}\nEOF\n").Stmts?.[0]?.Redirs?.[0]
      ?.Hdoc;
    if (!delimiter || !body) throw new Error("missing heredoc words");
    const options: DescribeWordOptions = {
      dialect: "bash",
      filenameGeneration: false,
      braceExpansion: false,
    };
    for (const [node, text] of [
      [delimiter, "{,}"],
      [body, "{a,b}\n"],
    ] as const) {
      expect(describeWord(node, options)).toMatchObject({
        resolution: { static: true, text },
        fields: { min: 1, max: 1 },
      });
    }
    expect(
      describeWord(word("{a,b}"), {
        dialect: "bash",
        filenameGeneration: false,
      }).fields,
    ).toEqual({ min: 2, max: 2 });
  });

  // Zsh 5.9 and mksh R59 print <abc>; Bash and dash print <abc\>.
  it("handles a dangling unquoted backslash per shell", () => {
    const input = word("abc\\");
    for (const dialect of ["bash", "posix", "zsh", "mksh"] as const) {
      const text = dialect === "bash" || dialect === "posix" ? "abc\\" : "abc";
      expect(resolveWord(input, { ...argument, dialect })).toEqual({
        static: true,
        text,
      });
    }
    expect(resolveWord(input, argument)).toEqual({
      static: true,
      text: "abc\\",
    });
    expect(resolveWord(word("abc\\\\"), argument)).toEqual({
      static: true,
      text: "abc\\",
    });
  });

  // Bash 5.3.9 runs the printed script with zero fields. An actual empty quote is one field.
  it("gives an empty unquoted AST word zero fields", () => {
    const file = parseSync('set -- x\nprintf \'%s <%s>\\n\' "$#" "$1"');
    const cmd = file.Stmts?.[0]?.Cmd;
    const empty = cmd?.Type === "CallExpr" ? cmd.Args?.[2] : undefined;
    const part = empty?.Parts?.[0];
    if (!empty || part?.Type !== "Lit")
      throw new Error("missing mutable literal");
    part.Value = "";
    expect(printSync(file)).toMatch(/^set --\s*\n/);
    expect(describeWord(empty, { ...argument, dialect: "bash" })).toMatchObject(
      {
        resolution: { static: true, text: "" },
        fields: { min: 0, max: 0 },
        basename: { known: false },
      },
    );
    expect(
      describeWord(word("''"), { ...argument, dialect: "bash" }).fields,
    ).toEqual({ min: 1, max: 1 });
  });
});

describe("PR #26 round 2 shell regressions", () => {
  const bash = { dialect: "bash", context: "command-argument" } as const;
  const zsh = { dialect: "zsh", context: "command-argument" } as const;

  it("keeps the original dialect-free resolution and omits argv facts", () => {
    // This is the historical contract for Bash-shaped syntax. Dash traces $printf.
    const source = String.raw`command -- $'printf' '%s\n' OK`;
    const [legacy] = enumerateCommands(parseSync(source)).commands;
    expect(legacy).not.toHaveProperty("argvFacts");
    expect(legacy).not.toHaveProperty("dialect");
    expect(resolveArgv0(legacy).effective).toEqual({
      static: true,
      text: "printf",
    });
    const [dash] = enumerateCommands(
      parseSync(source, { Variant: LangPOSIX }),
      { dialect: "posix" },
    ).commands;
    expect(resolveArgv0(dash).effective).toEqual({
      static: true,
      text: "$printf",
    });
  });

  it("retains the Bash dialect while following env assignments", () => {
    // Bash 5.3.9 traces one A=/home/probe/x\q operand and prints OK.
    const [site] = enumerateCommands(
      parseSync(String.raw`env -i A=~/x$'\q' /usr/bin/printf '%s\n' OK`),
      { dialect: "bash" },
    ).commands;
    expect(site.dialect).toBe("bash");
    expect(resolveArgv0(site).effective).toEqual({
      static: true,
      text: "/usr/bin/printf",
    });
  });

  it("keeps the original wrapper scan for dialect-free ANSI-C syntax", () => {
    // Bash, dash, Zsh and mksh all print OK, passing one A= operand with shell-specific bytes.
    const [site] = enumerateCommands(
      parseSync(String.raw`env -i A=$'\q' /usr/bin/printf '%s\n' OK`),
    ).commands;
    expect(resolveArgv0(site).effective).toEqual({
      static: true,
      text: "/usr/bin/printf",
    });
  });

  it("widens a brace list containing a Bash translation", () => {
    // Bash with msg → $@ prints 3 <a> <a> <b>, and 1 <a> with no initial arguments.
    expect(describeWord(word('{a,$"msg"}'), bash).fields).toEqual({
      min: 0,
      max: null,
    });
  });

  it.each(["${x:-a{b,c}d}/foo", "${x:=x{a,b}}/foo"])(
    "withholds edges through a Zsh brace operand %s",
    (source) => {
      // Zsh gives <abd> <acd/foo> or a single <xa xb/foo> with x unset, and <yes/foo> with x set.
      expect(describeWord(word(source, "zsh"), zsh)).toMatchObject({
        fields: { min: 0, max: null },
        knownSuffix: "",
        basename: { known: false },
      });
    },
  );

  it("recognizes a Zsh assignment filename prefix after a colon and an empty fragment", () => {
    // Zsh expands all four test spellings with x unset. Setting x=val leaves val~/x or val=printf.
    const options = { dialect: "zsh", context: "assignment-value" } as const;
    const input = word('p:""~/x', "zsh", true);
    expect(resolveWord(input, options)).toEqual({
      static: false,
      reason: "tilde",
    });
    expect(resolveWord(word("p:=printf", "zsh", true), options)).toEqual({
      static: false,
      reason: "expansion",
    });
    const dynamic = describeWord(word("p:$x~/x", "zsh", true), options);
    expect(dynamic.features).toContain("tilde");
    expect(dynamic.knownSuffix).not.toContain("~");
    expect(
      describeWord(word("p:$x=printf", "zsh", true), options).knownSuffix,
    ).not.toContain("=printf");
  });

  it.each([String.raw`$'\C'/foo`, String.raw`$'\M'/foo`])(
    "removes a terminal Zsh ANSI-C control introducer in %s",
    (source) => {
      // Zsh 5.9 prints </foo> in both cases.
      expect(describeWord(word(source, "zsh"), zsh).resolution).toEqual({
        static: true,
        text: "/foo",
      });
    },
  );

  it("uses dash declaration semantics for local and suppresses globs only for assignments", () => {
    // Dash traces command local ARG=/home/probe/x inside a function.
    const options = { dialect: "posix" } as const;
    const [local] = enumerateCommands(
      parseSync("f() { command local ARG=~/x; }", { Variant: LangPOSIX }),
      options,
    ).commands;
    expect(local.argv[2]).toEqual({ static: false, reason: "tilde" });
    // With A=matched present, dash traces command export A=* and prints <*>.
    const [exported, ordinary] = enumerateCommands(
      parseSync("command export A=*; set -- A=*", { Variant: LangPOSIX }),
      options,
    ).commands;
    expect(exported.argvFacts?.[2]).toMatchObject({
      resolution: { static: true, text: "A=*" },
      fields: { min: 1, max: 1 },
    });
    expect(ordinary.argv[2]).toEqual({ static: false, reason: "glob" });
    // x='a b'; command export A=$x traces one assignment retaining the space.
    const [expanded] = enumerateCommands(
      parseSync("command export A=$x", { Variant: LangPOSIX }),
      options,
    ).commands;
    expect(expanded.argvFacts?.[2]?.fields).toEqual({ min: 1, max: 1 });
  });

  it.each(["bash", "mksh"] as const)(
    "expands tildes in indexed %s assignment words under noglob",
    (dialect) => {
      // Both shells print <A[0]=/home/probe/x> and <A[0]+=/home/probe/x>.
      for (const [source, knownPrefix] of [
        ["A[0]=~/x", "A[0]="],
        ["A[0]+=~/x", "A[0]+="],
      ]) {
        const input = word(source, dialect);
        expect(
          describeWord(input, { ...bash, dialect, filenameGeneration: false }),
        ).toMatchObject({
          resolution: { static: false, reason: "tilde" },
          knownPrefix,
          knownSuffix: dialect === "mksh" ? "" : "/x",
        });
        expect(
          resolveWord(input, {
            context: "command-argument",
            filenameGeneration: false,
          }),
        ).toEqual({ static: true, text: source });
      }
    },
  );

  it.each(["bash", "posix"] as const)(
    "withholds a de-escaped heredoc suffix in %s",
    (dialect) => {
      // Bash and dash both print the literal line ~/a\q.
      const file = parseSync("cat <<EOF\n~/a\\q\nEOF\n", {
        Variant: variants[dialect],
      });
      const body = file.Stmts?.[0]?.Redirs?.[0]?.Hdoc;
      if (!body) throw new Error("missing heredoc body");
      expect(
        describeWord(body, {
          dialect,
          filenameGeneration: false,
          braceExpansion: false,
        }),
      ).toMatchObject({
        knownSuffix: "",
        basename: { known: false },
      });
    },
  );

  it("suppresses mksh braces with noglob", () => {
    // mksh reports both noglob and braceexpand on, and prints one literal field.
    expect(
      describeWord(word("{a,b}", "mksh"), {
        dialect: "mksh",
        filenameGeneration: false,
      }),
    ).toMatchObject({
      resolution: { static: true, text: "{a,b}" },
      fields: { min: 1, max: 1 },
    });
  });

  it("keeps the default Zsh spelling a# literal", () => {
    // Zsh 5.9 only treated # as a pattern with EXTENDED_GLOB enabled in the probe.
    const input = word("a#", "zsh");
    expect(describeWord(input, zsh)).toMatchObject({
      resolution: { static: true, text: "a#" },
      fields: { min: 1, max: 1 },
    });
    expect(resolveWord(input)).toEqual({ static: true, text: "a#" });
  });

  it("skips a known zero-field command word and keeps its original argv indices", () => {
    // Bash traces printf and prints OK after sh-ast prints the mutated tree.
    const file = parseSync("placeholder printf '%s\\n' OK");
    const call = file.Stmts?.[0]?.Cmd;
    const first =
      call?.Type === "CallExpr" ? call.Args?.[0]?.Parts?.[0] : undefined;
    if (first?.Type !== "Lit") throw new Error("missing mutable argument");
    first.Value = "";
    expect(printSync(file)).toMatch(/^\s*printf /);
    const [site] = enumerateCommands(file, { dialect: "bash" }).commands;
    expect(site.argvFacts?.[0]?.fields).toEqual({ min: 0, max: 0 });
    expect(resolveArgv0(site)).toMatchObject({
      effective: { static: true, text: "printf" },
      chainIndices: [1],
    });
    const [legacy] = enumerateCommands(file).commands;
    expect(resolveArgv0(legacy).effective).toEqual({ static: true, text: "" });
    expect(resolveArgv0(legacy, { dialect: "bash" })).toMatchObject({
      effective: { static: true, text: "printf" },
      chainIndices: [1],
    });
  });
});

it.each(["bash", "mksh"] as const)(
  "observes indexed assignment tildes across %s word parts",
  (dialect) => {
    // With noglob and i=0, both shells print <A[k]=/home/probe/x> and <A[0]=/home/probe/x>.
    const options = {
      dialect,
      context: "command-argument",
      filenameGeneration: false,
    } as const;
    expect(describeWord(word('A["k"]=~/x', dialect), options)).toMatchObject({
      resolution: { static: false, reason: "tilde" },
      knownPrefix: "A[k]=",
    });
    expect(
      describeWord(word("A[$i]=~/x", dialect), options).features,
    ).toContain("tilde");
  },
);

describe("PR #26 round 3 shell regressions", () => {
  const bashWord = { dialect: "bash", context: "command-argument" } as const;
  const zshWord = { ...bashWord, dialect: "zsh" } as const;

  it.each(["bash", "posix", "zsh", "mksh"] as const)(
    "accounts for list expansion in quoted %s parameter operands",
    (dialect) => {
      const options = { ...bashWord, dialect };
      // With set -- a b, selecting these operands produces two fields <'a> <b'>.
      for (const op of [":+", ":-", "+", "-"]) {
        const input = word(`"\${x${op}'$@'}"`, dialect);
        expect(describeWord(input, options).fields).toEqual({
          min: 0,
          max: null,
        });
        expect(
          describeWord(word(`"\${x${op}"$@"}"`, dialect), options).fields,
        ).toEqual({ min: 0, max: null });
      }
      // The assignment forms join the assigned list. Error and pattern operands
      // do not forward list fields when a scalar parameter successfully expands.
      const scalar = { min: dialect === "zsh" ? 0 : 1, max: 1 };
      for (const op of [":=", "=", ":?", "?", "#", "##", "%", "%%"]) {
        const input = word(`"\${x${op}'$@'}"`, dialect);
        expect(describeWord(input, options).fields).toEqual(scalar);
      }
      expect(
        describeWord(word('"${x:="$@"}"', dialect), options).fields,
      ).toEqual(scalar);
      if (dialect !== "posix") {
        // With x=a, replacement joins the list, while an array value spreads in + and -.
        const replacement = word(`"\${x/a/'$@'}"`, dialect);
        expect(describeWord(replacement, options).fields).toEqual(scalar);
        for (const op of [":+", ":-", "+", "-"]) {
          expect(
            describeWord(word(`"\${x${op}'\${arr[@]}'}"`, dialect), options)
              .fields,
          ).toEqual({ min: 0, max: null });
        }
      }
    },
  );

  it("recognizes native Zsh filename expansion after possibly empty quotes", () => {
    // Zsh -f with empty= and HOME=/home/probe produces the tilde paths, and
    // command -- ""=printf traces /usr/bin/printf.
    for (const source of ['""~', `""''~`]) {
      expect(describeWord(word(source, "zsh"), zshWord)).toMatchObject({
        resolution: { static: false, reason: "tilde" },
        basename: { known: false },
      });
    }
    expect(describeWord(word('"$empty"~/x', "zsh"), zshWord)).toMatchObject({
      resolution: { static: false, reason: "tilde" },
      knownSuffix: "",
    });
    expect(
      describeWord(word('"nonempty"~/x', "zsh"), zshWord).resolution,
    ).toEqual({ static: true, text: "nonempty~/x" });
    for (const prefix of ['""', '"$empty"']) {
      const [site] = enumerateCommands(
        parseSync(`command -- ${prefix}=printf '%s\\n' OK`, {
          Variant: LangZsh,
        }),
        { dialect: "zsh" },
      ).commands;
      expect(site.argv[2]).toEqual({ static: false, reason: "expansion" });
      expect(resolveArgv0(site).effective).toEqual({
        static: false,
        reason: "expansion",
      });
    }
  });

  it.each([
    [String.raw`$'\Ca'/end`, "\x01/end"],
    [String.raw`$'\C-a'/end`, "\x01/end"],
    [String.raw`$'\C?'/end`, "\x7f/end"],
    [String.raw`$'\C-'/end`, "/end"],
    [String.raw`$'\M-'/end`, "/end"],
    [String.raw`$'\C-\\'/end`, "\x1c/end"],
  ])("decodes the representable Zsh control spelling %s", (source, text) => {
    // Native Zsh bytes under LC_ALL=C.UTF-8, checked with od -An -tx1.
    expect(resolveWord(word(source, "zsh"), zshWord)).toEqual({
      static: true,
      text,
    });
  });

  it.each([
    String.raw`$'\Ma'/end`,
    String.raw`$'\M-a'/end`,
    String.raw`$'\C-é'/end`,
  ])("withholds Unicode text for Zsh byte output %s", (source) => {
    // Zsh emits e1 or 83 a9 before /end. These are not valid UTF-8 text.
    expect(resolveWord(word(source, "zsh"), zshWord)).toEqual({
      static: false,
      reason: "unsupported",
    });
  });

  it.each([
    "command -pp export",
    "command -p -p export",
    "command -pp -- export",
    'command "$cmd"',
    'command -- "$cmd"',
  ])("recognizes a possible dash declaration after %s", (prefix) => {
    // With cmd=export and HOME=/home/probe, dash traces A=/home/probe/x.
    const [site] = enumerateCommands(
      parseSync(`${prefix} A=~/x`, { Variant: LangPOSIX }),
      { dialect: "posix" },
    ).commands;
    expect(site.argv.at(-1)).toEqual({ static: false, reason: "tilde" });
  });

  it("uses ordinary dash expansion when command only queries a utility", () => {
    // Dash prints export for -pv and traces the literal A=~/x.
    const [site] = enumerateCommands(
      parseSync("command -pv export A=~/x", { Variant: LangPOSIX }),
      { dialect: "posix" },
    ).commands;
    expect(site.argv.at(-1)).toEqual({ static: true, text: "A=~/x" });
  });

  it.each(["bash", "mksh"] as const)(
    "honors brackets and escapes in %s assignment subscripts",
    (dialect) => {
      const options = { ...bashWord, dialect, filenameGeneration: false };
      // Both shells replace ~ with /home/probe under noglob and dequote the subscript.
      for (const [source, knownPrefix] of [
        ["A[a[0]]=~/x", "A[a[0]]="],
        ["A[a[0]]+=~/x", "A[a[0]]+="],
        [String.raw`A[foo\x]=~/x`, "A[foox]="],
        [String.raw`A[foo\]]=~/x`, "A[foo]]="],
        [String.raw`A[a["]"]]=~/x`, "A[a[]]]="],
      ]) {
        expect(describeWord(word(source, dialect), options)).toMatchObject({
          resolution: { static: false, reason: "tilde" },
          knownPrefix,
          knownSuffix: dialect === "mksh" ? "" : "/x",
        });
      }
      // mksh expands both forms. The bracket rule also widens them in Bash.
      for (const source of ["A[a[0]][b]=~/x", String.raw`A[foo\]=~/x`]) {
        expect(resolveWord(word(source, dialect), options)).toEqual({
          static: false,
          reason: "tilde",
        });
      }
    },
  );
});

describe("declaration and literal classes", () => {
  function facts(source: string, dialect: Dialect) {
    const { commands } = enumerateCommands(
      parseSync(source, { Variant: variants[dialect] }),
      { dialect },
    );
    return commands.at(-1)?.argvFacts?.at(-1);
  }

  it.each(["export", '"export"', '"$d"', '"$c" export'])(
    "recognizes declarations through dash %s",
    (utility) => {
      // With d=export and c=command, dash assigns /home/probe/x in each case.
      expect(facts(`${utility} A=~/x`, "posix")).toMatchObject({
        resolution: { static: false, reason: "tilde" },
        fields: { min: 1, max: 1 },
      });
    },
  );

  it("keeps both dash outcomes for a dynamic utility", () => {
    // With d=export, A=* stays literal. With d=show and A=matched on disk,
    // the argument is A=matched. A static ordinary utility keeps ordinary rules.
    expect(facts('"$d" A=*', "posix")).toMatchObject({
      resolution: { static: false, reason: "glob" },
      fields: { min: 0, max: null },
    });
    expect(facts('"$d" A={a,b}', "posix")).toMatchObject({
      resolution: { static: true, text: "A={a,b}" },
      fields: { min: 1, max: 1 },
    });
    expect(facts("printf A=~/x", "posix")?.resolution).toEqual({
      static: true,
      text: "A=~/x",
    });
  });

  it.each(["builtin export", "builtin typeset", '"export"', '"$d"'])(
    "observes tilde in Zsh declaration arguments through %s",
    (utility) => {
      // zsh -f assigns /home/probe/x with d=export. Ordinary printf sees A=~/x.
      expect(facts(`${utility} A=~/x`, "zsh")).toMatchObject({
        resolution: { static: false, reason: "tilde" },
        fields: { min: utility.startsWith("builtin ") ? 0 : 1, max: 1 },
      });
      expect(facts("printf A=~/x", "zsh")?.resolution).toEqual({
        static: true,
        text: "A=~/x",
      });
    },
  );

  it("uses each shell's declaration and ordinary brace rules", () => {
    // mksh plain declarations can keep {a,b} literal. Other invocations such
    // as command -p can expand the braces. The equals rule covers both.
    for (const invocation of [
      "command readonly A={a,b}",
      "command export A={a,b}",
      '"export" A={a,b}',
      "command export A[1]={a,b}",
      '"$d" A={a,b}',
      "command -p export A={a,b}",
    ]) {
      expect(facts(invocation, "mksh")).toMatchObject({
        resolution: { static: false, reason: "tilde" },
        fields: { min: 0, max: null },
      });
    }
    for (const [dialect, utility] of [
      ["bash", "command export"],
      ["zsh", "builtin export"],
    ] as const) {
      // These forms assign b from the two expanded operands A=a and A=b.
      expect(facts(`${utility} A={a,b}`, dialect)).toMatchObject({
        resolution: { static: false, reason: "brace" },
        fields: { min: dialect === "zsh" ? 0 : 2, max: 2 },
      });
    }
  });

  it.each(["bash", "mksh"] as const)(
    "widens the whole bracket-shaped assignment class in %s",
    (dialect) => {
      // mksh prints these prefixes followed by /home/probe/x. Bash can leave
      // them literal. Each dialect's widening accounts for the printed text.
      for (const [source, prefix] of [
        ["A[0=~/x", "A[0="],
        [String.raw`A[a\[0]]=~/x`, "A[a[0]]="],
        [String.raw`A\[0=~/x`, "A[0="],
        [String.raw`A[0]\=~/x`, "A[0]="],
        ['A"["0]=~/x', "A[0]="],
        ["bad-name[0=~/x", "bad-name[0="],
      ]) {
        expect(
          describeWord(word(source, dialect), {
            dialect,
            context: "command-argument",
            filenameGeneration: false,
          }),
        ).toMatchObject({
          resolution: { static: false, reason: "tilde" },
          fields: { min: 1, max: 1 },
          knownPrefix: prefix,
          knownSuffix: dialect === "mksh" ? "" : "/x",
        });
      }
      expect(facts("printf A[0=~/x", dialect)?.resolution).toEqual({
        static: false,
        reason: "tilde",
      });
      expect(
        resolveWord(word('A[0]"="~/x', dialect), {
          dialect,
          context: "command-argument",
          filenameGeneration: false,
        }),
      ).toEqual({ static: true, text: "A[0]=~/x" });
    },
  );

  it("withholds Zsh facts for unrepresented Unicode parameters", () => {
    // Native Zsh expands $α to three array members and can run printf via $α.
    const options = { dialect: "zsh", context: "command-argument" } as const;
    const unsupported = { static: false, reason: "unsupported" } as const;
    for (const source of ["$α", "prefix$α/foo", '"$α"']) {
      const input = word(source, "zsh");
      expect(resolveWord(input, options)).toEqual(unsupported);
      expect(describeWord(input, options)).toMatchObject({
        resolution: unsupported,
        fields: { min: 0, max: null },
        basename: { known: false },
        knownSuffix: "",
      });
    }
    for (const source of [String.raw`\$α`, "'$α'"]) {
      expect(resolveWord(word(source, "zsh"), options)).toEqual({
        static: true,
        text: "$α",
      });
    }
    const [site] = enumerateCommands(
      parseSync("α=printf; $α '%s\\n' OK", { Variant: LangZsh }),
      options,
    ).commands.filter(({ argv }) => argv.length > 1);
    expect(site.argv0).toEqual(unsupported);
    expect(resolveArgv0(site).effective).toEqual(unsupported);
  });
});

describe("mksh and Zsh conservative word facts", () => {
  function site(source: string, dialect: "mksh" | "zsh") {
    return enumerateCommands(
      parseSync(source, { Variant: variants[dialect] }),
      {
        dialect,
      },
    ).commands[0];
  }

  it("covers mksh declaration operands that still split or brace-expand", () => {
    // The quoted bracket lets mksh assign three variables from $x, or assign b
    // after brace expansion. The unquoted bracket control assigns literal {a,b}.
    for (const operand of ['A"["0]=$x', 'A"["0]={a,b}', "A[0]={a,b}"]) {
      expect(
        site(`command export ${operand}`, "mksh").argvFacts?.at(-1),
      ).toMatchObject({
        resolution: { static: false },
        fields: { min: 0, max: null },
      });
    }
    expect(
      site(`command export 'A=literal'`, "mksh").argvFacts?.at(-1),
    ).toMatchObject({
      resolution: { static: true, text: "A=literal" },
      fields: { min: 1, max: 1 },
    });
  });

  it("treats mksh equals as a possible tilde delimiter without a valid name", () => {
    const options = { dialect: "mksh", context: "command-argument" } as const;
    // mksh prints each prefix followed by /home/probe/x. It also attempts
    // to execute A-B=/home/probe/x when the word is in command position.
    for (const source of [
      "=~/x",
      "1A=~/x",
      "A-B=~/x",
      'A""=~/x',
      "A=literal",
    ]) {
      expect(describeWord(word(source, "mksh"), options)).toMatchObject({
        resolution: { static: false, reason: "tilde" },
        features: ["tilde"],
        knownSuffix: "",
      });
    }
    expect(resolveArgv0(site("A-B=~/x", "mksh")).effective).toEqual({
      static: false,
      reason: "tilde",
    });
  });

  it("withholds the suffix after an mksh equals following a dynamic quote", () => {
    // With e empty, both normal mksh and mksh -f print <A[]=/home/probe/x>.
    for (const filenameGeneration of [true, false]) {
      expect(
        describeWord(word('A"[$e]"=~/x', "mksh"), {
          dialect: "mksh",
          context: "command-argument",
          filenameGeneration,
        }),
      ).toMatchObject({ knownSuffix: "", basename: { known: false } });
    }
  });

  it("considers declaration expansion after Zsh precommand modifiers", () => {
    // Both native calls assign /home/probe/x. Bash and dash rules are separate.
    for (const prefix of ["noglob builtin export", "nocorrect export"]) {
      expect(site(`${prefix} A=~/x`, "zsh").argvFacts?.at(-1)).toMatchObject({
        resolution: { static: false, reason: "tilde" },
        fields: { min: 0, max: 1 },
        knownSuffix: "",
      });
    }
  });

  it("recognizes a quote-removed assignment name in Zsh declaration context", () => {
    // With d=export both names assign /home/probe/x. With d=show, the ordinary
    // operand A""=~/x reaches the function as A=~/x.
    for (const source of ['"$d" A""=~/x', 'builtin export "A"=~/x']) {
      expect(site(source, "zsh").argvFacts?.at(-1)).toMatchObject({
        resolution: { static: false, reason: "tilde" },
        features: ["tilde"],
      });
    }
  });

  it("treats a Zsh parameter followed by a Unicode letter as unsupported", () => {
    // An unset aα contributes zero fields. With aα=real, "$aα"/foo yields real/foo.
    for (const source of ["$aα", '"$aα"/foo']) {
      expect(
        describeWord(word(source, "zsh"), { dialect: "zsh" }),
      ).toMatchObject({
        resolution: { static: false, reason: "unsupported" },
        fields: { min: 0, max: null },
        knownPrefix: "",
        knownSuffix: "",
        basename: { known: false },
      });
    }
  });

  it("allows Zsh RC expansion to erase surrounding text", () => {
    // With arr=(), native Zsh gives pre${^arr}post zero fields.
    expect(
      describeWord(word("pre${^arr}post", "zsh"), { dialect: "zsh" }),
    ).toMatchObject({
      fields: { min: 0, max: null },
      knownSuffix: "",
    });
  });

  it("widens Zsh parameter operands containing braces regardless of operator", () => {
    // With x unset, neither operand yields a field, including the trim form
    // whose closing brace is a separate literal in the parser output.
    for (const source of ["${x#{a,b}}", '${x+{a,b}"p"}']) {
      expect(
        describeWord(word(source, "zsh"), { dialect: "zsh" }),
      ).toMatchObject({
        fields: { min: 0, max: null },
        knownSuffix: "",
        features: ["expansion", "brace"],
      });
    }
  });
});

describe("mksh nested braces", () => {
  const options = { dialect: "mksh", context: "command-argument" } as const;

  // mksh R59 prints one literal field for each of these forms.
  it.each([
    ["{{x,y}}", "{{x,y}}"],
    ["pre{{x,y}}post", "pre{{x,y}}post"],
    ["{x{a,b}}", "{x{a,b}}"],
    ["{{a,b}x}", "{{a,b}x}"],
    ["{{a,b}}{{c,d}}", "{{a,b}}{{c,d}}"],
    ["{{a,b}", "{{a,b}"],
    ['"{{x,y}}"', "{{x,y}}"],
    ["{'{x,y}'}", "{{x,y}}"],
    [String.raw`\{\{x,y\}\}`, "{{x,y}}"],
    [String.raw`{\{x\,y\}}`, "{{x,y}}"],
  ])("keeps %s as a single literal field", (source, text) => {
    const input = word(source, "mksh");
    const resolution = { static: true, text };
    expect(resolveWord(input, options)).toEqual(resolution);
    expect(describeWord(input, options)).toMatchObject({
      resolution,
      features: [],
      fields: { min: 1, max: 1 },
      knownPrefix: text,
      knownSuffix: text,
    });
  });

  // The listed counts are the fields observed in mksh R59 with braceexpand on.
  it.each([
    ["{a,{b,c}}", 3],
    ["{{a,b},c}", 3],
    ["{a,{b,{c,d}}}", 4],
    ["{a,{{b,c}}}", 2],
    ["{{x,y}}{a,b}", 2],
    ["{a,b}{{x,y}}", 2],
    [String.raw`\{{x,y}\}`, 2],
    [String.raw`{\{x,y\}}`, 2],
  ])("widens the field count for %s, observed as %i fields", (source) => {
    expect(describeWord(word(source, "mksh"), options)).toMatchObject({
      resolution: { static: false },
      fields: { min: 0, max: null },
      knownSuffix: "",
    });
  });

  // The quoted outer brace tokens leave an ordinary two-item list inside.
  it.each(["{a,b}", '"{"{x,y}"}"', '{a,"{b,c}"}'])(
    "keeps the exact two-field bound for the flat list %s",
    (source) => {
      expect(describeWord(word(source, "mksh"), options)).toMatchObject({
        resolution: { static: false, reason: "brace" },
        fields: { min: 2, max: 2 },
      });
    },
  );

  // mksh +o braceexpand prints one literal field, after quote removal.
  it.each([
    ["{{x,y}}", "{{x,y}}"],
    ["{a,{b,c}}", "{a,{b,c}}"],
    [String.raw`\{{x,y}\}`, "{{x,y}}"],
    ['"{"{x,y}"}"', "{{x,y}}"],
  ])("keeps %s literal when brace expansion is disabled", (source, text) => {
    expect(
      describeWord(word(source, "mksh"), { ...options, braceExpansion: false }),
    ).toMatchObject({
      resolution: { static: true, text },
      fields: { min: 1, max: 1 },
    });
  });
});

describe("Zsh irregular brace groups", () => {
  const options = { dialect: "zsh", context: "command-argument" } as const;

  // zsh -f leaves these unmatched forms literal. Other irregular forms
  // can expand, so the retained delimiters cannot establish a field count.
  it.each([
    "{{{a,b}",
    "pre{{{a,b}post",
    "{{{{a,b}}",
    "{{{a,b}{c,d}",
    "{{{a,{b,c}}",
    "{{a,{{b,c}",
    'x{{{a,"b"}',
    "'{'{{{a,b}",
  ])("widens %s, which can remain literal", (source) => {
    const input = word(source, "zsh");
    const resolution = { static: false, reason: "brace" };
    expect(resolveWord(input, options)).toEqual(resolution);
    expect(describeWord(input, options)).toMatchObject({
      resolution,
      fields: { min: 0, max: null },
      knownPrefix: "",
      knownSuffix: "",
      basename: { known: false },
    });
  });

  // zsh -f emits <a{{{c,d}> and <b{{{c,d}>. The generic brace tree sees
  // both apparent lists, so it cannot supply an exact count for the mix.
  it("widens the bound when a list expands before unmatched braces", () => {
    expect(describeWord(word("{a,b}{{{c,d}", "zsh"), options)).toMatchObject({
      resolution: { static: false, reason: "brace" },
      fields: { min: 0, max: null },
    });
  });

  // With a single unmatched opening, Zsh emits two fields. The balanced
  // form also expands, even though the generic tree retains both wrappers.
  it.each(["{{a,b}", "{{{a,b}}", "{{{a,b}}}", '"{"{{a,b}'])(
    "widens the expandable form %s beyond its observed two fields",
    (source) => {
      expect(describeWord(word(source, "zsh"), options)).toMatchObject({
        resolution: { static: false, reason: "brace" },
        fields: { min: 0, max: null },
      });
    },
  );

  // zsh -f prints <{,{a> and <{,{b> for the first form. The sweep also
  // found an inner range followed by a list that produced six fields.
  it.each([
    ["{,{{a,b}", 2],
    ["p{,{{a..c}{a,}/post", 6],
    ["pre,{a,b}post", 2],
    ["pre}post", 1],
  ])("widens %s, observed as %i fields", (source) => {
    expect(describeWord(word(source, "zsh"), options)).toMatchObject({
      resolution: { static: false, reason: "brace" },
      fields: { min: 0, max: null },
      knownPrefix: "",
      knownSuffix: "",
      basename: { known: false },
    });
  });

  it.each([
    ["{a,{b,c}}", 3],
    ["p{a,b}{c,d}q", 4],
  ])("keeps the clean list %s at exactly %i fields", (source, count) => {
    expect(describeWord(word(source, "zsh"), options).fields).toEqual({
      min: count,
      max: count,
    });
  });
});

describe("line continuations immediately after a dollar", () => {
  // sh-ast 0.14.0 joins a backslash-LF after a dollar before deciding what
  // the dollar starts (sh-ast#129), so these words get the same facts as the
  // spelling without the continuation. The guard remains for the parser's
  // residual shape, a literal dollar spanning the continuation, which Zsh
  // still produces inside parameter operands (sh-ast#125).
  const continuation = "\\\n";
  const unsupported = { static: false, reason: "unsupported" } as const;
  const dialects = ["bash", "posix", "zsh", "mksh"] as const;
  const nonZsh = ["bash", "posix", "mksh"] as const;

  function joined(source: string): string {
    return source.replaceAll(continuation, "");
  }

  function expectSameAsJoined(source: string, dialect: Dialect) {
    const options = { dialect, context: "command-argument" } as const;
    const facts = describeWord(word(source, dialect), options);
    expect(facts.features).not.toContain("unsupported");
    expect(facts).toEqual(describeWord(word(joined(source), dialect), options));
    expect(resolveWord(word(source, dialect), options)).toEqual(
      resolveWord(word(joined(source), dialect), options),
    );
  }

  function expectUnsupported(source: string, dialect: Dialect) {
    const options = { dialect, context: "command-argument" } as const;
    const input = word(source, dialect);
    expect(resolveWord(input, options)).toEqual(unsupported);
    expect(describeWord(input, options)).toMatchObject({
      resolution: unsupported,
      features: ["unsupported"],
      fields: { min: 0, max: null },
      knownPrefix: "",
      knownSuffix: "",
      basename: { known: false },
    });
  }

  it.each(dialects)("joins the continued braced parameter in %s", (dialect) => {
    // With a unset, the four shells print <px> for the unquoted word.
    const source = `p$${continuation}{a:-x}`;
    expectSameAsJoined(source, dialect);
    expectSameAsJoined(`p$${continuation.repeat(2)}{a:-x}`, dialect);
  });

  it.each(nonZsh)(
    "joins the continued braced parameter in double quotes in %s",
    (dialect) => {
      expectSameAsJoined(`"p$${continuation}{a:-x}"`, dialect);
    },
  );

  it("keeps the Zsh double-quoted dollar-brace spelling as text", () => {
    // In double quotes, zsh -f consumes the continued dollar and prints <p{a:-x}>.
    expect(
      resolveWord(word(`"p$${continuation}{a:-x}"`, "zsh"), {
        dialect: "zsh",
        context: "command-argument",
      }),
    ).toEqual({ static: true, text: "p{a:-x}" });
  });

  it.each(nonZsh)(
    "joins continued dollars in parameter operands in %s",
    (dialect) => {
      // With x unset and positional arguments A B C, each shell gives three fields.
      for (const lines of [continuation, continuation.repeat(2)]) {
        expectSameAsJoined('"${x:-$' + lines + '@}"', dialect);
      }
      // With a and b unset, these shells give <px>.
      expectSameAsJoined('"${a:-p$' + continuation + '{b:-x}}"', dialect);
      for (const operator of [":+", ":=", ":?"]) {
        expectSameAsJoined(
          '"${x' + operator + "p$" + continuation + '{b:-x}}"',
          dialect,
        );
      }
      // With a previous status of zero, both remove just the 0 from 0tail or tail0.
      for (const operator of ["#", "%"]) {
        expectSameAsJoined(
          '"${x' + operator + "$" + continuation + '?}"',
          dialect,
        );
      }
    },
  );

  it("withholds Zsh parameter operands whose continued dollar stays literal", () => {
    // The parser still keeps `$` as text here (sh-ast#125). With x unset and
    // positional arguments A B C, zsh -f gives three fields; with a and b
    // unset it gives <p{b:-x}>.
    for (const lines of [continuation, continuation.repeat(2)]) {
      expectUnsupported('"${x:-$' + lines + '@}"', "zsh");
    }
    expectUnsupported('"${a:-p$' + continuation + '{b:-x}}"', "zsh");
    for (const operator of [":+", ":=", ":?"]) {
      expectUnsupported(
        '"${x' + operator + "p$" + continuation + '{b:-x}}"',
        "zsh",
      );
    }
    for (const operator of ["#", "%"]) {
      expectUnsupported('"${x' + operator + "$" + continuation + '?}"', "zsh");
    }
  });

  it.each(["bash", "mksh"] as const)(
    "joins continued dollars in replacement operands and slice offsets in %s",
    (dialect) => {
      // With x=a, the new text is px. With x=px, the pattern matches and gives hit.
      expectSameAsJoined('"${x/a/p$' + continuation + '{b:-x}}"', dialect);
      expectSameAsJoined('"${x/p$' + continuation + '{b:-x}/hit}"', dialect);
      // With x=abcd and i unset, the slice gives bc.
      expectSameAsJoined('"${x:$' + continuation + '{i:-1}:2}"', dialect);
    },
  );

  it("joins continued dollars in a slice length and an array subscript", () => {
    // In Bash, x=abcd and arr[0]=2 give bc; with arr[0]=hit, indexing gives hit.
    expectSameAsJoined('"${x:1:${arr["$' + continuation + '?"]}}"', "bash");
    expectSameAsJoined('"${arr["$' + continuation + '?"]}"', "bash");
  });

  it("carries joined parameter operands through inventory and argv0", () => {
    // With x and b unset and a function named px, Bash calls px with OK.
    const site = (source: string) =>
      enumerateCommands(parseSync(source, { Variant: LangBash }), {
        dialect: "bash",
      }).commands[0];
    const continued = site('"${x:-p$' + continuation + '{b:-x}}" OK');
    const plain = site('"${x:-p${b:-x}}" OK');
    expect(continued.argvFacts?.[0]?.features).not.toContain("unsupported");
    expect(continued.argvFacts?.[0]).toEqual(plain.argvFacts?.[0]);
    expect(resolveArgv0(continued).effective).toEqual(
      resolveArgv0(plain).effective,
    );
  });

  it.each(dialects)(
    "keeps ordinary operand continuations supported in %s",
    (dialect) => {
      // With x unset, the shell removes the continuation and gives one field, px.
      const input = word('"${x:-p' + continuation + 'x}"', dialect);
      const facts = describeWord(input, {
        dialect,
        context: "command-argument",
      });
      expect(facts.resolution).toEqual({ static: false, reason: "expansion" });
      expect(facts.features).not.toContain("unsupported");
    },
  );

  it("checks a continued dollar in a substitution at its own command site", () => {
    // Given A B C, the inner printf receives three fields and the outer word is ABC.
    const [outer, inner] = enumerateCommands(
      parseSync("cmd \"${x:-$(printf '%s' \"${y:-$" + continuation + '@}")}"', {
        Variant: LangBash,
      }),
      { dialect: "bash" },
    ).commands;
    expect(outer.argvFacts?.[1]?.features).toEqual(["expansion"]);
    expect(inner.argvFacts?.[2]?.features).not.toContain("unsupported");
    expect(inner.argvFacts?.[2]).toEqual(
      describeWord(word('"${y:-$@}"', "bash"), {
        dialect: "bash",
        context: "command-argument",
      }),
    );
  });

  it("joins a continued dollar before a Bash case-modification comma", () => {
    // Bash prints one field, <p>, with a unset: ${a,b} is case modification.
    expectSameAsJoined(`p$${continuation}{a,b}`, "bash");
  });

  it.each(["bash", "mksh"] as const)(
    "joins the continued quoted command name in %s",
    (dialect) => {
      // Both shells run printf and print OK.
      const site = (source: string) =>
        enumerateCommands(parseSync(source, { Variant: variants[dialect] }), {
          dialect,
        }).commands[0];
      const continued = site(`p$${continuation}"rintf" '%s\\n' OK`);
      const plain = site(`p$"rintf" '%s\\n' OK`);
      expect(continued.argvFacts?.[0]).toEqual(plain.argvFacts?.[0]);
      expect(resolveArgv0(continued).effective).toEqual(
        resolveArgv0(plain).effective,
      );
    },
  );

  it("follows Zsh after two continuations before a parenthesis (sh-ast#133)", () => {
    // zsh -f joins only one continuation before `(`. `set -- $\<LF>\<LF>((1+2))`
    // reports "command not found: 1+2", and `f p/$\<LF>\<LF>()/end` defines
    // functions f and p/$ with body /end, so f is never called.
    const twice = continuation.repeat(2);
    const sites = (source: string) =>
      enumerateCommands(parseSync(source, { Variant: variants.zsh }), {
        dialect: "zsh",
      }).commands.map((site) =>
        site.argvFacts?.map((facts) => facts.resolution),
      );
    expect(sites(`set -- $${twice}((1+2))`)).toEqual([
      [
        { static: true, text: "set" },
        { static: true, text: "--" },
        { static: false, reason: "expansion" },
      ],
      [{ static: true, text: "1+2" }],
    ]);
    expect(sites(`f p/$${twice}()/end`)).toEqual([
      [{ static: true, text: "/end" }],
    ]);
    // One continuation, Zsh brackets, and the other shells keep joined facts.
    expectSameAsJoined(`p/$${continuation}((1+2))x/end`, "zsh");
    expectSameAsJoined(`p/$${continuation}(date)x/end`, "zsh");
    expectSameAsJoined(`x$${twice}[1+2]`, "zsh");
    for (const dialect of nonZsh) {
      expectSameAsJoined(`p/$${twice}((1+2))x/end`, dialect);
      expectSameAsJoined(`p/$${twice}(date)x/end`, dialect);
    }
  });

  it("joins the continued Zsh tilde parameter", () => {
    // zsh -f prints <p/x> with root unset.
    expectSameAsJoined(`p$${continuation}~root/x`, "zsh");
  });

  it("keeps an escaped dollar literal beside a continuation", () => {
    const options = { dialect: "bash", context: "command-argument" } as const;
    expect(
      resolveWord(word(`p\\$${continuation}tail`, "bash"), options),
    ).toEqual({
      static: true,
      text: "p$tail",
    });
  });

  it.each(dialects)(
    "joins a continued dollar before a short parameter in %s",
    (dialect) => {
      // With x=X and y unset, the shell gives pX in both positions.
      const expanded = `p$${continuation}x`;
      expectSameAsJoined(expanded, dialect);
      if (dialect === "zsh") {
        // The parser keeps this operand's continued dollar as text (sh-ast#125).
        expectUnsupported('"${y:-' + expanded + '}"', dialect);
      } else {
        expectSameAsJoined('"${y:-' + expanded + '}"', dialect);
      }
      // A continuation in the name instead of after the dollar still expands xyz.
      const sameName = word(`"p$x${continuation}yz/end"`, dialect);
      const facts = describeWord(sameName, {
        dialect,
        context: "command-argument",
      });
      expect(facts.resolution).toEqual({ static: false, reason: "expansion" });
    },
  );
});

describe("quoted CRLF kept by the parser", () => {
  it.each(["bash", "posix", "zsh", "mksh"] as const)(
    "resolves quoted CR bytes exactly under explicit %s",
    (dialect) => {
      const options = { dialect, context: "command-argument" } as const;
      // Both quote forms preserve 61 0d 0a 62 in the shell. sh-ast 0.14.0
      // keeps the 0d in the literal value, so the text is exact.
      for (const [source, text] of [
        ["'a\r\nb'", "a\r\nb"],
        ['"a\r\nb"', "a\r\nb"],
        ['"\r\na"', "\r\na"],
        ["pre/'é\r\n𐐀'/tail", "pre/é\r\n𐐀/tail"],
      ] as const) {
        const input = word(source, dialect);
        expect(resolveWord(input, options)).toEqual({ static: true, text });
        expect(describeWord(input, options)).toMatchObject({
          resolution: { static: true, text },
          features: [],
          knownPrefix: text,
          knownSuffix: text,
        });
      }
      if (dialect !== "posix") {
        expect(resolveWord(word("$'a\r\nb'", dialect), options)).toEqual({
          static: true,
          text: "a\r\nb",
        });
      }
    },
  );

  it("keeps ordinary quoted LF, UTF-8, and a removed line continuation precise", () => {
    const options = { dialect: "bash", context: "command-argument" } as const;
    for (const [source, text] of [
      ["'é\n𐐀'", "é\n𐐀"],
      ['"a\nb"', "a\nb"],
      ['"a\nb\\\nc"', "a\nbc"],
      ['"a\nb\\\n"', "a\nb"],
      ['"\\\na\nb"', "a\nb"],
      ["'a\rb'", "a\rb"],
    ]) {
      expect(resolveWord(word(source, "bash"), options)).toEqual({
        static: true,
        text,
      });
    }
  });

  it("resolves a quoted command name that keeps its CR", () => {
    const [site] = enumerateCommands(parseSync("command -- 'a\r\nb'"), {
      dialect: "bash",
    }).commands;
    const exact = { static: true, text: "a\r\nb" } as const;
    expect(site.argvFacts?.[2]?.resolution).toEqual(exact);
    expect(resolveArgv0(site).effective).toEqual(exact);
  });
});

describe("Bash irregular brace structure", () => {
  const options = { dialect: "bash", context: "command-argument" } as const;

  // Bash 5.3.9 prints eight and three fields for the two review cases.
  // The additional probes produced the displayed counts despite literal or
  // unmatched delimiters outside the parser's recognized lists.
  it.each([
    ["{a},{a,b,c}}{a,b..c}𐐀", 8],
    ["{a}{a,},},", 3],
    ["pre{a,b}}post", 2],
    ["pre,{a,b}post", 2],
    ["pre{a}{b,c}post", 2],
    ["pre}post", 1],
  ])("widens %s, observed as %i fields", (source) => {
    expect(describeWord(word(source, "bash"), options)).toMatchObject({
      resolution: { static: false, reason: "brace" },
      fields: { min: 0, max: null },
      knownPrefix: "",
      knownSuffix: "",
      basename: { known: false },
    });
  });

  it.each([
    ["pre{a,b}{c,d}post", 4],
    ["{a,{b,c}}", 3],
    ['{a,"b,c"}', 2],
  ])("keeps %s at exactly %i fields", (source, count) => {
    expect(describeWord(word(source, "bash"), options).fields).toEqual({
      min: count,
      max: count,
    });
  });

  it.each(["one,two", "pre{a}post"])(
    "keeps the literal word %s static",
    (source) => {
      expect(describeWord(word(source, "bash"), options)).toMatchObject({
        resolution: { static: true, text: source },
        fields: { min: 1, max: 1 },
      });
    },
  );
});
