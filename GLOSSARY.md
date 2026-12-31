# Glossary

Domain terms for **model-match**, a router for coding agents (OpenCode first). It routes sessions across local and cloud LLM **Backends**, and admits a local **Backend** only when the machine can run its model.

## Model Match

**model-match**:
The project: a **Router core** plus **Agent adapters** that pick a model for each session from every declared **Backend**.
_Avoid_: Model Router, modular router, model-router provider

**Router core**:
The agent-neutral part of **model-match** that holds **Backends**, **Admission**, health and routing policy, with no agent imports.
_Avoid_: engine, library, SDK

**Agent adapter**:
The layer that binds the **Router core** to one coding agent: the OpenCode plugin first, plus the read-only `modelmatch` CLI.
_Avoid_: integration, connector, plugin (alone)

**Router alias**:
The one `<host-provider>/auto` model, named "Model Match", that a user selects to let **model-match** choose a **Route**. It lives in the **Alias host**'s provider, and routes across every admitted **Family** of every healthy **Backend**.
_Avoid_: auto model, Model Router (its old name), Model Match provider, Model Router provider, `model-router/auto`, `model-match/auto`

**Alias host**:
The **Backend** whose agent provider holds the **Router alias**: the first connected one with a **Backing model**, taking the Backends listed in `alias.hosts` first and then the rest in declaration order.
_Avoid_: host (alone), alias provider

**Backend**:
One LLM source **model-match** can route to, declared as pure data with a `local` or `cloud` location. It is named generically (such as `claude` or `mlx`), and each **Agent adapter** maps it to that agent's own provider.
_Avoid_: provider (reserved for an agent's own concept), engine

**Route**:
The **Backend**, model and **Effort** **model-match** pins a session to.
_Avoid_: pin, routing decision

**Classifier**:
The local decision model that answers questions about a session's first prompt (its **Band** and **Deliverable**). It never sees **Candidates** or the **Bias**, and never picks the model.
_Avoid_: D3, decision server, judge

**Band**:
The **Classifier**'s answer to how difficult a task is (`routine`, `ordinary` or `hard`), which config maps to a target **Tier**.
_Avoid_: difficulty level, complexity

**Deliverable**:
The **Classifier**'s answer to what a task will produce: a code or configuration change, an answer, or a document for people. A document routes to a **Prose Family**.
_Avoid_: output type, task kind

**Candidate**:
A model the **Router core** may pick for a **Route**: the newest release, in the agent's model list, of an enabled, admitted **Family** of a healthy **Backend**.
_Avoid_: option, eligible model

**Family**:
A named line of models within one **Backend**, such as Opus or Sonnet, declared with a **Tier**, a model-ID pattern and supported **Efforts**. Its newest matching release stands for it.
_Avoid_: model line, series

**Prose Family**:
A **Family** marked `prose` that serves document **Deliverables** and is skipped for **Band** routing.
_Avoid_: writing model, docs model

**Tier**:
A **Family**'s capability level on one shared scale from 1 to 5 (5 most capable), declared by the user in config, so **Backends** are comparable for routing and **Failover**.
_Avoid_: rank, level, class

**Resource**:
A measurable machine capacity, read through the **Router core**'s Resources port and named by an open id; well-known ids are `ram`, `vram`, `unified`, `disk` and `cpu`.
_Avoid_: hardware, metric, memory (alone)

**Requires**:
What a local **Family** needs from each **Resource**, in that Resource's unit (GiB, or logical cores for `cpu`), declared in config; cloud **Families** declare none.
_Avoid_: memoryGiB, footprint, requirements

**Reserve**:
The amount of a **Resource** a machine holds back from **Admission**, set per machine, per **Resource**, in that Resource's unit.
_Avoid_: budget, headroom, buffer

**Admission**:
The routing-time check that lets a local **Backend**'s **Family** become a **Candidate** only while the machine's current **Resources**, minus each **Reserve**, cover its **Requires**, or while its model is resident (it served a request in the last 10 minutes).
_Avoid_: gating, eligibility, capacity check

**Failure kind**:
A named category of failed request (by default auth, quota, rate-limit, overloaded, unreachable or other) with a fixed effect composed from closed primitives: how long the **Backend** stays **Down** and whether to **Failover**.
_Avoid_: error type, error class

**Probe**:
A cheap reachability request, by default `GET {baseURL}/models`, that a local **Backend** answers so its health is known without an LLM request. It runs on demand with a short cache, and its pass **Recovers** only an unreachable **Down**.
_Avoid_: ping, health check

**Bias**:
The user's global setting for how the **Router core** trades local against cloud when picking a **Candidate** for a target **Tier**: `prefer-local`, `balanced` (default) or `best`. `prefer-local` may pick a local **Candidate** one **Tier** below the target, but never one above the Tier `balanced` would pick.
_Avoid_: preference, mode, routing policy

**Backing model**:
The real model of the **Alias host** that the **Router alias** stands in for, used for un-pinned requests and **Fallback**. It is derived by rule (the `balanced` pick for the `ordinary` **Band**'s **Tier** among the Alias host's **Families**), never configured.
_Avoid_: default model, base model

**Effort**:
The reasoning level a **Route** sets on its model, on one fixed scale (none, low, medium, high, max), clamped to what the **Family** supports.
_Avoid_: variant, reasoning effort, thinking level

**Fallback**:
A **Route** to the **Backing model** taken because the **Classifier** failed, timed out or gave an invalid answer, because no **Candidate** was available, or because the first prompt had no text to classify.
_Avoid_: default route, degrade

**Failover**:
Moving a session's **Route** to another healthy **Backend** at the same **Tier**, else one **Tier** away (preferring the higher), after a failed request, at most once per turn.
_Avoid_: retry, switch, fallback

**Divert**:
A **Failover** made before a new session's first request because its **Backend** is already **Down**.
_Avoid_: pre-emptive failover, skip

**Down**:
The health state of a **Backend** after a failure whose **Failure kind** takes it down, lasting until its **Cooldown** ends or it **Recovers**.
_Avoid_: unhealthy, offline, unavailable

**Cooldown**:
The fixed period a **Backend** stays **Down** unless it **Recovers** earlier.
_Avoid_: backoff, timeout

**Recovery**:
A **Down** **Backend** becoming healthy again (through a fixed login, the end of its **Cooldown**, or a passing **Probe**), which also releases the **Failovers** that moved away from it.
_Avoid_: reset, heal

**Ownership**:
**model-match**'s claim on a session, held while it runs the **Router alias** or its **Route** and lost when the user picks another model.
_Avoid_: control, managed session

**Notice**:
The user-facing warning **model-match** emits on each **Failover** or **Divert**, when no **Backend** can be the **Alias host**, or when an invalid config turns routing off.
_Avoid_: alert, toast, event

**Host port**:
The **Router core**'s interface to an agent, implemented by each **Agent adapter**: the agent capabilities the core calls (listing models, switching a session's model, showing a **Notice**, running a **Probe**) and the events the agent reports (failed and completed requests, login changes).
_Avoid_: host (alone), agent API

**SecretRef**:
A config value that points at a secret instead of holding it: an environment variable name or an absolute file path, never the secret itself.
_Avoid_: secret, credential, key (alone)

**Preset**:
A ready-made, CI-validated **Backend** fragment shipped with **model-match**, copied into config by the user and never applied by default.
_Avoid_: template, default, profile
