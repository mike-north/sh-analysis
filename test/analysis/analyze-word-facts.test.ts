/** Field and text expectations are derived from real shell expansion, with POSIX exercised by dash. */
import {
  LangBash,
  LangMirBSDKorn,
  LangPOSIX,
  LangZsh,
  parseSync,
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
      fields: [1, 1],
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
        dialect === "bash"
          ? { static: false, reason: "tilde" }
          : { static: true, text: "ARG=~/x" },
      );
      expect(facts.fields).toEqual({ min: 1, max: 1 });
      expect(facts.knownPrefix).toBe(dialect === "bash" ? "ARG=" : "ARG=~/x");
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
