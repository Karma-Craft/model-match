# 0002: The Classifier answers task questions; the core picks the model

Status: Accepted

Supersedes the earlier decision that the Classifier chooses the model from the Candidate list (MIT-114 decision 1). That decision was never written as an ADR here.

## Context

**model-match** routes across local and cloud **Backends**. An earlier decision had the **Classifier** choose a model from the whole admitted, healthy **Candidate** list, with each Candidate's **Tier**, location and cost, and the **Bias** rendered into its prompt.

The Classifier is d3, a local choice model. It can only see Candidate facts as longer option text. On a hand-labelled set:

- asking it "which model should run this?" matched the labels on 3 of 10 cases, and collapsed onto one answer;
- asking it about the task matched on 9-10 of 10 (MIT-170).

## Decision

- The Classifier answers two questions about the task, never about the models:
  - the **Band**: `routine`, `ordinary` or `hard`;
  - the **Deliverable**: a code change, an answer, or a document for people.
- Per question it returns a choice, per-option shares and a confidence.
- The Classifier sees no Candidate facts and no `bias`. Local details such as context length and quantization belong in Admission rules.
- The **Router core** maps the Band to a target Tier through `routing.bands`, then applies `bias` by rule over the admitted, healthy pool:
  - `balanced`: the lowest Tier at or above the target, local first at equal Tier;
  - `prefer-local`: a local Candidate may be one Tier below the target;
  - `best`: the highest Tier at or above the target.
  - The spec's selection rule fixes the cases this leaves open: no Candidate at the target, ties, and the target for a Prose Family.
- A document Deliverable routes to the **Prose Family**.
- The core works out the full **Route**: Backend, model and **Effort**.
- d3 runs as a local service on every machine, never as a cloud LLM. Machines too small for the 5 s budget use d3-lite.
- If the Classifier is down, times out or gives an invalid answer, the session takes a **Fallback** to the alias's **Backing model**.
- Today's rejection rules are frozen. A confidence cutoff is added only if a measurement shows confidence is reliable (MIT-178, MIT-180).
- The `bias` values, their meanings and the `balanced` default are unchanged.

## Consequences

- Routing given a Band is deterministic, so it can be tested with table and property tests (fast-check) on the pure mapping from Band × bias × pool to a Candidate.
- The Classifier's prompt doesn't change when Backends change, so adding a Backend needs no new measurement.
- The question wording is a measured artifact. Change it only together with a new benchmark run.
- Sufficiency is no longer the Classifier's judgment. A Family's capability is only its user-declared Tier.
- Open: d3's speed on small CPU-only machines and on Apple silicon has not been measured.
