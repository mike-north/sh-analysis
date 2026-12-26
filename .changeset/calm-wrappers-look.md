---
"sh-analysis": minor
---

Resolve wrappers to the command that actually runs.

- Follow `builtin`, `stdbuf`, the long forms of the modelled `sudo` options (`--user=root`, `--non-interactive`, `--preserve-env=HOME`), and, with the Zsh dialect, `noglob`, `nocorrect` and `-`.
- Follow builtin wrappers only where the shell looks up the command. `env command tool` and Bash `exec command tool` now resolve to `command`.
- Treat `--` or a flag after `timeout`'s duration as the command.
- Report the new reason `rejected-invocation` for `timeout nope tool`, `env -0 tool` and `stdbuf tool`, which run nothing.
- End the chain at an option operand that might not be exactly one argument, as in `exec -a "$@" tool` or `sudo -u $user tool`.

`WrapperSpec` gains `commandLookup`, `commandLookupByDialect`, `dialects`, `reservedWord`, `noOptions`, `optionalArgFlags`, `noCommandFlags`, `positionalOperandPattern`, `positionalOperandsEndOptions` and `requiresOption`. Custom entries that omit them keep their option grammar.
