---
"sh-analysis": patch
---

Resolve the command wrapped by `env` or `sudo` when an assignment operand has a fixed scalar prefix and a double-quoted expansion that produces one field.

Recognize unescaped literal text and escaped dollars alongside plain named parameters and command substitutions. Preserve uncertainty for other quoted expansions. Wrapper resolution uses the same named-parameter field assumption as `describeWord`.
