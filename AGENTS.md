# AGENTS.md

Guidance for automated agents working on model-match.

- Domain terms: `GLOSSARY.md`. Use the glossary names; avoid the terms listed under _Avoid_.
- Decisions: `docs/adr/README.md`. Superseded ADRs are kept; do not edit an accepted ADR, write a new one that supersedes it.
- Destination spec: `docs/specs/cross-backend-routing.md`.
- Issue tracker: `docs/agents/issue-tracker.md` (Linear, Model Match project).
- Commit messages: Conventional Commits. First line imperative and at most 50 characters; then a blank line and at most three sentences.
- Commands: every CI step is a script in `ci/scripts/`. Run one with `nix develop .#ci -c bun ci/scripts/<x>.ts` (`install` first, then `lint`, `typecheck`, `test`, `node-smoke`, `package-smoke`, `flake-check`, `private-data`). Format with `nix fmt`.
- `tools/` holds the Classifier tools in Python; `nix flake check` runs their tests. See `tools/README.md`.
- The Router core also runs on Node: keep Bun APIs out of `packages/core/src`, and call each new core export in `packages/core/test/node-smoke.mjs`.
- Nix pins the tools (`flake.lock`); npm holds only libraries and types. Pin npm versions exactly, and keep `@types/bun` and the `biome.json` `$schema` on the versions the dev shell has.
- OpenCode makes its plugins run on its own Effect, so pin `effect` to the version it ships (4.1.0 in OpenCode 2.6.7).
- The `overrides` in the root `package.json` exist only for `@opencode/plugin`'s dev dependencies (`bun audit` findings); remove them when a newer `@opencode/plugin` no longer needs them.
- `packages/opencode/test` runs the built plugin in a real, isolated OpenCode. The Linux dev shells set `MODELMATCH_TEST_OPENCODE` to its binary; on macOS set it yourself, or those tests are skipped.
