# 0001: CI logic in TypeScript instead of Bash

Status: Accepted

## Context

CI logic in Bash is hard to test and easy to break. The repo already uses Bun and Nix, so CI logic can be typed and unit-tested with the same tools.

## Decision

- No Bash in CI. Logic lives in `ci/scripts/*.ts` (entry points, Bun Shell with `util.parseArgs`) and `ci/lib/*.ts` (pure, `bun test`ed, including an in-repo `gha.ts`).
- Each `run:` step is one line: `nix develop .#ci -c bun ci/scripts/<x>.ts`.
- Effect is opt-in for orchestration scripts such as release, pinned to an exact version.
- GitHub-native controls stay in YAML: `permissions: {}`, `id-token: write` only on publish, concurrency, matrices, environments.
- SHA-pinned third-party actions (including the Nix installer) are the only exception to the no-`curl | sh` rule.
- Untrusted context reaches scripts only through `env:` and is validated.
- Publish jobs never run repo build code; the npm trusted publisher is bound to the workflow filename.
- actionlint and zizmor run in CI.
- Workflows are hand-written YAML, not generated.

## Consequences

- CI logic is unit-tested with `bun test`.
- Workflow YAML stays small and reviewable.
