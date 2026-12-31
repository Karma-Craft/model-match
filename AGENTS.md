# AGENTS.md

Guidance for automated agents working on model-match.

- Domain terms: `GLOSSARY.md`. Use the glossary names; avoid the terms listed under _Avoid_.
- Decisions: `docs/adr/README.md`. Superseded ADRs are kept; do not edit an accepted ADR, write a new one that supersedes it.
- Destination spec: `docs/specs/cross-backend-routing.md`.
- Issue tracker: `docs/agents/issue-tracker.md` (Linear, Model Match project).
- Commit messages: Conventional Commits. First line imperative and at most 50 characters; then a blank line and at most three sentences.
- Commands: every CI step is a script in `ci/scripts/`. Run one with `nix develop .#ci -c bun ci/scripts/<x>.ts` (`install` first, then `lint`, `typecheck`, `test`, `node-smoke`, `package-smoke`, `flake-check`, `private-data`, `audit`). Format with `nix fmt`.
- `tools/` holds the Classifier tools in Python; `nix flake check` runs their tests. See `tools/README.md`.
- The Router core also runs on Node: keep Bun APIs out of `packages/core/src`, and call each new core export in `packages/core/test/node-smoke.mjs`.
- Nix pins the tools (`flake.lock`); npm holds only libraries and types. Pin npm versions exactly, and keep `@types/bun` and the `biome.json` `$schema` on the versions the dev shell has.
- OpenCode makes its plugins run on its own Effect, so pin `effect` to the version it ships (4.1.0 in OpenCode 2.6.7).
- The `overrides` in the root `package.json` exist only for `bun audit` findings in dev dependencies: `glob`, `minimatch` and `tar` under `@opencode/plugin`, and `parse5` under `@opentui/solid`'s Babel preset. Remove each when a newer parent no longer needs it, and fix a vulnerable one by hand.
- Dependabot (`.github/dependabot.yml`) opens weekly update PRs: retitle one whose title is over 50 characters, and squash it. It does not refresh transitive packages, so refresh `bun.lock` periodically by hand.
- Before merging a `flake.lock` update, check that `@types/bun`, the `biome.json` `$schema`, `effect` and `@opencode/plugin` still match the dev shell.
- `ci/scripts/audit.ts` runs `bun audit` weekly and on PRs that change dependencies; it is not a required check.
- `packages/opencode/test` runs the built plugin in a real, isolated OpenCode. The Linux dev shells set `MODELMATCH_TEST_OPENCODE` to its binary; on macOS set it yourself, or those tests are skipped.
