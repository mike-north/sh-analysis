---
"sh-analysis": patch
---

Resolve the command wrapped by `env` or `sudo` when an assignment operand has a fixed scalar prefix and a double-quoted expansion that produces one field.

Limit quoted values to unescaped literal text, plain named parameters, and command substitutions. Preserve uncertainty for other quoted expansions and for named parameters when the analyzed tree may declare a nameref.
