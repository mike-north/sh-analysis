---
"sh-analysis": minor
---

Report package-runner launches through `resolveCommandLaunches` with source argument indices and explicit uncertainty for package-selected executables.

Subcommand-based runners require literal launch selectors. The pnpm 12 grammars cover recursive aliases, workspace filters, and package options before or after `dlx`. The Bun package-runner grammar recognizes `--no-env-file` and other Bun 1.4 flags.

The npm grammar handles Boolean configuration flags alongside value-taking options, and the pnpm grammar accepts both bare and attached `--config.<key>` overrides.

The uv tool grammar distinguishes package requests from Python script operands.
