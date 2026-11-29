---
"sh-analysis": minor
---

Add `WrapperSpec.loneDashEndsOptions` to model GNU `env -` and preserve that rule when callers copy or extend the default `env` spec. Remove backslash-newline continuations that follow escaped backslashes.
