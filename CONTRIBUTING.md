# Contributing

Thanks for your interest in model-match. By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Contributions are licensed under the [MIT license](LICENSE).

Report a vulnerability as described in [SECURITY.md](SECURITY.md), never in public.

## Before you start

Start in [GitHub Discussions](https://github.com/Karma-Craft/model-match/discussions): ask questions and report bugs in Q&A, and propose changes in Ideas. For anything larger than a small fix, agree on the change there first.

Maintainers track the work in Linear ([how](docs/agents/issue-tracker.md)). GitHub Issues is not used.

Read these before you change behaviour:

- [`GLOSSARY.md`](GLOSSARY.md): use its terms, and avoid the ones it lists under _Avoid_.
- [`docs/specs/cross-backend-routing.md`](docs/specs/cross-backend-routing.md): the source of truth for every contract.
- [`docs/adr/`](docs/adr/README.md): past decisions. Don't edit an accepted ADR; write a new one that supersedes it.

## Setup

[Nix](https://nixos.org) with flakes provides every tool. Each CI step is a script in [`ci/scripts/`](ci/scripts):

```sh
nix develop .#ci -c bun ci/scripts/install.ts
nix develop .#ci -c bun ci/scripts/lint.ts
nix develop .#ci -c bun ci/scripts/typecheck.ts
nix develop .#ci -c bun ci/scripts/test.ts
nix develop .#ci -c bun ci/scripts/node-smoke.ts
nix develop .#ci -c bun ci/scripts/package-smoke.ts
nix develop .#ci -c bun ci/scripts/flake-check.ts
nix develop .#ci -c bun ci/scripts/audit.ts
nix fmt
```

`nix/options.gen.nix` types the Home Manager `settings` and is never edited by hand. After a change to the config schema, regenerate it:

```sh
nix develop -c sh -c 'bun build.ts && bun nix/generate-options.ts'
```

## Test policy

- Every change in behaviour comes with a test that fails without it. A bug fix includes a test that reproduces the bug.
- Every test runs under `bun test`.
- The Router core also runs on Node: keep Bun APIs out of `packages/core/src`, and call each new core export in `packages/core/test/node-smoke.mjs`.
- `packages/opencode/test` runs the built plugin in a real, isolated OpenCode. The Linux dev shells set `MODELMATCH_TEST_OPENCODE`; on macOS set it to an OpenCode binary yourself, or those tests are skipped.
- Tests use stubs and synthetic data only. They never call a real LLM provider.
- Never commit real prompts, labels, decision logs or secrets.

## Dependencies

- npm versions are pinned exactly.
- `effect` stays on the version that the supported OpenCode ships.
- `@types/bun` and the `biome.json` `$schema` stay on the versions the dev shell has.
- GitHub Actions are pinned to a full commit SHA, with the version in a comment.

## Pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org). The first line is imperative and at most 50 characters. A body, if any, follows a blank line and is at most three sentences.
- Fill in the pull request template.
- CI must pass.
