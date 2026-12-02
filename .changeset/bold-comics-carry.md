---
"sh-analysis": patch
---

Resolve the command wrapped by `env` or `sudo` when an assignment operand has a fixed scalar prefix and a double-quoted expansion that produces one field.

Preserve uncertainty when a Zsh pattern operator, a continued Zsh split modifier, or Bash locale translation can change the argument boundary. Recognize quoted Bash array-index joins and escaped braces in quoted parameter defaults as single-field values.
