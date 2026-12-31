# 0003: One Router alias, hosted by the first connected Backend

Status: Accepted

## Context

Users select one model, the **Router alias**, to let **model-match** pick a **Route**. The first plan was a virtual `model-match` provider with an `auto` model. A prototype on OpenCode showed that this fails (MIT-142):

- Requests that skip the prompt hook reach the fake endpoint and fail. These include titles, compaction, synthetic requests, generate requests, and sessions that never send a prompt.
- `experimental.model.resolve` cannot switch to another provider's model.

The alias therefore has to live inside a real provider. OpenCode has no "hidden but usable" model flag: `disabled` makes a model unusable. So an alias in every Backend would show several picker entries (MIT-117).

## Decision

- The OpenCode adapter adds exactly one `<provider>/auto` model, named "Model Router", in the provider of the **Alias host**.
- The Alias host is the first connected Backend with a Backing model, taking the Backends listed in `adapters.opencode.alias.hosts` first, in list order, and then every other Backend in declaration order. The list sets priority and never excludes a Backend (decided 2026-12-24, so that a consumer that lists only its cloud Backend still fails over to a local one).
- The alias routes across the whole admitted pool of local and cloud Backends.
- The Alias host is chosen again on every catalog rebuild. If it disconnects, the alias moves to the next one in that order. If no Backend qualifies, no alias is added and the plugin shows one Notice.
- Un-pinned requests run on the Alias host's **Backing model**, a real model, so they always work.
- The first prompt's `switchModel` moves the session to its Route, across providers if needed.
- No re-pin helper: the CLI stays read-only. An upgrade note is written only if an alias ID ever changes.

Rejected options:

- an alias per provider (it routes only within that provider);
- one alias with no failover (the entry vanishes when its Backend disconnects);
- an alias in every Backend (several picker entries);
- the virtual provider (un-pinned requests fail);
- a `modelmatch repin` command.

## Consequences

- The picker shows one "Model Router" entry whenever any Backend is connected.
- While an Alias host failover is active, the alias ID changes, for example from `claude-agent/auto` to `<local>/auto`. Sessions pin on their first prompt, so the cost is small.
- The first consumer, migrating from an in-tree router whose alias already lived in its Claude provider, lists Claude first and so keeps the `claude-agent/auto` ID. Its configs and sessions need no migration.
- This reinterprets MIT-117's ordered list, which defaulted to declaration order, as a priority list followed by every other Backend. In v0.1.0 a user can't keep a declared Backend from hosting the alias. An `alias.exclude` list may be added later as a non-breaking change.
- The implementation must find a reliable "connected" signal inside the model transform. An acceptance test disconnects the Alias host and checks that the alias moves.
