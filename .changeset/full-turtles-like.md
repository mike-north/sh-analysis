---
"sh-analysis": minor
---

Report package-runner launches through `resolveCommandLaunches` with source argument indices and explicit uncertainty for package-selected executables.

Subcommand-based runners require literal launch selectors. The pnpm 12 grammars cover recursive aliases, workspace filters, and package options before or after `dlx`. The Bun package-runner grammar recognizes `--no-env-file` and other Bun 1.4 flags.
