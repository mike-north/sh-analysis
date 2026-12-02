---
"sh-analysis": patch
---

Depend on sh-ast 0.15.0. The parser now follows zsh when two or more backslash-newlines separate `$` from `(` (sh-ast#133): the dollar stays literal and `(` starts a subshell or function-definition parentheses. The temporary Zsh guard that reported these words as `unsupported` is removed, so they get ordinary facts and the commands zsh actually runs are enumerated.
