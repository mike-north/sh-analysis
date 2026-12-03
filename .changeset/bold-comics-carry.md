---
"sh-analysis": patch
---

Resolve the command wrapped by `env` or `sudo` when an assignment operand has a fixed scalar prefix and a double-quoted expansion that produces one field.

Preserve literal quote escapes and recognize quoted arithmetic and simple literal defaults with an explicit Bash dialect. Keep quoted parameters unresolved when a literal Bash nameref declaration points to an array `[@]`.
