# MIT-142 results: virtual `model-match` provider with an `auto` model

Prototype: [`prototypes/virtual-provider/`](.). Throwaway; not for merge. Raw evidence is in
[`evidence/`](evidence/) (one directory per scenario; logs are redacted). Scenario driver and
run instructions are in [README.md](README.md).

**OpenCode version:** 2.4.4 (installed). The MIT-110 research cites 2.4.1; the hook behaviour below is from 2.4.4.

## Verdict per check

| # | Check | Verdict | How observed |
|---|---|---|---|
| 1 | Provider and `auto` visible and selectable with no credential | **Worked** | `models --standalone` lists `model-match/auto`; session selected via `run --standalone -m model-match/auto` and via the session API |
| 2 | Un-pinned session: which request kinds reach the fake endpoint and fail | **Failed for every model-bound kind** | Stub logs and plugin trace; table below |
| 3 | Point the provider at the Backing model's endpoint | **Partly worked.** Works only with a key AND the real upstream model ID | Three Backend variants; table below |
| 4 | `prompt` hook re-pins before any request; `experimental.model.resolve` covers the rest | **Re-pin worked on the prompt path only. Resolve hook cannot re-route to a Backend** | Trace ordering; cross-provider return; table below |

**Recommendation: alias inside real providers.** Do not build the virtual `model-match` provider. Details under
"Recommendation".

## Check 1: activation without a credential (worked)

Scenario `norepin-fake`. The provider has no `apiKey`. Commands and output (`evidence/norepin-fake/`):

```
$ opencode models --standalone            # (env: isolated XDG/HOME, see README)
model-match/auto

$ opencode run --standalone --archived -m model-match/auto "hello from the cli"
> build · auto
Error: model-match has no endpoint behind it (model "auto" is not routable)
```

The session was created with `model-match/auto` and stored that model. The stub log shows `"auth":"absent"`
on each request, so OpenCode sent the request with no Authorization header and raised no local "missing key"
error. The request reached the endpoint. The model only became unusable at the endpoint.

## Check 2: un-pinned session, which kinds fail (failed)

Scenario `norepin-fake`: no prompt hook, no resolve hook, endpoint `/fake/v1`, session on `model-match/auto`.
Each row is a fresh session, except the prompt-then-compact row, which runs its compaction after one failed turn.

| Request kind | Reached fake endpoint? | Outcome (evidence) |
|---|---|---|
| title (first turn) | Yes: `tools:0`, trace `http.request kind=title` | HTTP 404. Title outcome in the UI not inspected |
| primary (prompt turn) | Yes: `tools:12`, trace `kind=primary` | HTTP 404, assistant message `provider.invalid-request` |
| compaction (after a failed turn) | Yes: trace `kind=compaction` | HTTP 404, `provider.invalid-request` |
| compaction after shell-only history | Not sent | `compaction.unavailable: Nothing to compact yet` (shell output is not history) |
| shell-driven (`session.shell`) | **No** | HTTP 204, no model request in stub or trace |
| synthetic message (starts agent) | Yes: trace `kind=primary` | HTTP 404, `provider.invalid-request` |
| generate (`session.generate`) | Yes: trace `kind=generate` | HTTP 503, `ServiceUnavailableError` "session generation" |

Shell-driven requests never reach the model layer. Shell output is queued as a synthetic inbox item and
does not start a turn. Every other request kind reaches the fake endpoint and fails.

## Check 3: pointing the provider at the Backing model's endpoint (partly worked)

The `model-match` provider's `settings.baseURL` was set to the `/backend/v1` stub. That stub requires
`Authorization: Bearer stub-key` and exactly `model: stub-model`.

| Variant | Settings | Result for every kind (title, primary, compaction, synthetic, generate) |
|---|---|---|
| `backend-nokey` | no `apiKey`; model `auto` | **401** `missing API key` for title, primary, compaction and synthetic (request sent with `auth:"absent"`); generate surfaces as **503** wrapping that 401. **Breaks: auth** |
| `backend-key-autoid` | `apiKey` set; upstream ID left as `auto` | **404** `model "auto" not found` for title, primary, compaction and synthetic; generate surfaces as **503**. **Breaks: model ID** |
| `backend-key-realid` | `apiKey` set; `modelID: "stub-model"` on the `auto` model | **200**. Works, and the request carries `model:"stub-model"` |
| `alias-in-backend` (config only, no plugin) | `auto` model inside `stub-backend` with `modelID: "stub-model"` | **200** for every kind |

What breaks without a fix: auth (no credential is sent, so the Backend returns 401), and model ID (`auto`
is not a real upstream model, so the Backend returns 404). Base URL needed no special handling.
With the key and upstream ID mapped, the un-pinned path works. The cost is that `auto` is a fixed alias for
one Backend model. Nothing routes per request.

## Check 4: re-pinning (partly worked; resolve hook cannot re-route)

**`prompt` hook** (`repin-fake`). Trace order on the first prompt, before any request:

```
prompt            (hook runs, session still on model-match/auto)
prompt(switchModel)  -> stub-backend/stub-model
http.request kind=title    -> backend 200
http.request kind=primary  -> backend 200
```

Afterwards the session model reads `stub-backend/stub-model`. The first turn overwrites the `auto` selection, so
`auto` does not stay on the session as a routing choice. Compaction on that session also went to the backend
(200). It then failed with `compaction.failed: Compaction summary did not match the required template`. That
is a stub artifact: the stub's reply is not a summary. The routing itself worked.

Gap: sessions that never pass prompt admission stay on `model-match/auto` and still reach the fake endpoint:

| Un-pinned path in `repin-fake` | Outcome |
|---|---|
| synthetic on a fresh session | HTTP 404 (fake endpoint) |
| generate on a fresh session | HTTP 503 (fake endpoint) |
| compaction after shell-only history, no prompt | HTTP 404 (fake endpoint) |

The docs say synthetic messages, shell messages and compaction controls do not run prompt hooks. `generate` is
not a prompt at all, so no prompt hook can reach it.

**`experimental.model.resolve`** (`resolve-cross-fake`). The hook fires for every kind: `title`, `primary`
(including synthetic), `compaction`, `generate`. Returning a model from another provider fails:

```
error: provider.no-route  "Model unavailable: stub-backend/stub-model"
```

The stub received zero requests across all eight steps. So the resolve hook covers all four kinds but cannot
send them to a different provider. A same-provider re-route would need a second live model in the virtual
provider, which is the alias-inside-real-provider option, not a virtual provider. That case was not
tested separately.

## Recommendation

**Alias inside real providers**, not the virtual provider and not both.

- The virtual provider fails the un-pinned path for every model-bound kind (check 2). Its only fix is
  the prompt re-pin, which misses synthetic, generate and compaction on sessions that never send a
  prompt (check 4). The resolve hook fires for all kinds but cannot cross providers.
- The alias inside a real provider answers every kind with no hooks and no plugin (`alias-in-backend`).
  It is the same fixed alias the re-pinned virtual model would become, without the holes.
- "Both" adds a provider that still needs the prompt re-pin to cover the cases it cannot cover. Not worth it.

Costs to decide on: an `auto` alias in each real provider shows up as several `auto` entries in the picker
(not tested in the UI). And an alias pins one upstream model ID, so it is only as current as that config.

What would change the answer: a virtual provider whose `title`/`compaction` hooks return a `result`
(the docs allow this, so the model is never called) and whose `generate` path is covered. None of this was
tested here.

## Commands run

```sh
# isolation: env honoured (run once, output redacted)
env -i HOME=<scratch>/mm-iso/home XDG_CONFIG_HOME=<...>/xdg-config XDG_DATA_HOME=<...>/xdg-data \
  XDG_STATE_HOME=<...> XDG_CACHE_HOME=<...> opencode debug paths
# every scenario (parallel; each isolated)
MM_WORK=<scratch>/mm-work ./scripts/run-all.sh
```

`debug config` without `--standalone` was run once early on as a probe. It tried to start the managed service
and stopped with "port already in use" (the user's own service, PID left untouched, still running). It made
no changes that I could find. All later calls used `--standalone` or a private `serve`.

## Isolation and real-config check

- Real config `~/.config/opencode`: the newest entry is `opencode.json` at 17:05:32 local. That predates this
  session (the data directory first showed 17:40 local). After all runs, nothing under the config had changed
  (checked with `os.walk` mtimes; `find -mmin` shows only that 17:05 entry).
- The stub and serve processes from this work were all stopped at scenario teardown.
- Committed evidence was scanned for home paths, usernames, emails and the server password. The only match was
  the placeholder `stub-key`, which is a fake key.

## Not verified

- TUI and desktop UI: the model picker, the `!` shell in the TUI (the API `session.shell` was used), and how
  duplicate `auto` entries would look.
- Real providers and real auth (claude-agent, Anthropic, Mellum). Only the OpenAI-compatible stub was used.
- The per-model `package`/`settings` on `Model.Info` (we only set provider-level settings).
- Same-provider `experimental.model.resolve` re-routing. No second live model in a virtual provider.
- The `title` and `compaction` `result` short-circuits, `retry`, and `http.*` hooks as mitigations.
- The title text in the UI (we saw the title request fail, not what the session was left titled).
- The managed background service. It was not used, on purpose.
- OpenCode 2.4.1 (the version MIT-110 cites). Results are for 2.4.4.
