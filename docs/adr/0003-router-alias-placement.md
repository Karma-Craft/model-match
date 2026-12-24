# 0003: One Router alias, hosted by the first connected Backend

Status: Accepted

## Context

Users select one model, the **Router alias**, to let **model-match** pick a **Route**. The first plan was a virtual `model-match` provider with an `auto` model. A prototype on OpenCode showed that this fails (MIT-142):

- Requests that skip the prompt hook reach the fake endpoint and fail. These include titles, compaction, synthetic requests, generate requests, and sessions that never send a prompt.
- `experimental.model.resolve` cannot switch to another provider's model.

The alias therefore has to live inside a real provider. OpenCode has no "hidden but usable" model flag: `disabled` makes a model unusable. So an alias in every Backend would show several picker entries (MIT-117).

## Decision

- The OpenCode adapter adds exactly one `<provider>/auto` model, named "Model Router". It goes in the first connected Backend from the ordered list `adapters.opencode.alias.hosts`, which defaults to Backend declaration order.
- The alias routes across the whole admitted pool of local and cloud Backends.
- The host is chosen again on every catalog rebuild. If the host Backend disconnects, the alias moves to the next connected one.
- Un-pinned requests run on the host's **Backing model**, a real model, so they always work.
- The first prompt's `switchModel` moves the session to its Route, across providers if needed.
- No re-pin helper: the CLI stays read-only. An upgrade note is written only if an alias ID ever changes.

Rejected options:

- an alias per provider (it routes only within that provider);
- one alias with no failover (the entry vanishes when its Backend disconnects);
- an alias in every Backend (several picker entries);
- the virtual provider (un-pinned requests fail);
- a `modelmatch repin` command.

## Consequences

- The picker always shows one "Model Router" entry.
- While a host failover is active, the alias ID changes, for example from `claude-agent/auto` to `<local>/auto`. Sessions pin on their first prompt, so the cost is small.
- Existing users whose first host is Claude keep the `claude-agent/auto` ID, so their configs and sessions need no migration.
- The implementation must find a reliable "connected" signal inside the model transform. An acceptance test disconnects the host and checks that the alias moves.
