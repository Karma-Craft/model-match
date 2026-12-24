# Cross-backend routing: implementation tickets (draft)

Status: Draft. These tickets aren't filed yet. They implement [`cross-backend-routing.md`](cross-backend-routing.md), and ticket IDs here are local (`T1`...).

The order is tracer-bullet. The first end-to-end slice is **T6**: the OpenCode plugin routes a first prompt through the Classifier to a cloud Family, using the real config file. It lands after only T1-T5, and the remaining tickets widen it.

Critical path to the first slice: T1 → T2 → T3 → (T4, T5) → T6. The blocked-by edges on each ticket, also in the [summary table](#summary), are authoritative.

## Tickets

### T1: Scaffold the Bun workspaces and flake

- **Goal:** an empty monorepo that builds, tests and formats under Nix.
- **Acceptance:**
  - `packages/core`, `packages/opencode` and `packages/cli` exist as Bun workspaces, each with one passing `bun test`.
  - The flake exposes `devShells.default`, `devShells.ci`, `formatter`, `checks` and a placeholder `homeModules.default`.
  - The CI workflow runs lint, typecheck and tests on ubuntu and macOS, with every `run:` step written as `nix develop .#ci -c bun ci/scripts/<x>.ts` (ADR 0001).
  - Workflows have top-level `permissions: {}` and SHA-pinned actions. actionlint and zizmor run on every change.
- **Blocked by:** none.

### T2: Port the in-tree router into `packages/core`, renaming provider → Backend

- **Goal:** the pure domain and Effect services move into the core, with the glossary's vocabulary from the start. This is the MIT-109 item "rename provider to Backend in the router code and READMEs".
- **Acceptance:**
  - Domain (failure classification, effort, recovery, policy) and services (health, session pins, router) live in `packages/core`, with their tests passing.
  - No identifier, comment or README in `packages/` says "provider" for a Backend. "Provider" is used only for an agent's own provider ID, inside adapters.
  - The `Host` port has `listModels`, `effectiveModel`, `hasUserHistory`, `switchModel`, `notify`, `activeConnection`, `report` and `probe` (MIT-112).
  - `packages/core` has no import from any agent package, and a lint rule enforces it.
  - The tier direction is flipped so that 5 is the top (MIT-113).
- **Blocked by:** T1.

### T3: Config schema, loader and `config validate` core

- **Goal:** one Effect Schema for config.json, and a validator that every entry point shares.
- **Acceptance:**
  - The schema covers `routing`, `reserve`, `classifier`, `backends.<name>` (including families and failure kinds), `adapters.<agent>` (passed through) and SecretRef.
  - JSON Schema draft 2020-12 is generated from it with `Schema.toJsonSchemaDocument`.
  - The loader reads `$XDG_CONFIG_HOME/model-match/config.json`, with the `MODELMATCH_CONFIG` override.
  - Parsing is strict: an unknown key is an error, except `$schema` and unknown adapters (a warning). Errors name the field path.
  - Semantic rules from MIT-116 decision 7 are enforced, and each rule has a table test.
- **Blocked by:** T2.

### T4: Candidate resolution and the band × bias × pool rule

- **Goal:** the pure function that turns a Band, a Deliverable, a `bias` and a pool into a Candidate and an Effort.
- **Acceptance:**
  - Family `match` resolves to the newest release by MIT-116 resolution 7. Fixtures cover a named `version` group, digit runs, no digits and ties.
  - `balanced`, `prefer-local` and `best` follow the spec table. Prose routing, and the fall-through to Band routing when no prose Family is admitted, are implemented.
  - Efforts are clamped to the Family's supported subset, minus `disabledEfforts`. The Band → Effort default (open item 1) is decided and documented.
  - The rule has table tests plus fast-check property tests. One property: the result is never below the target Tier, except for `prefer-local`'s one-Tier local exception.
- **Blocked by:** T3.

### T5: Classifier client

- **Goal:** the d3 task questions over loopback, with today's rejection rules frozen.
- **Acceptance:**
  - The Band and Deliverable questions use the measured wording.
  - The client sends a bearer key from `classifier.key`, and enforces the `budgetMs` deadline across both questions.
  - It returns a choice, shares and a confidence per question.
  - It rejects a wrong classifier name, a choice outside the options, scores for the wrong options, and shares or confidence outside 0-1. A reply that omits shares or confidence is accepted.
  - Loopback fake-classifier tests cover every rejection and the timeout.
- **Blocked by:** T3.

### T6: OpenCode adapter tracer: alias, first-prompt Route, Fallback (first end-to-end slice)

- **Goal:** a user selects "Model Router", sends a prompt, and lands on a cloud Family chosen by Band.
- **Acceptance:**
  - The plugin loads config, adds one `<provider>/auto` alias in the first Backend of `alias.hosts` (no host failover yet), and pins the session on its first real prompt through `switchModel`.
  - Agent provider IDs and effort variant names come from `adapters.opencode`.
  - A Classifier failure routes to the Backing model (open item 2 decided).
  - An invalid config turns routing off with one Notice, and never breaks OpenCode.
  - An acceptance test against a stub provider and the fake classifier passes.
  - `packages/opencode` README uses Backend vocabulary.
- **Blocked by:** T4, T5.

### T7: CLI tracer: `resolve`, `backends`, `schema`, `config validate`

- **Goal:** the read-only CLI contract, end to end, before `doctor`.
- **Acceptance:**
  - `modelmatch` is built on `effect/cli`, with Effect 4.2.1 pinned exactly.
  - Every command emits the versioned envelope, with errors carrying `code`, `exit_code`, `retryable` and `hint`.
  - Exit codes are 0, 2 and 3 (1 arrives with `doctor`).
  - `resolveMode` follows the spec's order, and its markers (`AGENT`, `CLAUDECODE`, `CI`, `AI_AGENT`) are unit-tested.
  - `resolve` accepts `--band`, `--deliverable`, `--bias`, `--tier` and `--effort`, and returns `route`, `candidates[]` and `rejected[]`.
  - Golden and conformance tests cover JSON-only stdout and no ANSI codes in JSON.
- **Blocked by:** T4.

### T8: Health: Failure kinds, Down/Cooldown/Recovery, Failover, Divert, Notice

- **Goal:** auth-aware Failover across Backends, driven by data.
- **Acceptance:**
  - The default kinds (auth, quota, rate-limit, overloaded, unreachable, other) can be amended or extended only with the closed primitives.
  - Default parameters and the meaning of `failover: "once"` are decided (open item 3), and `unreachable` is `{ cooldownSeconds: 30 }` with Failover.
  - Failover goes to the same Tier, else one Tier away (preferring higher), at most once per turn, never to a Down Backend. The Notice states any Tier change.
  - Divert works for new sessions.
  - Recovery on login events releases the Failovers that moved away. Tests use a synthetic second Backend.
- **Blocked by:** T6.

### T9: Resources port and live readers; Admission with Reserve

- **Goal:** hardware-aware Admission.
- **Acceptance:**
  - `Resources.read()` returns open ids with `{ available, total, unit, scope? }`.
  - Live readers exist for macOS (vm_stat or memorystatus, GPU wired cap), Linux amdgpu sysfs and Linux cgroup v2. None needs root, and each caches for 1-2 s.
  - Admission enforces `available − reserve ≥ need` per required id, checked only at routing time.
  - An unreadable Resource blocks only the Families that require it, and the reason is reported.
  - Readers are tested against fixture files, and Admission has property tests.
- **Blocked by:** T4.

### T10: Local Backends: derived Probe, `unreachable`, local admission in the plugin

- **Goal:** a local OpenAI-compatible Backend joins the pool.
- **Acceptance:**
  - The Probe is derived as `GET {baseURL}/models`. It can be disabled with `probe: false` or overridden.
  - Probes run on demand with a 5 s TTL and no timers, and execute through `Host.probe`. They pass on 2xx only.
  - A refused connection → `unreachable` → Down. A passing Probe Recovers only that.
  - Integration tests use a `Bun.serve()` stub on a random port and a fake Resources reader.
  - Whether the adapter registers models for servers OpenCode doesn't auto-discover is decided (open item 4) and implemented or documented.
- **Blocked by:** T8, T9.

### T11: Alias host failover (`alias.hosts`)

- **Goal:** the single alias moves when its host disconnects (ADR 0003).
- **Acceptance:**
  - The host is re-chosen on every catalog rebuild, and the "connected" signal is decided and documented.
  - The acceptance test "disconnect the host, the alias moves to the next host" passes, and so does the test for moving it back.
- **Blocked by:** T8, T10.

### T12: Community files and supply-chain hardening

- **Goal:** the MIT-123 must-haves that don't depend on code.
- **Acceptance:**
  - CONTRIBUTING (with a test policy), CODE_OF_CONDUCT, SECURITY.md (private reporting, 14-day acknowledgment), issue forms.
  - Renovate (npm, actions, Nix), CodeQL, the Scorecard action and badge, and a `main` ruleset.
  - The Best Practices badge application is started.
- **Blocked by:** T1.

### T13: Presets

- **Goal:** copy-paste Backend fragments.
- **Acceptance:**
  - `presets/claude.json` and one local example (Qwen4-35B-A3B at Tier 3) exist, each validated in CI wrapped in a minimal config.
  - Presets are included in the npm package, and none is applied by default.
- **Blocked by:** T3.

### T14: `modelmatch doctor`

- **Goal:** live diagnostics.
- **Acceptance:**
  - `doctor` checks Probes, Resources, unknown Resource ids, unset Reserves, `match` patterns that match nothing, and SecretRef files that are missing or under `/nix/store`.
  - Per local Family it shows need, free, Reserve and verdict, plus a "never fits this host" line. It exits 1 on any failure.
  - It has golden tests.
- **Blocked by:** T7, T10.

### T15: Nix module and generated options

- **Goal:** `homeModules.default` per MIT-116 and MIT-124.
- **Acceptance:**
  - An in-repo generator writes `nix/options.gen.nix` from the JSON Schema, and `nix flake check` fails when it is stale.
  - The hand-written `nix/module.nix` owns `programs.model-match.{enable, package}`. It writes config.json through a `modelmatch config validate --file` derivation.
  - The module installs the server plugin as a store-path file in OpenCode's plugins directory, and exposes the TUI plugin path as a read-only option.
  - `lib.presets` is exported.
  - The Home Manager eval check runs on x86_64-linux and aarch64-darwin. A SecretRef `file` accepts strings only.
- **Blocked by:** T3, T7, T13.

### T16: Move the Classifier tools into `tools/`

- **Goal:** the benchmark runner, labelling tool, sampler, rubric, synthetic fixtures and outcome join live here (MIT-124, decision 7).
- **Acceptance:**
  - The tools run against synthetic fixtures only. A flake check (or a TypeScript port) covers their tests.
  - No real prompt, label, log or salt is in the repo, and a CI check greps for obvious leaks.
  - The benchmark runs by hand and is documented, not run in CI.
- **Blocked by:** T1.

### T17: Release pipeline

- **Goal:** publish safely.
- **Acceptance:**
  - release-please runs in manifest mode.
  - npm trusted publishing (OIDC, provenance) runs in a protected environment. The publish job runs no repo build code and is bound to its workflow filename.
  - A smoke test installs the `npm pack` tarball. The package layout is decided (open item 6).
  - Signed GitHub release assets (Sigstore/SLSA provenance and an SBOM) are produced.
- **Blocked by:** T6, T7.

### T18: Docs site

- **Goal:** public docs (MIT-109).
- **Acceptance:**
  - The site renders the glossary, the generated config JSON Schema reference, generated Home Manager option docs, presets, the CLI contract and the exit-code table.
  - It is published to the `$schema` URL host.
- **Blocked by:** T12, T13, T15.

### T19: Decision log in the plugin

- **Goal:** one local line per routed session, at `$XDG_STATE_HOME/model-match/decisions.jsonl` (MIT-124, decision 9).
- **Acceptance:**
  - The line format and the salted fingerprint carry over from the in-tree router, and the file is created 0600.
  - Prompt text is stored only on explicit opt-in.
  - A failed write never breaks routing.
  - The outcome join in `tools/` reads the new path.
- **Blocked by:** T6, T16.

### T20: v1.0.0 acceptance and tag

- **Goal:** the cutover gate (MIT-124, decision 4).
- **Acceptance:**
  - The full acceptance suite passes, including T11's alias-failover test, as do scenarios equivalent to the in-tree router's acceptance tests.
  - MIT-170's results are applied as defaults (`classifier.model`, plus a cutoff only per MIT-180).
  - `v1.0.0` is released through T17.
  - An issue is opened with vimtor/opencode-plugins (MIT-121).
- **Blocked by:** T11, T14, T15, T17, T18, T19, and MIT-170 finishing in-tree (MIT-124, decision 8).

### T21: First consumer cutover (nix-config, MIT-124)

These steps happen in the consumer's repo, not here. They are listed so the dependency on v1.0.0 is explicit.

- **T21a: Pin and parity cutover (one commit).**
  - **Acceptance:**
    - A flake input `model-match` (following nixpkgs) is pinned.
    - One commit adds the portable and per-host module settings at Claude-only parity, and points the classifier service at a single classifier-name binding.
    - The same commit deletes the in-tree router, its TUI, its private options, restrictions file, router checks and moved tools. It adds a "no in-tree router" check and the one-shot state move to `$XDG_STATE_HOME/model-match/`.
    - `nix flake check` passes.
    - After switching, on both hosts: `modelmatch doctor` passes, the picker shows one "Model Router" at `claude-agent/auto`, and a first prompt routes and logs one line.
    - The private prompt and label directory is renamed to `model-match` by hand.
  - **Blocked by:** T20, MIT-170.
- **T21b: Add local Backends.**
  - **Acceptance:** a separate commit adds the local Backend on each host with per-host `requires` and Reserves. Admission, Divert and alias failover are verified on both hosts.
  - **Blocked by:** T21a.
- **T21c: Clean up.**
  - **Acceptance:** after both hosts are confirmed, the one-shot state move is removed, and the consumer's glossary and README references are updated.
  - **Blocked by:** T21b.

## Summary

| ID | Title | Blocked by |
| --- | --- | --- |
| T1 | Scaffold the Bun workspaces and flake | none |
| T2 | Port the in-tree router into core, renaming provider → Backend | T1 |
| T3 | Config schema, loader and validate core | T2 |
| T4 | Candidate resolution and band × bias × pool rule | T3 |
| T5 | Classifier client | T3 |
| T6 | OpenCode adapter tracer (first end-to-end slice) | T4, T5 |
| T7 | CLI tracer: resolve, backends, schema, config validate | T4 |
| T8 | Health: Failure kinds, Failover, Divert, Notice | T6 |
| T9 | Resources port and Admission | T4 |
| T10 | Local Backends: Probe, unreachable, local admission | T8, T9 |
| T11 | Alias host failover | T8, T10 |
| T12 | Community files and supply-chain hardening | T1 |
| T13 | Presets | T3 |
| T14 | `modelmatch doctor` | T7, T10 |
| T15 | Nix module and generated options | T3, T7, T13 |
| T16 | Move Classifier tools into `tools/` | T1 |
| T17 | Release pipeline | T6, T7 |
| T18 | Docs site | T12, T13, T15 |
| T19 | Decision log in the plugin | T6, T16 |
| T20 | v1.0.0 acceptance and tag | T11, T14, T15, T17, T18, T19, MIT-170 |
| T21a | Consumer: pin and parity cutover | T20, MIT-170 |
| T21b | Consumer: add local Backends | T21a |
| T21c | Consumer: clean up | T21b |
