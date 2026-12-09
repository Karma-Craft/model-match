# Glossary

Domain terms for **model-match**, an OpenCode plugin that routes sessions across local and cloud LLM **Backends** and admits a local **Backend** only when the host can run its model.

## Model Match

**model-match**:
The OpenCode plugin that picks a model for each session from every registered **Backend**.
_Avoid_: Model Router, modular router, model-router provider

**Router core**:
The agent-neutral part of **model-match** that holds **Backends**, admission and routing policy.
_Avoid_: engine, library, SDK

**Agent adapter**:
The layer that binds the **Router core** to one coding agent, starting with OpenCode.
_Avoid_: integration, connector, plugin (alone)

**Router alias**:
The single `model-router/auto` model a user selects to let **model-match** choose a **Route**.
_Avoid_: auto model, Model Router provider

**Backend**:
One LLM source **model-match** can route to, local or cloud, named generically (such as `claude` or `mlx`) and mapped by each **Agent adapter** to that agent's own provider.
_Avoid_: provider (reserved for an agent's own concept), engine

**Route**:
The **Backend**, model and effort **model-match** pins a session to.
_Avoid_: pin, routing decision

**Classifier**:
The local decision model that picks a **Candidate** and **Effort** for a session's first prompt.
_Avoid_: D3, decision server, judge

**Candidate**:
A model the **Classifier** may choose for a **Route**: one current release per **Family** of a **Backend**.
_Avoid_: option, eligible model

**Family**:
A named line of models within one **Backend**, such as Opus or Sonnet, whose newest release stands for it.
_Avoid_: model line, series

**Tier**:
A **Family**'s position in its **Backend**'s ordering; equal tiers across **Backends** are interchangeable for **Failover**.
_Avoid_: rank, level, class

**Backing model**:
The model the **Router alias** stands in for when no **Route** is classified, taken from its preferred **Family**.
_Avoid_: default model, base model

**Effort**:
The reasoning level a **Route** sets on its model, kept only where the model supports it.
_Avoid_: variant, reasoning effort, thinking level

**Fallback**:
A **Route** to the **Backing model** taken because the **Classifier** failed or gave no usable answer.
_Avoid_: default route, degrade

**Failover**:
Moving a session's **Route** to another healthy **Backend** at the same **Tier** after a failed request, at most once per turn.
_Avoid_: retry, switch, fallback

**Divert**:
A **Failover** made before a new session's first request because its **Backend** is already **Down**.
_Avoid_: pre-emptive failover, skip

**Down**:
The health state of a **Backend** after a failover-worthy failure, lasting until its **Cooldown** ends or its login is fixed.
_Avoid_: unhealthy, offline, unavailable

**Cooldown**:
The fixed period a **Backend** stays **Down** unless it **Recovers** earlier.
_Avoid_: backoff, timeout

**Recovery**:
A **Down** **Backend** becoming healthy again, which also releases the **Failovers** that moved away from it.
_Avoid_: reset, heal

**Ownership**:
**model-match**'s claim on a session, held while it runs the **Router alias** or its **Route** and lost when the user picks another model.
_Avoid_: control, managed session

**Notice**:
The user-facing warning **model-match** emits on each **Failover** or **Divert**.
_Avoid_: alert, toast, event
