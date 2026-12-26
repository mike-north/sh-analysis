# sh-analysis

## 0.6.0

### Minor Changes

- [#43](https://github.com/mike-north/sh-analysis/pull/43) [`6894ab5`](https://github.com/mike-north/sh-analysis/commit/6894ab5dad57e7a2c862d3218cfcd1fcbca53be7) Thanks [@mike-north](https://github.com/mike-north)! - Resolve wrappers to the command that actually runs.

  - Follow `builtin`, `stdbuf`, the long forms of the modelled `sudo` options (`--user=root`, `--non-interactive`, `--preserve-env=HOME`), and, with the Zsh dialect, `noglob`, `nocorrect` and `-`.
  - Follow builtin wrappers only where the shell looks up the command. `env command tool` and Bash `exec command tool` now resolve to `command`.
  - Treat `--` or a flag after `timeout`'s duration as the command.
  - Report the new reason `rejected-invocation` for `timeout nope tool`, `env -0 tool` and `stdbuf tool`, which run nothing.
  - End the chain at an option operand that might not be exactly one argument, as in `exec -a "$@" tool` or `sudo -u $user tool`.

  `WrapperSpec` gains `commandLookup`, `commandLookupByDialect`, `dialects`, `reservedWord`, `noOptions`, `optionalArgFlags`, `noCommandFlags`, `positionalOperandPattern`, `positionalOperandsEndOptions` and `requiresOption`. Custom entries that omit them keep their option grammar.

- [#40](https://github.com/mike-north/sh-analysis/pull/40) [`093571b`](https://github.com/mike-north/sh-analysis/commit/093571b2a257211495c822919baa5de8b0d42aa7) Thanks [@mike-north](https://github.com/mike-north)! - Report package-runner launches through `resolveCommandLaunches` with source argument indices and explicit uncertainty for package-selected executables.

  Subcommand-based runners require literal launch selectors. The pnpm 12 grammars cover recursive aliases, workspace filters, and package options before or after `dlx`. The Bun package-runner grammar recognizes `--no-env-file` and other Bun 1.4 flags.

  The npm grammar handles Boolean configuration flags alongside value-taking options, and the pnpm grammar accepts both bare and attached `--config.<key>` overrides.

  The uv tool grammar distinguishes package requests from Python script operands.

## 0.5.0

### Minor Changes

- [#35](https://github.com/mike-north/sh-analysis/pull/35) [`7b1be92`](https://github.com/mike-north/sh-analysis/commit/7b1be92c0ca2e1497b6ca4680579efe369fcaa55) Thanks [@mike-north-bot](https://github.com/mike-north-bot)! - Add `resolveCommandLaunches` to locate the initial commands launched by `xargs` and `find`, with source indices, wrapper resolution and explicit uncertainty.

### Patch Changes

- [#34](https://github.com/mike-north/sh-analysis/pull/34) [`91803d8`](https://github.com/mike-north/sh-analysis/commit/91803d8d233d4adc8e7c0461e02b59f931662dab) Thanks [@mike-north-bot](https://github.com/mike-north-bot)! - Resolve the command wrapped by `env` or `sudo` when an assignment operand has a fixed scalar prefix and a double-quoted expansion that produces one field.

  Preserve literal quote escapes and recognize quoted arithmetic and simple literal defaults with an explicit Bash dialect. Keep quoted parameters unresolved when a literal Bash nameref declaration points to an array `[@]`.

- [#28](https://github.com/mike-north/sh-analysis/pull/28) [`a58ea0a`](https://github.com/mike-north/sh-analysis/commit/a58ea0a7fd9085a406138948dce6fc7e42e82e14) Thanks [@mike-north](https://github.com/mike-north)! - Depend on sh-ast 0.14.0. Words with a backslash-newline right after `$` (for example `p$\<newline>{a:-x}`) now get the same facts as the joined spelling instead of `unsupported`, except Zsh parameter operands, which the parser still leaves literal, and Zsh `$(`/`$((` after two or more continuations, which zsh does not join (sh-ast#133). Quoted CRLF text now resolves with its carriage return, and a command substitution inside a Zsh flagged subscript such as `${a[(r)$(printf foo)]}` is enumerated as a command site.

## 0.4.0

### Minor Changes

- [#23](https://github.com/mike-north/sh-analysis/pull/23) [`f9c34f1`](https://github.com/mike-north/sh-analysis/commit/f9c34f1f718b852f51c5ffdfad87a6b7adbc2e6a) Thanks [@mike-north-bot](https://github.com/mike-north-bot)! - Add `WrapperSpec.loneDashEndsOptions` to model GNU `env -` and preserve that rule when callers copy or extend the default `env` spec. Remove backslash-newline continuations that follow escaped backslashes.

- [#26](https://github.com/mike-north/sh-analysis/pull/26) [`09a9535`](https://github.com/mike-north/sh-analysis/commit/09a9535db5f9b6da910a828f1594c23fa0f71d42) Thanks [@mike-north-bot](https://github.com/mike-north-bot)! - Expose `describeWord` and per-argument word facts with field bounds, literal edges, basename, and dialect-aware expansion rules. Word facts require an explicit dialect. Command inventory includes `argvFacts` and the dialect on each site when requested, and wrapper resolution follows that dialect. Dialect-free resolution retains its historical results.

  Correct dialect-specific tilde expansion, Zsh array ranges and brace operands, mksh ANSI-C NUL truncation, Bash translation field bounds, and field counts for empty unquoted words. Use `braceExpansion: false` to suppress braces for heredoc delimiters and bodies. Scalar assignment values suppress braces automatically, as does disabling filename generation in mksh.

  Account for list expansion in quoted parameter operands, possibly empty Zsh prefixes, and nested or escaped assignment subscripts. Handle Zsh ANSI-C control escapes and report unsupported byte sequences conservatively. Dash declaration operands account for repeated `command -p` flags and dynamic utility names.

  Observe declaration operands across dialects and combine declaration and ordinary expansion facts when the utility is unresolved. Widen Bash and mksh bracket-shaped tilde operands and report unsupported Zsh Unicode parameters that the parser represents as literals.

  Widen mksh words containing equals and Zsh words containing parameter expansions. Apply declaration observations through Zsh precommands and quote-removed names. Withhold text where a Zsh parameter literal may contain part of a Unicode name.

  Distinguish literal mksh nested brace groups from nested forms that can expand, and widen field bounds for the latter.

  Keep inactive Zsh lists after unmatched braces literal. Withhold explicit-dialect word text and edges when the parser's quote spans show that quoted CRLF bytes were lost.

  Widen Bash field bounds for irregular brace words and document the parser limitation for raw carriage returns.

  Apply the irregular-brace bounds to Zsh and withhold explicit-dialect facts when syntax positions expose a continued dollar anywhere in the word, including inside parameter operands. Document the variable-attribute assumption for quoted scalars.

### Patch Changes

- [#25](https://github.com/mike-north/sh-analysis/pull/25) [`031560e`](https://github.com/mike-north/sh-analysis/commit/031560e2dbb3d1405045cd4911b33c7463ad1a3b) Thanks [@mike-north](https://github.com/mike-north)! - Depend on sh-ast 0.13

## 0.3.0

### Minor Changes

- [#21](https://github.com/mike-north/sh-analysis/pull/21) [`596bda9`](https://github.com/mike-north/sh-analysis/commit/596bda9ed17189cce392b3bb58b95928297b78f3) Thanks [@mike-north-bot](https://github.com/mike-north-bot)! - Add `ResolveWordOptions.filenameGeneration` for words whose enclosing syntax suppresses filename generation.

- [#21](https://github.com/mike-north/sh-analysis/pull/21) [`f89241d`](https://github.com/mike-north/sh-analysis/commit/f89241d18f0c396c4999120f64488014b16c7dc8) Thanks [@mike-north-bot](https://github.com/mike-north-bot)! - **Breaking API change.** Function context frames expose `names` in place of `name`. Replace reads of `frame.name` with `frame.names`. Read the first entry when you expect a single declared name, or check every entry when matching a name. The array preserves declaration order and is empty for anonymous functions.

### Patch Changes

- [#21](https://github.com/mike-north/sh-analysis/pull/21) [`f89241d`](https://github.com/mike-north/sh-analysis/commit/f89241d18f0c396c4999120f64488014b16c7dc8) Thanks [@mike-north-bot](https://github.com/mike-north-bot)! - Include commands from case-arm subtrees, detect tilde expansion in assignment-shaped arguments, and report locale uncertainty for non-ASCII ANSI-C Unicode escapes.

  Honor Bash quoting within tilde prefixes in assignment-shaped command arguments. Report possible Zsh tilde expansion in assignment values after a backslash-escaped colon or before a quoted or escaped slash. Preserve wrapper command resolution when an assignment is known to occupy one field. Report glob uncertainty for possible Zsh pattern groups and qualifiers when filename generation is possible.

  Report uncertainty for detached word literals whose backslash escapes depend on their enclosing syntax. Pass `context` for a known command argument or assignment value to resolve its escapes. The `filenameGeneration` option controls only literal glob detection.

## 0.2.0

### Minor Changes

- [#17](https://github.com/mike-north/sh-analysis/pull/17) [`9db9ade`](https://github.com/mike-north/sh-analysis/commit/9db9ade8b9522abd57a0fbcc6f9902872842baa6) Thanks [@mike-north](https://github.com/mike-north)! - Analyze long arithmetic chains inside command arguments using sh-ast 0.12.

## 0.1.3

### Patch Changes

- [#13](https://github.com/mike-north/sh-analysis/pull/13) [`6e9ed64`](https://github.com/mike-north/sh-analysis/commit/6e9ed64de3e6c88ae4b55d7f3cedf724c2bd4d23) Thanks [@mike-north](https://github.com/mike-north)! - Analyse very long flat arithmetic expressions, test conditions and `elif` chains without exhausting the call stack. `enumerateCommands` previously threw a `RangeError` on an arithmetic expression, `[[ ... ]]` condition or subscript with several thousand terms; it now reports the commands and uncertainties inside it like any other, and the result and its order are unchanged.

## 0.1.2

### Patch Changes

- [#9](https://github.com/mike-north/sh-analysis/pull/9) [`ba16862`](https://github.com/mike-north/sh-analysis/commit/ba1686241e6be35ddefd4da9d1538daadd91c13c) Thanks [@mike-north](https://github.com/mike-north)! - Require Node.js 22.14 or later on the 22 line, or Node.js 24 or later.

## 0.1.1

### Patch Changes

- [#6](https://github.com/mike-north/sh-analysis/pull/6) [`faefaed`](https://github.com/mike-north/sh-analysis/commit/faefaedf2ae875c5040dc6f14e199ddf7c040106) Thanks [@mike-north](https://github.com/mike-north)! - Rewrite the README for users: what the package does, how to install it, a quickstart with real output, one section per task, and the limits of what it can know. Add package keywords, homepage and issue tracker links.

## 0.1.0

### Minor Changes

- Initial release. Facts about shell scripts from the [sh-ast](https://github.com/mike-north/sh-ast) syntax tree, with explicit uncertainty:
  - `resolveWord` resolves a word to its literal text, or reports why it cannot (`expansion`, `tilde`, `glob`, `brace`, `locale`, `unsupported`).
  - `enumerateCommands` lists every command site in a script, with its context and the uncertainty about whether it runs.
  - `resolveArgv0` sees through transparent wrappers (`sudo`, `env`, `nice`, ...) to the command that actually runs. `DEFAULT_TRANSPARENT_WRAPPERS` and `DEFAULT_EMBEDDED_COMMAND_INTERPRETERS` describe the built-in tables, which `WrapperSpec` and `EmbeddedCommandInterpreterSpec` let callers extend.
  - Failures are typed: `ShAnalysisError`, `ShAnalyzeMaxDepthError`, `ShAnalyzeResourceError` and `ShAnalyzeInvalidWrapperSpecError`.
