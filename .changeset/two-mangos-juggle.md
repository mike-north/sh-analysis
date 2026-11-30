---
"sh-analysis": minor
---

Expose `describeWord` and per-argument word facts with field bounds, literal edges, basename, and dialect-aware expansion rules.

Correct dialect-specific tilde expansion, Zsh array ranges and brace operands, mksh ANSI-C NUL truncation, Bash translation field bounds, and field counts for empty unquoted words. Use `braceExpansion: false` to suppress braces for heredoc delimiters and bodies. Scalar assignment values suppress braces automatically.

### Behaviour changes when dialect is omitted

- A leading unquoted Zsh equals form such as `=printf` can report `expansion`. Zsh numeric ranges such as `a<1-3>` can report `glob`.
- A tilde after a quoted colon in an assignment value can report `tilde` under Zsh rules.
- ANSI-C escapes with different results across shells can report `unsupported`. Examples include `\cA`, `\C-A`, mksh's longer `\x041` and unknown escapes such as `\q`.
- A dangling unquoted backslash can report `unsupported`.
- Scalar assignment values and words observed with `braceExpansion: false` keep literal braces instead of reporting brace expansion.
