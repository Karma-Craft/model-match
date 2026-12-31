# Cross-backend routing: implementation tickets (draft)

Status: Filed. The tickets live in Linear, in the Model Match project (see [`docs/agents/issue-tracker.md`](../agents/issue-tracker.md)), and Linear is now the source of truth. They were reviewed and tightened after filing, so this file is the original plan and is not kept in sync. They implement [`cross-backend-routing.md`](cross-backend-routing.md).

| T | Linear | T | Linear | T | Linear |
|---|---|---|---|---|---|
| T1 | MIT-213 | T10 | MIT-227 | T19 | MIT-231 |
| T2 | MIT-214 | T11 | MIT-228 | T20 | MIT-236 |
| T3 | MIT-215 | T12 | MIT-219 | T21 | MIT-232 |
| T4 | MIT-216 | T13 | MIT-229 | T22 | MIT-221 |
| T5 | MIT-217 | T14 | MIT-230 | T23 | MIT-222 |
| T6 | MIT-218 | T15 | MIT-233 | T24 | MIT-223 |
| T7 | MIT-224 | T16 | MIT-220 | T25a | MIT-237 |
| T8 | MIT-225 | T17 | MIT-234 | T25b | MIT-238 |
| T9 | MIT-226 | T18 | MIT-235 | T25c | MIT-239 |

Every contract a ticket refers to is written out in the spec; no ticket depends on reading another codebase.

The order is tracer-bullet. The first end-to-end slice is **T6**: the OpenCode plugin routes a first prompt through the Classifier to a cloud Family, using the real config file. It lands after T1-T5, which are trimmed to what that slice needs. Follow-up tickets (T23, T24) finish the config schema and the selection rule, and the remaining tickets widen the slice.

Critical path to the first slice: T1 → T2 → T3 → (T4, T5) → T6. The blocked-by edges below, also in the [summary table](#summary), were the plan at filing; Linear's relations are now authoritative. External dependencies are phrased generically, with the private ticket ID in parentheses.

## Tickets

### T1: Scaffold the Bun workspaces and flake

- **Goal:** an empty monorepo that builds, tests and formats under Nix.
- **Acceptance:**
  - The root `package.json` is the (not yet published) `model-match` package. `packages/core`, `packages/opencode` and `packages/cli` exist as private Bun workspaces, each with one passing `bun test`.
  - The flake exposes `devShells.default`, `devShells.ci`, `formatter`, `checks` and a placeholder `homeModules.default`.
  - The CI workflow runs lint, typecheck and tests on ubuntu and macOS, with every `run:` step written as `nix develop .#ci -c bun ci/scripts/<x>.ts` (ADR 0001).
  - Workflows have top-level `permissions: {}` and SHA-pinned actions. actionlint and zizmor run on every change.
- **Blocked by:** none.

### T2: Core skeleton: domain types, Host port, session pins and Router service

- **Goal:** the shape of `packages/core`, using the glossary's vocabulary from the start, with stubbed selection and Classifier so later tickets fill in behaviour.
- **Acceptance:**
  - Domain types exist for Backend, Family, Candidate, Route (`{ providerID, id, variant? }` plus the Backend name), Effort scale and the `RouteDecision` outcomes (`Routed`, `Fallback`, `Diverted`, `FailedOver`, `Skipped`) as in the spec's [Line format](cross-backend-routing.md#line-format).
  - The Host port is defined with the members, payloads and `HostEvent` union in the spec's [Host port](cross-backend-routing.md#host-port).
  - A `Router.route(sessionID, promptText)` service implements the spec's [Session flow](cross-backend-routing.md#session-flow): Ownership, bypass, first-prompt classification, user history (`Skipped`/`UserHistory`), and pinning through `switchModel`. Selection and the Classifier are injected services, stubbed in tests.
  - Session pins are held in memory, at most 256, least recently used dropped first.
  - Tiers run 1-5 with 5 the top (MIT-113).
  - No identifier, comment or README in `packages/` says "provider" for a Backend. "Provider" is used only for an agent's own provider ID, inside adapters (the MIT-109 item "rename provider to Backend").
  - `packages/core` has no import from any agent package, and a lint rule enforces it.
- **Blocked by:** T1.

### T3: Config loader and the cloud-routing schema

- **Goal:** load and strictly parse the part of config.json that the T6 slice needs.
- **Acceptance:**
  - An Effect Schema covers `routing`, `classifier` (with the loopback-origin rule), cloud `backends.<name>` (`location`, `families` with `tier`, `match`, `efforts`, `prose`, `enable`), `adapters.<agent>` (passed through to adapter sub-schemas), and SecretRef.
  - The OpenCode adapter's sub-schema covers `enable`, `providers`, `efforts`, `alias.hosts` and `decisionLog`.
  - The loader reads `$XDG_CONFIG_HOME/model-match/config.json`, with the `MODELMATCH_CONFIG` override.
  - Parsing is strict: an unknown key is an error, except `$schema` and unknown adapters (a warning). Errors name the field path.
  - Every `match` compiles and every Band's Tier is 1-5, each with a table test.
- **Blocked by:** T2.

### T4: Candidate resolution, `balanced` selection, Band → Effort and the Backing model

- **Goal:** the pure functions the T6 slice needs to turn a Band and a cloud pool into a Candidate and an Effort.
- **Acceptance:**
  - Family `match` resolves to the newest release by MIT-116 resolution 7. Fixtures cover a named `version` group, digit runs, no digits and ties.
  - `balanced` follows the spec's [Selection rule](cross-backend-routing.md#selection-rule), including the fall-back below the target, the tie-break and the empty pool (`Fallback`/`NoCandidates`).
  - Band → Effort and clamping follow [Band → Effort](cross-backend-routing.md#band--effort), including the tie to the higher level and `disabledEfforts`.
  - The Backing model is derived as in [Backing model](cross-backend-routing.md#backing-model).
  - Each rule has table tests.
- **Blocked by:** T3.

### T5: Classifier client

- **Goal:** the two d3 task questions over loopback, implementing the spec's [Wire protocol](cross-backend-routing.md#wire-protocol).
- **Acceptance:**
  - The Band and Deliverable questions use the exact instructions and option text in the spec's [Questions](cross-backend-routing.md#questions).
  - Requests go to `POST {classifier.url}/v1/systemone` with the bearer key from `classifier.key`. The prompt is cut as in the spec's [Prompt cut](cross-backend-routing.md#prompt-cut) (whole up to 1000 code points, else the first 600 and last 400 code points joined by `"\n…\n"`, never splitting a surrogate pair), options to 300 characters, and replies over 1 MiB are rejected.
  - One `budgetMs` deadline covers both questions.
  - Every row of the error table maps to its error tag, in order, with the name check first. Absent shares or confidence stay absent; present but invalid ones reject the reply. Shares are re-keyed into asked order.
  - It returns a choice, and shares and a confidence when reported, per question, plus each question's `ms`.
  - Loopback fake-classifier tests cover every error row, absent versus invalid fields, and the timeout.
- **Blocked by:** T3.

### T6: OpenCode adapter tracer: alias, first-prompt Route, Fallback (first end-to-end slice)

- **Goal:** a user selects "Model Match", sends a prompt, and lands on a cloud Family chosen by Band.
- **Acceptance:**
  - The server plugin implements the Host port for OpenCode, loads config, adds one `<provider>/auto` alias in the first Backend of `alias.hosts` (no host failover yet), and pins the session on its first real prompt through `switchModel`.
  - Agent provider IDs and effort variant names come from `adapters.opencode`.
  - A Classifier failure routes to the Backing model.
  - An invalid config turns routing off with one Notice, and never breaks OpenCode.
  - [Acceptance scenarios](cross-backend-routing.md#acceptance-scenarios) 1-5 pass against a stub cloud provider and the fake classifier.
  - `packages/opencode` README uses Backend vocabulary.
- **Blocked by:** T4, T5.

### T7: CLI tracer: `resolve`, `backends`, `schema`, `config validate`

- **Goal:** the read-only CLI contract, end to end, before `doctor`.
- **Acceptance:**
  - `modelmatch` is built on `effect/cli`, with Effect 4.1.0 (OpenCode's version) pinned exactly.
  - Every command emits the versioned envelope with the spec's `status` values, and errors carry `code`, `message`, `exit_code`, `retryable` and `hint` from the spec's error-code table.
  - Exit codes are 0, 2 and 3 (1 arrives with `doctor`).
  - `resolveMode` follows the spec's order, and its markers (`AGENT`, `CLAUDECODE`, `CI`, `AI_AGENT`) are unit-tested.
  - The agent model list comes from `opencode models`, or from `--models <file|->`. A failed listing gives `catalog-unavailable`.
  - `resolve` accepts `--band`, `--deliverable`, `--bias`, `--tier`, `--effort` and `--models`, and returns `route`, `candidates[]` and `rejected[]` with the spec's reason codes known so far (`disabled`, `not-in-agent-catalog`, `catalog-unavailable`, `prose`).
  - `backends` shows each Backend's Backing model.
  - Golden tests (using `--models`) and conformance tests cover JSON-only stdout and no ANSI codes in JSON.
- **Blocked by:** T23, T24.

### T8: Health: Failure kinds, Down/Cooldown/Recovery, Failover, Divert, Notice

- **Goal:** auth-aware Failover across Backends, driven by data.
- **Acceptance:**
  - The default kinds and their parameters, matchers and order follow the spec's [Default parameters](cross-backend-routing.md#default-parameters). Backends amend or extend them only with the closed primitives, and matching follows the spec's matching rules (including `connection: ["refused"]`).
  - `failover: "once"` lasts for the rest of the turn; `true` lasts until Recovery.
  - Failover goes to the same Tier, else one Tier away (preferring higher), at most once per turn, never to a Down Backend, using the selection tie-break. The Notice states any Tier change. The session's Effort is clamped to the target.
  - Divert works for new sessions. A new session with an empty pool takes `Fallback`/`NoCandidates`.
  - Recovery follows the spec's [Recovery](cross-backend-routing.md#recovery): Cooldown end, and the login rule on `connection.changed`. Each Recovery releases the Failovers that moved away. Tests use a synthetic second Backend.
  - [Acceptance scenario](cross-backend-routing.md#acceptance-scenarios) 6 passes.
- **Blocked by:** T6, T23.

### T9: Resources port and live readers; Admission with Reserve

- **Goal:** hardware-aware Admission, visible in `resolve`.
- **Acceptance:**
  - `Resources.read()` returns open ids with `{ available, total, unit, scope? }`, in the units the spec defines (GiB, and logical cores for `cpu`).
  - Live readers exist for macOS (vm_stat or memorystatus, GPU wired cap), Linux amdgpu sysfs, Linux cgroup v2, and `cpu` on every platform (honouring a cgroup CPU quota when set). None needs root, and each caches for 1-2 s.
  - Admission enforces `available − reserve ≥ need` per required id, checked only at routing time, plus the resident rule.
  - An unreadable Resource blocks only the Families that require it, and the reason is reported.
  - `resolve` reports `insufficient-resource` (with need, available and Reserve) and `resource-unreadable`. It never reports `resident`, per the spec's [Live state](cross-backend-routing.md#live-state).
  - The resident rule is covered by core unit tests with a fake Clock and `request.completed` events: a resident Family is admitted despite failing the resource check, and stops being resident 10 minutes after its last completed request.
  - Readers are tested against fixture files, and Admission has property tests.
- **Blocked by:** T7.

### T10: Local Backends: derived Probe, `unreachable`, local admission in the plugin

- **Goal:** a local OpenAI-compatible Backend joins the pool.
- **Acceptance:**
  - The Probe is derived as `GET {baseURL}/models` with a 2000 ms default timeout. It can be disabled with `probe: false` or overridden.
  - Probes run on demand with a 5 s TTL and no timers, and execute through `Host.probe`. They pass on 2xx only.
  - A refused connection → `unreachable` → Down. A passing Probe Recovers only that.
  - The plugin emits `request.completed`, so the resident rule works in practice.
  - An admitted local Family with no model in the agent's list is reported as `not-in-agent-catalog`.
  - The docs ship agent-config recipes for MLX LM and Unsloth Studio, and Ollama, LM Studio and vLLM are documented as auto-discovered.
  - Integration tests use a `Bun.serve()` stub on a random port and a fake Resources reader. [Acceptance scenario](cross-backend-routing.md#acceptance-scenarios) 9 passes.
- **Blocked by:** T8, T9.

### T11: Alias host failover (`alias.hosts`)

- **Goal:** the single alias moves when its alias host disconnects (ADR 0003).
- **Acceptance:**
  - The alias host follows the spec's alias host order (listed Backends first, then declaration order), and is re-chosen on every catalog rebuild. The "connected" signal is decided and documented.
  - With no connected alias host, no alias is added and one Notice is shown.
  - [Acceptance scenario](cross-backend-routing.md#acceptance-scenarios) 8 passes, both away and back.
- **Blocked by:** T8, T10.

### T12: Community files and supply-chain hardening

- **Deferred:** until the repo is public (MIT-240, 2026-12-24); see Linear's "Public release (deferred)" milestone.
- **Goal:** the MIT-123 must-haves that don't depend on code.
- **Acceptance:**
  - CONTRIBUTING (with a test policy), CODE_OF_CONDUCT, SECURITY.md (private reporting, 14-day acknowledgment), issue forms.
  - Dependabot (Bun, actions, Nix), a weekly `bun audit` workflow, CodeQL, the Scorecard action and badge, and a `main` ruleset.
  - The Best Practices badge application is started.
- **Blocked by:** T1.

### T13: Presets

- **Goal:** copy-paste Backend fragments.
- **Acceptance:**
  - `presets/claude.json` and one local example (Qwen4-35B-A3B at Tier 3, `requires.unified = 35` per MIT-119) exist, each validated in CI wrapped in a minimal config.
  - Each preset for a server OpenCode doesn't discover links to its agent-config recipe.
  - None is applied by default.
- **Blocked by:** T23.

### T14: `modelmatch doctor`

- **Goal:** live diagnostics.
- **Acceptance:**
  - `doctor` checks Probes, Resources, unknown Resource ids, unset Reserves, `match` patterns that match nothing, `not-in-agent-catalog` Families, and SecretRef files that are missing or under `/nix/store`.
  - Per local Family it shows need, free, Reserve and verdict, plus a "never fits this machine" line. Each failed check is a `check-failed` error, and the command exits 1.
  - A failing Probe is reported as `probe-failed`; `doctor` never reports `backend-down` or `resident`, and its output states that live routing state is visible only in the agent ([Live state](cross-backend-routing.md#live-state)).
  - It has golden tests.
- **Blocked by:** T7, T10.

### T15: Nix module and generated options

- **Goal:** `homeModules.default` per MIT-116 and MIT-124.
- **Acceptance:**
  - An in-repo generator writes `nix/options.gen.nix` from the JSON Schema, and `nix flake check` fails when it is stale.
  - The hand-written `nix/module.nix` owns `programs.model-match.{enable, package}`, with `package` defaulting to the flake package from T21. It writes config.json through a `modelmatch config validate --file` derivation.
  - The module installs the server plugin from that package as a store-path file in OpenCode's plugins directory, and exposes the TUI plugin path as a read-only option.
  - `lib.presets` is exported.
  - The Home Manager eval check runs on x86_64-linux and aarch64-darwin. A SecretRef `file` accepts strings only.
- **Blocked by:** T13, T21.

### T16: Move the Classifier tools into `tools/`

- **Goal:** the benchmark runner, labelling tool, sampler, rubric, synthetic fixtures and outcome join live here (MIT-124, decision 7).
- **Acceptance:**
  - The tools run against synthetic fixtures only. A flake check (or a TypeScript port) covers their tests.
  - No real prompt, label, log or salt is in the repo, and a CI check greps for obvious leaks.
  - The benchmark runs by hand and is documented, not run in CI.
- **Blocked by:** T1.

### T17: Release pipeline

- **Deferred:** until the repo is public (MIT-240, 2026-12-24); see Linear's "Public release (deferred)" milestone.
- **Goal:** publish the single `model-match` package safely.
- **Acceptance:**
  - release-please runs in manifest mode with one root component (`.`), so core-only commits count toward the version.
  - npm trusted publishing (OIDC, provenance) runs in a protected environment. The publish job runs no repo build code and is bound to its workflow filename.
  - Signed GitHub release assets (Sigstore/SLSA provenance and an SBOM) are produced.
- **Blocked by:** T21.

### T18: Docs site

- **Deferred:** until the repo is public (MIT-240, 2026-12-24); see Linear's "Public release (deferred)" milestone.
- **Goal:** public docs (MIT-109).
- **Acceptance:**
  - The site renders the glossary, the generated config JSON Schema reference, generated Home Manager option docs, presets and their agent-config recipes, the CLI contract, the error-code table and the exit-code table.
  - It is published to the `$schema` URL host.
- **Blocked by:** T13, T15.

### T19: Decision log in the plugin

- **Goal:** one local line per routing decision of a session, as in the spec's [Decision log](cross-backend-routing.md#decision-log-mit-124-decision-9).
- **Acceptance:**
  - Lines follow the spec's [Line format](cross-backend-routing.md#line-format) with `"schema": 2`, and the fingerprint and salt follow [Writing](cross-backend-routing.md#writing).
  - The directory is 0700, the log and salt 0600. Concurrent first starts agree on one salt, and a torn last line is closed before the next write.
  - Prompt text is stored only when `adapters.opencode.decisionLog.promptText` is `true`. `decisionLog.enable: false` writes nothing. `MODELMATCH_DECISION_LOG` moves the log and its salt.
  - A failed write never breaks routing.
  - The outcome join in `tools/` reads the new path and both schema versions, mapping old `cause` kinds as the spec lists.
  - [Acceptance scenario](cross-backend-routing.md#acceptance-scenarios) 7 passes.
- **Blocked by:** T6, T16.

### T20: v0.1.0 acceptance and tag

- **Goal:** the cutover gate (MIT-124, decision 4).
- **Acceptance:**
  - Every [acceptance scenario](cross-backend-routing.md#acceptance-scenarios) passes, including scenario 10 against the `npm pack` tarball and the flake package.
  - The upstream Classifier measurement's results are applied as defaults: `classifier.model`, plus a confidence cutoff only if MIT-180 adds one.
  - `v0.1.0` is released through T17.
  - An issue is opened with vimtor/opencode-plugins (MIT-121).
- **Blocked by:** T11, T12, T14, T15, T17, T18, T19, T22, and the upstream Classifier measurement (d3-lite versus d3.1-nano) having picked `classifier.model` (MIT-170; MIT-124, decision 8).

### T21: Package build: the `model-match` bundle and flake package

- **Goal:** one installable artifact, built the same way for npm and Nix (spec [Distribution](cross-backend-routing.md#distribution-mit-109-mit-121-mit-122-mit-123)).
- **Acceptance:**
  - The root `package.json` builds one bundle from the private workspaces, with exports `.` (server plugin), `./tui` (TUI plugin) and `./schema.json` (the composed config JSON Schema), ships `presets/`, and declares `bin: { "modelmatch": … }`.
  - The flake exposes `packages.<system>.default`, built from the same sources, and `nix flake check` builds it on x86_64-linux and aarch64-darwin.
  - A CI smoke test installs the `npm pack` tarball, loads both plugin entry points and runs `modelmatch schema`.
- **Blocked by:** T7, T13, T22.

### T22: OpenCode TUI plugin

- **Goal:** the TUI side of the OpenCode adapter, in `packages/opencode`.
- **Acceptance:**
  - It shows each Notice (Failover, Divert, invalid config, no alias host) and the session's current Route.
  - It is exported as `model-match/tui` and documented for users who add it to their TUI plugin list.
  - It has tests against a fake server-plugin event source.
- **Blocked by:** T6.

### T23: Config schema completion and JSON Schema generation

- **Goal:** the rest of config.json, after the T6 slice.
- **Acceptance:**
  - The schema adds `reserve`, local Backend fields (`api` defaulting to `openai-compatible`, required `baseURL`, `probe` with `timeoutMs` default 2000), `requires`, and `failureKinds` (`match` with `status`, `message` and `connection`; `down`; `failover`).
  - Every semantic rule in the spec's [Config](cross-backend-routing.md#config-mit-116) section is enforced, and each has a table test.
  - JSON Schema draft 2020-12 is generated with `Schema.toJsonSchemaDocument`, composed with the adapter sub-schemas.
- **Blocked by:** T3.

### T24: Selection rule completion: `prefer-local`, `best`, prose routing and property tests

- **Goal:** the rest of the [Selection rule](cross-backend-routing.md#selection-rule), after the T6 slice.
- **Acceptance:**
  - `prefer-local` and `best` follow the spec table, including a local Candidate one Tier below beating a cloud one at the target, and a cloud Tier-2 beating a local Tier-5 on a routine task.
  - Prose routing uses the Band's target over Prose Family Candidates, with the fall-through to Band routing. The plugin asks the Deliverable question under the skip rules in [Questions](cross-backend-routing.md#questions), and a failed Deliverable question keeps the Band's pick.
  - fast-check property tests: the result is never below the target Tier when a Candidate reaches it, except for `prefer-local`'s one-Tier local exception; `prefer-local` never picks above the Tier `balanced` picks for the same pool; ties always resolve local, then Backend order, then Family order; a non-empty pool always yields a Candidate.
- **Blocked by:** T4, T6.

### T25: First consumer cutover (MIT-124)

These steps happen in the consumer's repository, not here. They are listed so the dependency on v0.1.0 is explicit.

- **T25a: Pin and parity cutover (one commit).**
  - **Acceptance:**
    - A flake input `model-match` (following nixpkgs) is pinned.
    - One commit adds the portable and per-machine module settings at Claude-only parity, and points the classifier service at a single classifier-name binding.
    - The same commit deletes the in-tree router, its TUI, its private options, restrictions file, router checks and moved tools. It adds a "no in-tree router" check and the one-shot state move to `$XDG_STATE_HOME/model-match/`.
    - `nix flake check` passes.
    - After switching, on every machine: `modelmatch doctor` passes, the picker shows one "Model Match" at `claude-agent/auto`, and a first prompt routes and logs one line.
    - The private prompt and label directory is renamed to `model-match` by hand.
  - **Blocked by:** T20.
- **T25b: Add local Backends.**
  - **Acceptance:** a separate commit adds the local Backend on each machine with per-machine `requires` and Reserves. Admission, Divert and alias failover are verified on every machine.
  - **Blocked by:** T25a.
- **T25c: Clean up.**
  - **Acceptance:** after every machine is confirmed, the one-shot state move is removed, and the consumer's glossary and README references are updated.
  - **Blocked by:** T25b.

## Summary

| ID | Title | Blocked by |
| --- | --- | --- |
| T1 | Scaffold the Bun workspaces and flake | none |
| T2 | Core skeleton: domain types, Host port, session pins, Router | T1 |
| T3 | Config loader and the cloud-routing schema | T2 |
| T4 | Candidate resolution, `balanced`, Band → Effort, Backing model | T3 |
| T5 | Classifier client | T3 |
| T6 | OpenCode adapter tracer (first end-to-end slice) | T4, T5 |
| T7 | CLI tracer: resolve, backends, schema, config validate | T23, T24 |
| T8 | Health: Failure kinds, Failover, Divert, Recovery, Notice | T6, T23 |
| T9 | Resources port and Admission | T7 |
| T10 | Local Backends: Probe, unreachable, local admission | T8, T9 |
| T11 | Alias host failover | T8, T10 |
| T12 | Community files and supply-chain hardening | T1 |
| T13 | Presets | T23 |
| T14 | `modelmatch doctor` | T7, T10 |
| T15 | Nix module and generated options | T13, T21 |
| T16 | Move Classifier tools into `tools/` | T1 |
| T17 | Release pipeline | T21 |
| T18 | Docs site | T13, T15 |
| T19 | Decision log in the plugin | T6, T16 |
| T20 | v0.1.0 acceptance and tag | T11, T12, T14, T15, T17, T18, T19, T22, upstream Classifier measurement (MIT-170) |
| T21 | Package build: `model-match` bundle and flake package | T7, T13, T22 |
| T22 | OpenCode TUI plugin | T6 |
| T23 | Config schema completion and JSON Schema generation | T3 |
| T24 | Selection rule completion and property tests | T4, T6 |
| T25a | Consumer: pin and parity cutover | T20 |
| T25b | Consumer: add local Backends | T25a |
| T25c | Consumer: clean up | T25b |
