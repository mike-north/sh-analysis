# Separate executable identity from embedded-program uncertainty

Accepted in [#32](https://github.com/mike-north/sh-analysis/issues/32).

## Executable provenance

`resolveArgv0` reports `executable` as the resolution of the command word reached
through the configured wrappers. `executableIndex` identifies its original argv
position. If wrapper traversal hits an undecidable boundary, the result retains
that failure and its source position. For example, `env -S 'bash -c x'` retains
`env` in the chain and reports the split-string boundary as unknown.

The compatibility fields `chain`, `chainIndices` and `effective` keep the legacy
selector marker. For `bash -c 'echo x'`, the executable is Bash, and the chain
ends with an `embedded-command` marker at the selector word.

## Embedded program

`embeddedProgram` describes the role of a program operand under the configured
interpreter grammar.

| State      | Guarantee                                                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `observed` | The model identifies the interpreter basename, the word selecting command mode and the selected program word.                                           |
| `absent`   | The executable matches no configured interpreter, or the modeled option path selects no command string.                                                 |
| `unknown`  | A wrapper or option path remains undecidable, for example because of an unmodeled flag, an expansion that changes argument roles, or a missing operand. |

Both indices address `CommandSite.argv` and its aligned syntax words. For
`env A=1 sh -ec 'echo x'`, the executable, selector and payload indices are
2, 3 and 4. Dialect-aware analysis can skip zero-field words while retaining
those original positions. `payloadFacts` uses the dialect of the resolution,
including an explicit override. Dialect-free consumers can read the word's
resolution from `site.argv[payloadIndex]`.

## Option grammar

The provided model describes common invocation spellings for Bash, POSIX
`sh`, dash, Zsh, ksh and mksh. It recognizes short clusters, separate and
attached option values, and option terminators. For Bash, `-co errexit`
selects command mode and consumes an option name before the program word.
For Zsh, `-oc` consumes the attached `c` as an option name. Option names
can change parsing, as with Zsh's `shoptionletters`. Known ambiguous paths
report `unknown`. Callers can replace the interpreter table for their environment.

The model describes operand roles under the selected option grammar.
Option validity, interpreter startup, runtime command lookup and execution
are outside that grammar. Parsing a program string belongs to the consumer
using `sh-ast`.

- [Bash Reference Manual, Invoking Bash](https://www.gnu.org/software/bash/manual/html_node/Invoking-Bash.html)
- [POSIX sh](https://pubs.opengroup.org/onlinepubs/9699919799/utilities/sh.html)
- [Zsh Invocation](https://zsh.sourceforge.io/Doc/Release/Invocation.html)
