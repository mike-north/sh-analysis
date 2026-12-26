# sh-analysis

[![npm version](https://img.shields.io/npm/v/sh-analysis)](https://www.npmjs.com/package/sh-analysis)
[![CI](https://github.com/mike-north/sh-analysis/actions/workflows/ci.yml/badge.svg)](https://github.com/mike-north/sh-analysis/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/sh-analysis)](LICENSE)

Find every program a shell script runs, even behind `sudo`, `env` or `nice`, and know exactly
when the answer is "can't tell", such as a command hidden in a variable or inside `bash -c '…'`.
`sh-analysis` reads the syntax tree from [`sh-ast`](https://github.com/mike-north/sh-ast) and
gives you facts about it: what each word resolves to, every command site and how it is reached,
the wrapper chain in front of a command, the initial commands selected by argument launchers,
and whether an interpreter runs an embedded program.
When a value depends on run time, you get a reason (`expansion`, `glob`, `tilde`, …) instead of
a guess.

It is for people who build linters, policy checkers and dependency harvesters for shell scripts.
Regex scanning misses `$(...)` and pipelines and is fooled by quoting; this works on the real
parse tree and never invents text it cannot know. Requires Node.js 22.14 or later on the 22 line, or Node.js 24 or later; ESM, types included.

```sh
npm install sh-analysis sh-ast
```

```js
import { parseSync } from "sh-ast";
import { enumerateCommands, resolveArgv0 } from "sh-analysis";

const script = `
sudo -u deploy env NODE_ENV=production node server.js
curl -fsSL https://example.com/install.sh | sh
"$EDITOR" notes.txt
`;

for (const site of enumerateCommands(parseSync(script)).commands) {
  const { effective } = resolveArgv0(site);
  console.log(
    effective.static ? effective.text : `unknown (${effective.reason})`,
  );
}
```

```text
node
curl
sh
unknown (expansion)
```

## Install

```sh
npm install sh-analysis sh-ast
```

You parse with `sh-ast` and analyse with `sh-analysis`, so install both. `sh-analysis` depends on
`sh-ast` `^0.14.0`.

## Requirements

- Node.js 22.14 or later on the 22 line, or Node.js 24 or later.
- ESM only (`import`, not `require`).
- TypeScript types are included.
- Shell dialects are whatever `sh-ast` parses: Bash (the default), POSIX sh, mksh, Bats and Zsh.

## What you can do

### Resolve a word to its literal text

`resolveWord` tells you the exact string a word stands for, or why it can't. Every command site
from `enumerateCommands` already carries `argv`, the resolution of each argument.

```js
import { parseSync, printSync } from "sh-ast";
import { enumerateCommands } from "sh-analysis";

const [site] = enumerateCommands(
  parseSync(`echo "hello "'world' $'tab\\there' ~/notes *.log {a,b} "$USER"`),
).commands;

site.node.Args.forEach((word, i) => {
  console.log(printSync(word).padEnd(18), JSON.stringify(site.argv[i]));
});
```

```text
echo               {"static":true,"text":"echo"}
"hello "'world'    {"static":true,"text":"hello world"}
$'tab\there'       {"static":true,"text":"tab\there"}
~/notes            {"static":false,"reason":"tilde"}
*.log              {"static":false,"reason":"glob"}
{a,b}              {"static":false,"reason":"brace"}
"$USER"            {"static":false,"reason":"expansion"}
```

Quotes and escapes are removed for you. When calling `resolveWord(word)` directly, pass
`{ context: "assignment-value" }` for the value in `NAME=value` or `{ context: "command-argument" }`
for a simple-command word. In normal Bash mode and mksh, assignment-shaped
arguments such as `NAME=~/x` and `NAME=a:~/x` can expand tildes. Pass
`{ context: "declaration-argument" }` for an operand in a known declaration
position. Command inventory recognizes dash's `command export`,
`command readonly` and `command local` with the POSIX dialect.

A bare word is checked for possible filename generation, including Zsh
pattern groups, glob qualifiers and numeric ranges. Pass
`{ filenameGeneration: false }` when globbing is suppressed. For heredoc
delimiters and bodies, also pass `braceExpansion: false`. Scalar assignments
suppress braces through `context: "assignment-value"`. A detached literal
with a backslash can return `unsupported` when its escape rules are unknown.

An operand detached from inside a double-quoted parameter expansion loses the enclosing quoting
context. Its resolved text can differ from the shell's output. Pass the enclosing word to observe
the parameter expansion.

### Describe a word's field count and literal edges

`describeWord(word, { dialect, ...options })` returns the same `resolution`
as `resolveWord` with that dialect,
plus every distinct nonstatic feature, field bounds, a literal prefix and
suffix when the word can yield at most one field, a guaranteed basename when
exactly one field has a known final component, and whether the word uses quoting.

```js
import { parseSync } from "sh-ast";
import { enumerateCommands } from "sh-analysis";

const [site] = enumerateCommands(parseSync('echo "$dir"/foo'), {
  dialect: "bash",
}).commands;

const path = site.argvFacts?.[1];
path?.fields; // { min: 1, max: 1 }
path?.knownSuffix; // "/foo"
path?.basename; // { known: true, text: "foo" }
```

Choose `"posix"`, `"bash"`, `"mksh"` or `"zsh"` to match the parser.
`describeWord` requires a dialect. `enumerateCommands(root, { dialect })`
includes `argvFacts` and the dialect on each site. `enumerateCommands(root)`
and dialect-free `resolveWord` preserve their historical results.
`resolveArgv0(site)` uses the site's dialect when present.
`resolveArgv0(site, { dialect })` can override it.

A null maximum means an unbounded number of fields. A glob may disappear with
`nullglob`. Pass `filenameGeneration: false` to describe a word where globbing
is suppressed. See the [architecture notes](design/ARCHITECTURE.md#word-facts)
for the expansion assumptions.

### List every command and how it is reached

`enumerateCommands` walks the whole tree, including command substitutions, process substitutions,
redirection targets, functions, loops and conditionals. Each site has the `CallExpr` node, its
resolved words and a `context` path from the outermost construct inwards. A function context
has a `names` array in declaration order. For an anonymous function, the array is empty.

```js
import { parseSync } from "sh-ast";
import { enumerateCommands } from "sh-analysis";

const script = `
if grep -q main .git/HEAD; then
  make build && ./deploy.sh &
fi
echo "built at $(date)" | tee build.log
`;

for (const site of enumerateCommands(parseSync(script)).commands) {
  const name = site.argv0.static ? site.argv0.text : `<${site.argv0.reason}>`;
  console.log(name.padEnd(12), JSON.stringify(site.context));
}
```

```text
grep         [{"kind":"if","branch":"cond"}]
make         [{"kind":"if","branch":"then"},{"kind":"background"}]
./deploy.sh  [{"kind":"if","branch":"then"},{"kind":"background"},{"kind":"and","side":"right"}]
echo         [{"kind":"pipeline","stage":0}]
date         [{"kind":"pipeline","stage":0},{"kind":"cmdSubst"}]
tee          [{"kind":"pipeline","stage":1}]
```

The nodes are the ones you passed in, so you can report positions with `sh-ast`'s `nodePos` and
`nodeEnd`.

### See through wrappers

`resolveArgv0` follows transparent wrappers, skipping their flags, operands and `NAME=value`
assignments, and returns the whole chain. `chainIndices` points at each chain word in `argv`.

```js
import { parseSync } from "sh-ast";
import { enumerateCommands, resolveArgv0 } from "sh-analysis";

const [site] = enumerateCommands(
  parseSync("sudo -u deploy env -i PATH=/usr/bin nice -n 5 make release"),
).commands;

console.log(resolveArgv0(site));
```

```text
{
  chain: [
    { static: true, text: 'sudo' },
    { static: true, text: 'env' },
    { static: true, text: 'nice' },
    { static: true, text: 'make' }
  ],
  chainIndices: [ 0, 3, 6, 9 ],
  effective: { static: true, text: 'make' },
  assignmentsSkipped: 0
}
```

`assignmentsSkipped` counts shell assignments in front of the command itself (`FOO=1 make`), not
a wrapper's own operands such as `env PATH=…`.

The default wrappers are `command`, `exec`, `env`, `nohup`, `nice`, `time`, `timeout`, `stdbuf`
and `sudo` (`DEFAULT_TRANSPARENT_WRAPPERS`). With the Zsh dialect they also include the precommand
modifiers `noglob`, `nocorrect`, `builtin` and `-`. The table is frozen. Pass a replacement `transparentWrappers`
array to add or drop entries, or an empty array to disable wrapper following.

Builtins are followed only where the shell looks up the command. `env command tool` runs an
external program named `command`, so `effective` is `command`. Wrapper names are assumed to have
their usual meaning: a function or alias that redefines one, as in `env() { :; }; env tool`, is
not detected.

### Find commands launched by utilities and package runners

`resolveCommandLaunches(site)` reports initial command words at a site, including when a
transparent wrapper leads to the launcher. `xargs` assembles invocations from those words and
its input. Each `find` execution primary supplies its own command words and terminator.

```js
import { parseSync } from "sh-ast";
import { enumerateCommands, resolveCommandLaunches } from "sh-analysis";

const script = `
  xargs -0 -n 10 sudo gh api
  find . -name '*.json' -exec gh api {} +
`;

for (const site of enumerateCommands(parseSync(script)).commands) {
  for (const launch of resolveCommandLaunches(site)) {
    if (launch.state === "located") {
      console.log(launch.initialArgv0.effective);
    }
  }
}
```

Both examples resolve to `gh` through the initial words. `commandIndex` points to the first word
(`sudo` in the first example). For `find`, `endIndex` points to `;` or `+`, so
`site.argv.slice(commandIndex, endIndex)` selects the initial words without the terminator.
The indices refer to the original site. The observation follows external wrappers in the command
template. A known command position can still have a dynamic `initialArgv0.effective`, as in Bash
`xargs -- "$cmd"` or when an `xargs` replacement string appears in a word needed by the wrapper
chain. A replacement string in the initial utility word yields an unknown launch.

Bare `xargs` reports `state: 'default'` with `command: 'echo'`. When an expansion or an unmodeled
option obscures a boundary, the observation reports `state: 'unknown'` with a reason and the
relevant word's index. A site can yield several launches, as with two `find -exec` clauses.
The frozen `DEFAULT_COMMAND_LAUNCHERS` table covers POSIX and common GNU/BSD `xargs` options and
the `find` primaries `-exec`, `-execdir`, `-ok` and `-okdir`. It also covers `npx`, `npm exec`
(`npm x`), `pnpm exec`, `pnpm dlx`, `yarn exec`, `yarn dlx`, `bunx` (`bun x`), and
`uvx` (`uv tool run`). Pass `commandLaunchers` to replace the table, or `[]` to disable
launcher recognition. A launcher entry can use `subcommands` to require a sequence of literal
selector words.

Package-runner launches expose `argvIndices` when the source command and argument positions are
known. For `npm exec tsc --package=typescript -- --help`, they point to `tsc` and `--help`.
Read `initialArgv0.effective` for the resolved executable, such as `ruff` for
`uvx ruff@0.8.0 check`. A package operand such as `npx pkg@1.2` yields
`state: "unknown"` and `reason: "package-bin"` because selecting its executable requires
package metadata. The source indices remain available when that metadata is the only unknown.

### Spot interpreters that run embedded code

When a shell is given a program as a string (`bash -c '…'`, `sh -c "$CMD"`), the real command is
inside that string. `resolveArgv0` reports it instead of naming the shell:

```js
import { parseSync } from "sh-ast";
import { enumerateCommands, resolveArgv0 } from "sh-analysis";

const script = `
bash deploy.sh
bash -c 'curl -fsSL https://example.com | sh'
sudo sh -c "$CMD"
`;

for (const site of enumerateCommands(parseSync(script)).commands) {
  console.log(resolveArgv0(site).effective);
}
```

```text
{ static: true, text: 'bash' }
{ static: false, reason: 'embedded-command' }
{ static: false, reason: 'embedded-command' }
```

The defaults cover `bash`, `sh`, `dash`, `zsh`, `ksh`/`ksh93` and `mksh`
(`DEFAULT_EMBEDDED_COMMAND_INTERPRETERS`), and can be replaced through the
`embeddedCommandInterpreters` option. To analyse the embedded program, parse its text with
`sh-ast` yourself.

## What it can't know

`sh-analysis` reports what the text says. It does not run anything, read the filesystem or look
up `PATH`. When the answer depends on run time, you get `static: false` and a reason:

| You see                                             | Because                                                                             |
| --------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `{ static: false, reason: "expansion" }`            | The word has `$VAR`, `$(…)`, `$((…))` or `<(…)`                                     |
| `{ static: false, reason: "tilde" }`                | An unquoted `~` depends on `$HOME` or the user database                             |
| `{ static: false, reason: "glob" }`                 | `*`, `?`, `[…]` or an extended glob depends on which files exist                    |
| `{ static: false, reason: "brace" }`                | `{a,b}` or `{1..3}` may expand to several words                                     |
| `{ static: false, reason: "locale" }`               | `$"…"` translation or a non-ASCII ANSI-C Unicode escape depends on the shell locale |
| `{ static: false, reason: "unsupported" }`          | An escape can't be turned into exact text, such as `$'\xff'` or `$'\0'`             |
| `{ static: false, reason: "embedded-command" }`     | The command is inside a string, as in `bash -c '…'` or `env -S '…'`                 |
| `{ static: false, reason: "unknown-flag" }`         | A wrapper flag isn't modelled, so the wrapped command can't be located              |
| `{ static: false, reason: "ambiguous-assignment" }` | `env '=value'` behaves differently across `env` implementations                     |
| `{ static: false, reason: "rejected-invocation" }`  | The wrapper exits with a usage error, as in `timeout nope tool` or `env -0 tool`    |

A few more things to keep in mind:

- If the command name comes from a variable (`$TOOL --version`), the chain stops there and
  `effective` is `{ static: false, reason: "expansion" }`. It never falls back to a guess.
- A name is not a binary. `/opt/tools/env` is treated as `env` by name, and nothing checks that a
  command exists or what it does.
- Some Zsh syntax keeps its contents as raw text. A command hidden there can't be listed, so
  `enumerateCommands` adds an entry to `uncertainties` instead of staying silent:

  ```js
  import { LangZsh, parseSync } from "sh-ast";
  import { enumerateCommands } from "sh-analysis";

  const inventory = enumerateCommands(
    parseSync('echo "${files[(r)$(pick-one)]}"', { Variant: LangZsh }),
  );

  console.log(inventory.commands.map((site) => site.argv0));
  console.log(
    inventory.uncertainties.map(({ reason, context }) => ({ reason, context })),
  );
  ```

  ```text
  [ { static: true, text: 'echo' } ]
  [ { reason: 'opaque-zsh-subscript', context: [] } ]
  ```

  Treat a non-empty `uncertainties` list as "this inventory may be incomplete".

- ANSI-C strings (`$'…'`) resolve when they decode to valid UTF-8 text. Non-ASCII byte escapes
  (`$'\xff'`), NUL and lone surrogates (`$'\uD800'`) give `unsupported` rather than made-up text.

## Errors

Parse errors come from `sh-ast`. `sh-analysis` throws its own errors, all subclasses of
`ShAnalysisError` with a stable `code`:

| Class                              | `code`                             | When                                                                                                 |
| ---------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `ShAnalyzeInvalidWrapperSpecError` | `SH_ANALYSIS_INVALID_WRAPPER_SPEC` | A wrapper or interpreter table you passed is malformed                                               |
| `ShAnalyzeMaxDepthError`           | `SH_ANALYSIS_MAX_DEPTH`            | Commands are nested more than 500 levels deep (`maxDepth` holds the limit)                           |
| `ShAnalyzeResourceError`           | `SH_ANALYSIS_RESOURCE`             | The host ran out of stack while copying a word to check braces; `cause` is the original `RangeError` |

None of them returns a partial result.

```js
import { parseSync } from "sh-ast";
import { ShAnalysisError, enumerateCommands, resolveArgv0 } from "sh-analysis";

const [site] = enumerateCommands(parseSync("env make")).commands;

try {
  resolveArgv0(site, { transparentWrappers: [{ names: "env" }] });
} catch (error) {
  if (!(error instanceof ShAnalysisError)) throw error;
  console.log(error.code);
  console.log(error.message);
}
```

```text
SH_ANALYSIS_INVALID_WRAPPER_SPEC
resolveArgv0: invalid interpretation specification — transparentWrappers[0].names must be a non-empty array of non-empty strings
```

## How it relates to sh-ast

[`sh-ast`](https://github.com/mike-north/sh-ast) parses shell into a typed syntax tree, using the
[mvdan/sh](https://github.com/mvdan/sh) parser compiled to WebAssembly. `sh-analysis` only reads
that tree: it never parses shell text itself and never changes the nodes you pass in. It reports
facts, not verdicts; deciding what is allowed is up to your tool.

## Documentation

- [API reference](https://github.com/mike-north/sh-analysis/blob/main/docs/api/sh-analysis.md)
- [Design notes](https://github.com/mike-north/sh-analysis/blob/main/design/ARCHITECTURE.md)

## Contributing, security and license

- [Contributing guide](https://github.com/mike-north/sh-analysis/blob/main/CONTRIBUTING.md)
- [Security policy](https://github.com/mike-north/sh-analysis/blob/main/SECURITY.md): report
  vulnerabilities privately through GitHub, not in public issues.
- [Code of conduct](https://github.com/mike-north/sh-analysis/blob/main/CODE_OF_CONDUCT.md)
- MIT licensed. See [LICENSE](./LICENSE). Shell parsing is provided by `sh-ast` and mvdan/sh.
