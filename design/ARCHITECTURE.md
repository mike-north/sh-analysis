# Architecture

`sh-analysis` is an independent consumer of the public `sh-ast` syntax API. It
interprets words, command sites and contexts, configured transparent wrappers,
and shell interpreter option observations. Parsing, validation, syntax records,
byte positions, traversal semantics and printing belong to the Go syntax
implementation (a maintained fork of mvdan/sh) and its TypeScript/WASM binding,
`sh-ast`. Consumers such as linters own source-coordinate projections,
diagnostics, policy and fixes.

The dependency direction is `sh-analysis` → `sh-ast`. There are no private
cross-package imports and no dependency from the syntax binding on this package.
Consumers import syntax types, constants and parser operations from `sh-ast`
and observations from `sh-analysis`; this package does not forward the syntax
package's API. The runtime dependency is `sh-ast ^0.11.0`, the first binding
release that exposes the public `splitBraces` operation used below.

## Observation meaning

`resolveWord` describes one exact literal string only when the known syntax and
stated context support that claim. Dynamic expansions, filesystem-dependent
patterns, locale translation, possible brace expansion and unsupported byte or
escape cases remain first-class nonstatic results. ANSI-C Unicode escapes claim
text only for non-NUL scalar values in a UTF-8 shell locale; isolated surrogate
escapes and two separate surrogate escapes remain unsupported rather than
fabricated Unicode text. Byte-oriented escapes support non-NUL ASCII only.
Non-ASCII byte runs conservatively remain unsupported, including runs that could
form UTF-8; no Latin-1 mapping or arbitrary-locale byte-string model is assumed.
A bare Word supplies neither dialect nor shell option state, so potential
expansion is a conservative observation rather than a claim about a particular
execution environment.

Command sites retain the caller's syntax node identities and argument indices.
Contexts describe how syntax reaches a command; they do not determine whether
execution will occur. Wrapper and interpreter defaults are deeply immutable,
documented assumptions that callers can replace. A resolved name does not prove
installation, runtime dispatch, successful execution, safety or permission.

Go owns brace recognition. Analysis calls public `splitBraces` on an isolated
copy and inspects whether the result contains a BraceExp. The operation's bool
is not itself an expansion fact. Caller syntax and positions stay unchanged.
Escape discrepancies are reported as unsupported rather than repaired with a
second brace grammar.

## Word facts

`describeWord(word, { dialect, ...options })` returns the corresponding
`resolveWord` result and distinct features in the order expansion, tilde, glob,
brace, locale, unsupported. Substitutions contribute a feature to their enclosing
word. Commands inside them have their own observations. Prefix and suffix refer
to the sole possible field after quote removal. A basename requires exactly one
field and either exact text or a fixed, nonempty component after the final slash.

### Assumptions

- The tree comes from the `sh-ast` parser for the selected dialect. The caller
  supplies the enclosing word context and any known expansion suppression.
- Facts hold for the text delivered by the parser. Input containing a raw
  carriage return anywhere is outside the word-facts model until the parser
  preserves it. This includes quotes, unquoted words, text mixed with
  expansions, and heredoc bodies. The existing byte-span check still reports
  `unsupported` when it detects missing quoted bytes. [sh-ast#127](https://github.com/mike-north/sh-ast/issues/127)
- The shell runs a non-interactive script with default options. Bash uses
  normal mode and its defaults for failglob and extglob, and may enable
  nullglob. Native Zsh means `zsh -f` defaults, with EXTENDED_GLOB,
  SH_WORD_SPLIT and GLOB_SUBST off. mksh and dash use their defaults.
- `command`, `builtin`, `export`, `readonly`, `local` and other declaration
  utilities refer to the shell's own builtins. Aliases and functions that
  shadow these builtins are outside the guarantees.
- The environment, variable values and types, and message catalogs are
  arbitrary within those shell settings. An unquoted Zsh variable can be an
  array. A Bash catalog can translate `$"msg"` to `$@`, including inside a
  brace list. Variables have no nameref, array-slice, or other attributes
  that change how a quoted scalar expands. An upper bound of null means unbounded.
- Since sh-ast 0.14.0 the parser joins a backslash-LF continuation after a
  dollar before choosing the expansion, so such words get the same facts as
  the joined spelling. [sh-ast#129](https://github.com/mike-north/sh-ast/issues/129)
  An explicit dialect still reports `unsupported` when syntax positions show
  the dollar left as literal text across the continuation, which Zsh
  parameter operands still produce. The check covers the word's parameter and
  arithmetic operands. Commands inside substitutions are checked at their own
  sites. [sh-ast#125](https://github.com/mike-north/sh-ast/issues/125)
- Zsh joins only one backslash-LF between a dollar and `(`; the parser joins
  every one. A Zsh word whose `$(` or `$((` content starts two or more lines
  after the dollar reports `unsupported`, conservatively including blank lines
  after the opener. Command inventory still follows the parser's tree for
  these words. [sh-ast#133](https://github.com/mike-north/sh-ast/issues/133)
- Bounds describe successful expansion. Callers can mark filename or brace
  expansion as suppressed. Other non-default option combinations, including
  Zsh EXTENDED_GLOB, and caller-built or mutated trees are outside the
  guarantees. A known zero-field word is still skipped by dialect-aware
  argv0 resolution.

Quoted list forms can produce zero or many fields. Ordinary quoted
expansions can retain a field. Bash `IFS` can split even unquoted arithmetic results.
Globs stay at zero to unbounded fields. `filenameGeneration: false` suppresses
pathname expansion and also suppresses braces in mksh. For heredoc bodies
and delimiters pass `braceExpansion: false` alongside it. Scalar assignment
values and POSIX mode suppress braces automatically in dialect-aware calls.

Bash and Zsh keep finite list counts when the brace pass identifies balanced lists
without leftover punctuation that can change their boundaries. Unmatched
braces, unquoted commas outside groups in brace words, and retained groups
mixed with or nested inside recognized lists yield a zero-to-unbounded field
count and withhold literal edges. For example, native Zsh expands the inner
list in `{,{{a,b}` despite the unmatched openings. Quoted punctuation stays literal.

mksh leaves an inner brace list literal when its enclosing group stays
literal, as in `{{x,y}}`. Analysis uses the retained delimiters in the brace
operation's output to recognize that case. Nested forms that can expand, such
as `{a,{b,c}}`, have a zero-to-unbounded field count. A flat list can still
have a finite bound.

mksh ANSI-C NUL can truncate text following the quote.

Inventory uses the effective shell utility to observe assignment-shaped
operands (`NAME=`, `NAME+=`, and `NAME[...]=`). It recognizes `export`,
`readonly`, `local`, `typeset`, `declare`, and `integer` where available in
the dialect, including calls reached through `command` and `builtin`. It
accounts for wrapper forms such as dash's `command -p`. An unresolved utility
can put its operands in either context. Inventory combines the field bounds and expansion features and
only keeps exact text or literal edges shared by both outcomes. A standalone
`describeWord` call uses the supplied word context.

Bash conservatively allows assignment tilde after an equals sign in an
unquoted literal whenever a literal opening bracket precedes it, including
incomplete and escaped brackets. mksh deliberately widens every word with
an equals sign in an unquoted literal. Its text is nonstatic, tilde is
possible, and no suffix is guaranteed after that boundary. In possible
declaration context, any operand containing an equals sign has a field
bound of zero to unbounded unless all its parts are quoted literal text.
This covers both scalar declaration expansion and ordinary expansion.

Zsh deliberately uses a zero field minimum for any parameter expansion,
including RC expansion (`${^...}`), even with surrounding literal text. A known
prefix can stop at the first expansion and there is no guaranteed suffix
beyond it. Braces anywhere in a parameter operand also make the upper bound
unbounded. After the Zsh precommand modifiers `noglob`, `nocorrect`, `-`,
`exec`, `command`, and `builtin`, the field minimum is zero, only edges
before an expansion are guaranteed, and declaration operands use the two
expansion contexts above. Zsh declaration names include names assembled
from quoted literal parts. An active dollar followed by non-ASCII text or a
represented parameter followed by a literal starting with a non-ASCII letter
yields unsupported resolution, unbounded fields, and no basename. See
[sh-ast#126](https://github.com/mike-north/sh-ast/issues/126).

The existing dialect-free `resolveWord`, inventory and argv0 path preserve
their historical results. Dialect-specific word facts require an explicit
dialect. Inventory stores that dialect on each site, and argv0 follows it
unless a caller supplies an override.

## Command inventory

`enumerateCommands(root, options?)` returns a `CommandInventory`:

```ts
const inventory = enumerateCommands(file, { dialect: "bash" });
for (const site of inventory.commands) {
  // site.argvFacts and site.argv share the original argument indices.
}
for (const uncertainty of inventory.uncertainties) {
  // The consumer decides how incomplete interpretation affects its own policy.
}
```

The only uncertainty reason today is `opaque-zsh-subscript`. It retains the
original `FlagsArithm` node and its surrounding command context. Detection
follows the Go parser's raw-pattern representation (a literal-only Word), never a
second Zsh grammar or a scan of raw strings for command-looking text. Explicitly
represented expansion and arithmetic children continue to be traversed. A command
list alone is not evidence that opaque syntax cannot run further commands.

## Wrapper and interpreter assumptions

Wrapper tables use `assignmentOperands: 'shell-identifier' | 'env' | 'sudo'` to
declare how a wrapper's `NAME=value` operands are recognized. There is no
boolean shorthand: a table that still supplies the removed
`skipAssignmentOperands` field is rejected with
`ShAnalyzeInvalidWrapperSpecError` before any matching, as are malformed tables.

Wrapper resolution assumes that wrapper names keep their usual meaning.
Functions and aliases that shadow a wrapper, such as `env() { :; }`, are not
detected. Each wrapper declares how it looks up its command. An external utility
or Bash `exec` looks for an executable, so shell builtins are not followed after
it. Zsh precommand modifiers apply only with the Zsh dialect.

A wrapper option's separate operand must supply exactly one argument. An
operand such as `"$@"` or an unquoted parameter ends the chain, since the next
word could be the operand. Without a dialect, Bash field bounds decide this.
`builtin name` resolves to the name without checking that such a builtin exists.
Option values are not validated, except `timeout`'s duration.

`resolveArgv0`'s `effective` result currently combines two questions: which
executable word a wrapper chain reaches, and whether that executable runs a
program embedded in its arguments. See
[INTERPRETER-OBSERVATIONS-PROPOSAL.md](INTERPRETER-OBSERVATIONS-PROPOSAL.md)
before extending that model. Static text alone does not establish execution
completeness.

## Errors

Analysis-owned configuration and resource refusals derive from `ShAnalysisError`.
They do not derive from binding or parser errors. `ShAnalyzeResourceError`
identifies observed host stack exhaustion at `brace-observation-copy`, preserving
the original `RangeError` as the standard cause. This copy boundary has no fixed
syntax-depth policy; unrelated copy errors and binding failures propagate
unchanged. Enumeration's `ShAnalyzeMaxDepthError` separately describes its fixed
command-structure budget. A refusal never returns a silently truncated
observation or inventory; the consumer decides how to respond.

## Release and validation

Publication happens only when a Changesets "Version Packages" pull request is
merged to `main`, using npm trusted publishing registered against the
`release.yml` workflow with no GitHub environment. The workflow selects a mode
with read-only access, then either opens the version pull request or publishes;
only the publish job can mint the OIDC token, and it also pushes a git tag and
creates a GitHub Release for each published package. Placeholder and non-0.x
versions are rejected. Pull requests never publish. Node 22 is the development
runtime; Node 24 with npm 11.21.1 is the publishing runtime.

Behavior tests assert outcomes derived from the shell manuals and from a real
shell (Bash 5.3 under `LC_ALL=C.UTF-8` for escape decoding), not implementation
snapshots. Boundary tests cover independent errors, source identity and
nonmutation. Packaged smoke and declaration tests exercise the exported package
surface from a real packed install in a fresh process.
