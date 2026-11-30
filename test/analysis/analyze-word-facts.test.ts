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
      fields: [1, 1],
      features: ["expansion"],
      suffix: "/foo",
      basename: "foo",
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
    { source: "$x", dialect: "zsh", fields: [0, 1], features: ["expansion"] },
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
    const options: ResolveWordOptions = {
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
      expect(facts.basename).toEqual({ known: true, text: "x" });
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

  it("uses the conservative assumptions when the dialect is omitted", () => {
    expect(describeWord(word("$x", "zsh")).fields).toEqual({
      min: 0,
      max: null,
    });
    expect(resolveWord(word("x(N)", "zsh"))).toEqual({
      static: false,
      reason: "glob",
    });
    expect(resolveWord(word("x(N)", "zsh"), { dialect: "bash" })).toEqual({
      static: true,
      text: "x(N)",
    });
    expect(describeWord(word("{a,b}", "posix")).fields).toEqual({
      min: 1,
      max: 2,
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
      expect(site.argv).toEqual(
        site.argvFacts.map((facts) => facts.resolution),
      );
      expect(site.argvFacts).toHaveLength(site.node.Args?.length ?? 0);
      expect(site.argv0).toBe(site.argvFacts[0].resolution);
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
    for (const options of [{}, { dialect: "zsh" }] as const) {
      const [site] = enumerateCommands(file, options).commands;
      expect(site.argvFacts[2]).toMatchObject({
        resolution: { static: false, reason: "expansion" },
        features: ["expansion"],
        basename: { known: false },
      });
      expect(resolveArgv0(site, options).effective).toEqual({
        static: false,
        reason: "expansion",
      });
    }
    for (const dialect of ["bash", "posix", "mksh"] as const) {
      const [site] = enumerateCommands(file, { dialect }).commands;
      expect(resolveArgv0(site, { dialect }).effective).toEqual({
        static: true,
        text: "=printf",
      });
    }
  });

  // Zsh 5.9 matched a1 and a2 for the first pattern and zero files under NULL_GLOB for the second.
  it.each(["a<1-3>", "no<1-3>"])("observes the numeric glob %s", (pattern) => {
    const input = word(pattern, "zsh");
    for (const options of [
      argument,
      { ...argument, dialect: "zsh" },
    ] as const) {
      expect(describeWord(input, options)).toMatchObject({
        resolution: { static: false, reason: "glob" },
        fields: { min: 0, max: null },
        basename: { known: false },
      });
    }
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
    expect(site.argvFacts.slice(1)).toMatchObject([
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
    expect(site.argvFacts.at(-1)).toMatchObject({
      resolution: { static: false, reason: "tilde" },
      fields: { min: 1, max: 1 },
    });
  });

  // Zsh 5.9 prints p:/home/probe/x; Bash, dash, and mksh print p:~/x.
  it("observes Zsh assignment tilde after a quoted colon", () => {
    const input = word('p":"~/x', "zsh", true);
    const context = { context: "assignment-value" } as const;
    expect(resolveWord(input, context)).toEqual({
      static: false,
      reason: "tilde",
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
      min: 1,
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
        "}",
      );
    }
  });

  // mksh R59 prints <abc>, Bash prints <abc/foo>, and Zsh preserves the NUL before /foo.
  it("withholds text past the possible mksh NUL truncation", () => {
    const input = word(String.raw`$'abc\u0000'/foo`, "mksh");
    for (const options of [
      argument,
      { ...argument, dialect: "mksh" },
    ] as const) {
      expect(describeWord(input, options)).toMatchObject({
        resolution: { static: false, reason: "unsupported" },
        fields: { min: 1, max: 1 },
        knownSuffix: "",
        basename: { known: false },
      });
    }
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
    "applies native ANSI-C escapes and keeps the omitted dialect conservative for %s",
    (source, bash, posix, zsh, mksh) => {
      const expected = { bash, posix, zsh, mksh };
      for (const dialect of ["bash", "posix", "zsh", "mksh"] as const) {
        expect(
          resolveWord(word(source, dialect), { ...argument, dialect }),
        ).toEqual({ static: true, text: expected[dialect] });
      }
      expect(resolveWord(word(source), argument)).toEqual({
        static: false,
        reason: "unsupported",
      });
    },
  );

  // A Bash 5.3.9 gettext catalog translating msg to $@ produces zero or two fields.
  it("accounts for expansion after Bash locale translation", () => {
    const input = word('$"msg"');
    for (const options of [
      argument,
      { ...argument, dialect: "bash" },
    ] as const) {
      expect(describeWord(input, options)).toMatchObject({
        resolution: { static: false, reason: "locale" },
        fields: { min: 0, max: null },
        knownPrefix: "",
        knownSuffix: "",
      });
    }
  });

  // Bash, Zsh and mksh print one scalar assignment value <{a,b}>.
  it.each(["bash", "mksh", "zsh"] as const)(
    "suppresses brace expansion in a %s scalar assignment",
    (dialect) => {
      const input = word("{a,b}", dialect, true);
      expect(resolveWord(input, { context: "assignment-value" })).toEqual({
        static: true,
        text: "{a,b}",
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
    const options: ResolveWordOptions = {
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
      static: false,
      reason: "unsupported",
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
