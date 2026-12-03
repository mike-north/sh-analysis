/** Fixed-seed parser fixtures shared by the parity generator and test. */
import assert from "node:assert/strict";
import {
  LangBash,
  LangBats,
  LangMirBSDKorn,
  LangPOSIX,
  LangZsh,
  parseSync,
  walk,
} from "sh-ast";
import type { Word } from "sh-ast";
import type * as analysis from "sh-analysis";

export const PARITY_SEED = 0x03c0ffee;
const sh = String.raw;
const parameter = "${";
const terminalBackslash = "\\";
const continued = "a" + terminalBackslash.repeat(3) + "\nb";

export interface ScriptCase {
  readonly variant: number;
  readonly source: string;
  readonly emptyArgument?: number;
}

/** Each review spelling stays represented even when the generated corpus changes. */
const reviewCases: readonly ScriptCase[] = [
  {
    variant: LangBash,
    source: sh`command -- $'printf' '%s\n' OK
env -i A=~/x$'\q' /usr/bin/printf '%s\n' OK
env -i A=$'\q' /usr/bin/printf '%s\n' OK
env -- =x /usr/bin/printf '%s\n' OK
env - A=1 /usr/bin/printf '%s\n' OK
env -- - A=1 /usr/bin/printf '%s\n' OK
env -i - A=1 /usr/bin/printf '%s\n' OK
env A=1 - /usr/bin/printf '%s\n' OK
env - - /usr/bin/printf '%s\n' OK
env - -u HOME printenv
echo ${continued} "${continued}"
printf '%s\n' $'\cA' $'\C-A' $'\x041' $'\q' $'\u00e9' $'é' $'\xFF' $'\c@' $'\U00110000'
printf '%s\n' {a,$"msg"} $"hi $x" $"$@" "{a,b}" {a,{b,c}} {,} {1..3}
printf '%s\n' ~/bin/foo "$dir"/foo "$dir"foo $dir/foo "${parameter}HOME}/x/foo" ' 3' 00 tw\o
printf '%s\n' "$@" "${parameter}arr[@]}" "${parameter}@:2}" "${parameter}x:-$@}" $((123)) <(printf foo)
printf '%s\n' A[0]=~/x A[0]+=~/x A["k"]=~/x A[$i]=~/x
A={a,b} PATH=/foo:~/x
printf '%s\n' A[a[0]]=~/x A[foo\x]=~/x A[foo\]]=~/x "${parameter}x:+'$@'}" "${parameter}x:-'${parameter}arr[@]}'}"
printf '%s\n' "${parameter}x:-tw\o}" ${parameter}x:-a{b,c}d}/foo ${parameter}x:=x{a,b}}/foo`,
  },
  {
    variant: LangBash,
    source:
      "cat <<{,}\nmarker\n{,}\ncat <<'EOF'\n{a,b}\nEOF\ncat <<EOF\n~/a\\q\nEOF\n",
  },
  {
    variant: LangBash,
    source: 'set -- placeholder\nprintf \'%s <%s>\\n\' "$#" "$1"',
    emptyArgument: 2,
  },
  {
    variant: LangBash,
    source: "placeholder printf '%s\\n' OK",
    emptyArgument: 0,
  },
  {
    variant: LangPOSIX,
    source: sh`command -- $'printf' '%s\n' OK
command -p export ARG=~/x
command -- export A=*
command readonly ARG=~/x
command -pp export A=~/x
command "$cmd" A=~/x
set -- "${parameter}x:+'$@'}"
f() { command local ARG=~/x; }
env -i A=$'\q' /usr/bin/printf '%s\n' OK
set -- {a,b} A=* *.sh a[bc a["b"]
printf '%s\n' abc${terminalBackslash}`,
  },
  {
    variant: LangPOSIX,
    source: "cat <<EOF\n~/a\\q\nEOF\n",
  },
  {
    variant: LangZsh,
    source: sh`command -- =printf '%s\n' OK
command -- ""=printf '%s\n' OK
set -- a<1-3> no<1-3> x(N) test-(one|two) a# ""~ "$empty"~/x $'\Ca'/end $'\Ma'/end $'\C-'/end "${parameter}x:+'$@'}"
arr=(a b c)
set -- ${parameter}arr[1,3]} "${parameter}arr[1,3]}" "${parameter}(@)arr}" $arr/foo "$arr"/foo
A=p":"~/x B=p:""~/x C=p:=printf D=p:$x~/x E=p:$x=printf
set -- ${parameter}x:-{a,b}} ${parameter}x:-a{b,c}d}/foo ${parameter}x:=x{a,b}}/foo "${parameter}x:-{a,b}}"
printf '%s\n' $'\cA' $'\C-A' $'\q' $'\C'/foo $'\M'/foo ARG=~/x
printf '%s\n' abc${terminalBackslash}`,
  },
  {
    variant: LangMirBSDKorn,
    source: sh`f ARG=~/x ARG+=~/x A[0]=~/x A[0]+=~/x A["k"]=~/x A[$i]=~/x
set -f
set -- {a,b} $'abc\u0000'/foo $'\x041' $'\q'
A={a,b}
printf '%s\n' A[a[0]]=~/x A[foo\x]=~/x "${parameter}x:-'$@'}"
printf '%s\n' abc${terminalBackslash}`,
  },
  {
    variant: LangBats,
    source: sh`@test 'shell words' {
  run env A=~/x command -- bash -c 'printf "%s\n" OK'
}`,
  },
  { variant: LangBash, source: "printf '%s\\n' abc\\" },
];

/** These fragments have the same grammar across all five parser variants. */
const words = [
  "plain",
  sh`quoted\ word`,
  sh`'literal/*'`,
  sh`"head$dir/end"`,
  sh`"$@"`,
  sh`"$*"`,
  sh`${parameter}#x}`,
  sh`${parameter}a:-"fallback"}`,
  sh`"${parameter}a:-tw\o}"`,
  sh`$(printf 'a b')`,
  sh`$((123))`,
  "*.sh",
  'a["b"]',
  "a[bc",
  "{a,b}",
  "~user/foo",
  "A=~/x",
  "A+=a:~/x",
  sh`$'\cA\q'`,
  '$"msg"',
  "''",
];

const invocations = [
  "env -i A=~/x command -- printf",
  "env --unset=HOME A=1 printf",
  "env -u HOME -- A=1 printf",
  "env -- =value printf",
  "env -S 'printf %s'",
  "command -- printf",
  "command -v printf",
  "exec -a value printf",
  "sudo -u root A=1 -- printf",
  "sudo --unknown printf",
  "nohup env -i A=1 command -- printf",
  "timeout 2 env A=1 printf",
  "bash -c 'printf %s'",
];

const variants = [LangBash, LangBats, LangPOSIX, LangZsh, LangMirBSDKorn];
const contexts = [undefined, "command-argument", "assignment-value"] as const;
const filenameGeneration = [undefined, false, true] as const;
const parityOptions: readonly (analysis.ResolveWordOptions | undefined)[] = [
  undefined,
  ...contexts.flatMap((context) =>
    filenameGeneration.map((enabled) => ({
      ...(context !== undefined && { context }),
      ...(enabled !== undefined && { filenameGeneration: enabled }),
    })),
  ),
];

/** Xorshift32 gives a reproducible sequence independent of time and runtime entropy. */
export function parityCorpus(): readonly ScriptCase[] {
  let state = PARITY_SEED;
  function pick<T>(items: readonly T[]): T {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return items[(state >>> 0) % items.length];
  }

  return [
    ...reviewCases,
    ...variants.flatMap((variant) =>
      Array.from({ length: 20 }, () => ({
        variant,
        source: sh`VALUE=${pick(words)}; ${pick(invocations)} ${pick(words)} ${pick(words)}`,
      })),
    ),
  ];
}

/** The three exported operations exercised by this compatibility contract. */
export interface ParityAnalyzer {
  readonly resolveWord: typeof analysis.resolveWord;
  readonly enumerateCommands: typeof analysis.enumerateCommands;
  readonly resolveArgv0: (
    site: analysis.CommandSite,
  ) => Pick<
    analysis.Argv0Resolution,
    "chain" | "chainIndices" | "effective" | "assignmentsSkipped"
  >;
}

/** Capture the baseline fields over a single parse shared by all operations. */
export function observeParity(analyzer: ParityAnalyzer, script: ScriptCase) {
  const file = parseSync(script.source, { Variant: script.variant });
  if (script.emptyArgument !== undefined) {
    const call = file.Stmts?.[0]?.Cmd;
    assert.ok(call?.Type === "CallExpr");
    const literal = call.Args?.[script.emptyArgument]?.Parts?.[0];
    assert.ok(literal?.Type === "Lit");
    literal.Value = "";
  }

  const words: Word[] = [];
  walk(file, (node) => {
    if (node?.Type === "Word") words.push(node);
    return true;
  });
  const inventory = analyzer.enumerateCommands(file);
  return {
    words: words.map((word) =>
      parityOptions.map((options) => analyzer.resolveWord(word, options)),
    ),
    inventory,
    argv0: inventory.commands.map((site) => {
      const { chain, chainIndices, effective, assignmentsSkipped } =
        analyzer.resolveArgv0(site);
      return { chain, chainIndices, effective, assignmentsSkipped };
    }),
  };
}
