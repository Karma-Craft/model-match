import { type Array as Arr, Context, Effect, Layer } from "effect";
import { type AgentNames, toRoute } from "../domain/agent-names.ts";
import type { Backend } from "../domain/backend.ts";
import { bandPool, resolveCandidates } from "../domain/candidates.ts";
import type { RoutingConfig } from "../domain/config.ts";
import type { Candidate, Route } from "../domain/model.ts";
import { type SelectionRequest, selectForBand } from "../domain/select.ts";
import { Host, type HostError } from "../ports/host.ts";

/** Turns what the Classifier said into a Route. */
export class Selection extends Context.Service<
  Selection,
  {
    /** The Candidates that Band routing may pick from right now. */
    readonly pool: Effect.Effect<readonly Candidate[], HostError>;
    /** Total: a pool with any Candidate always yields a Route. */
    readonly select: (
      pool: Arr.NonEmptyReadonlyArray<Candidate>,
      request: SelectionRequest,
    ) => Route;
  }
>()("@model-match/core/Selection") {
  /** Selects among the models that the agent lists at the time. */
  static readonly layer = (
    {
      routing,
      backends,
    }: { readonly routing: RoutingConfig; readonly backends: readonly Backend[] },
    names: AgentNames,
  ) =>
    Layer.effect(
      this,
      Effect.map(Host, ({ listModels }) => ({
        pool: Effect.map(
          listModels,
          (models) =>
            bandPool(resolveCandidates(backends, { models, providerFor: names.providerFor }))
              .candidates,
        ),
        select: (pool, request) => toRoute(selectForBand(pool, routing, request), names),
      })),
    );
}
