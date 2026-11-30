---
"sh-analysis": minor
---

Expose `describeWord` and per-argument word facts with field bounds, literal edges, basename, and dialect-aware expansion rules. Word facts require an explicit dialect. Command inventory includes `argvFacts` and the dialect on each site when requested, and wrapper resolution follows that dialect. Dialect-free resolution retains its historical results.

Correct dialect-specific tilde expansion, Zsh array ranges and brace operands, mksh ANSI-C NUL truncation, Bash translation field bounds, and field counts for empty unquoted words. Use `braceExpansion: false` to suppress braces for heredoc delimiters and bodies. Scalar assignment values suppress braces automatically, as does disabling filename generation in mksh.

Account for list expansion in quoted parameter operands, possibly empty Zsh prefixes, and nested or escaped assignment subscripts. Handle Zsh ANSI-C control escapes and report unsupported byte sequences conservatively. Dash declaration operands account for repeated `command -p` flags and dynamic utility names.

Observe declaration operands across dialects and combine declaration and ordinary expansion facts when the utility is unresolved. Widen Bash and mksh bracket-shaped tilde operands and report unsupported Zsh Unicode parameters that the parser represents as literals.

Widen mksh words containing equals and Zsh words containing parameter expansions. Apply declaration observations through Zsh precommands and quote-removed names. Withhold text where a Zsh parameter literal may contain part of a Unicode name.

Distinguish literal mksh nested brace groups from nested forms that can expand, and widen field bounds for the latter.

Keep inactive Zsh lists after unmatched braces literal. Withhold explicit-dialect word text and edges when the parser's quote spans show that quoted CRLF bytes were lost.

Widen Bash field bounds for irregular brace words and document the parser limitation for raw carriage returns.

Apply the irregular-brace bounds to Zsh and withhold explicit-dialect facts when syntax positions expose a continued dollar anywhere in the word, including inside parameter operands. Document the variable-attribute assumption for quoted scalars.
