---
"sh-analysis": patch
---

Depend on sh-ast 0.14.0. Words with a backslash-newline right after `$` (for example `p$\<newline>{a:-x}`) now get the same facts as the joined spelling instead of `unsupported`, except Zsh parameter operands, which the parser still leaves literal, and Zsh `$(`/`$((` after two or more continuations, which zsh does not join (sh-ast#133). Quoted CRLF text now resolves with its carriage return, and a command substitution inside a Zsh flagged subscript such as `${a[(r)$(printf foo)]}` is enumerated as a command site.
