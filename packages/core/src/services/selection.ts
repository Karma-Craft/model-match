import { type Array as Arr, Context, Effect, Layer, Option } from "effect";
import { type AgentNames, toRoute } from "../domain/agent-names.ts";
import type { Backend } from "../domain/backend.ts";
import { bandPool, resolveCandidates } from "../domain/candidates.ts";
import type { RoutingConfig } from "../domain/config.ts";
import type { Deliverable } from "../domain/deliverable.ts";
import type { Candidate, Route } from "../domain/model.ts";
import type { Effort } from "../domain/effort.ts";
import {
  effortFor,
  isSettled,
  poolFor,
  type SelectionRequest,
  selectForBand,
} from "../domain/select.ts";
import { effortScale } from "../domain/effort.ts";
import { failoverCandidate } from "../domain/failover.ts";
import type { Tier } from "../domain/tier.ts";
import { Admission } from "./admission.ts";
import { Host, type HostError } from "../ports/host.ts";
import type { AliasChoice } from "./router-alias.ts";

/** The Candidates to pick from: those Band routing may pick, and those of the Prose Families. */
export interface Pool {
  readonly band: readonly Candidate[];
  readonly prose: readonly Candidate[];
}

/** A Pool that a Route can be picked from. */
export interface RoutablePool extends Pool {
  readonly band: Arr.NonEmptyReadonlyArray<Candidate>;
}

/** Turns what the Classifier said into a Route. */
export class Selection extends Context.Service<
  Selection,
  {
    /** The admitted Candidates right now, those of Down Backends included. */
    readonly pool: Effect.Effect<Pool, HostError>;
    /**
     * Total: a routable pool always yields a Route. A document is picked from the Prose Families,
     * and by Band routing when they have no Candidate.
     */
    readonly select: (
      pool: RoutablePool,
      request: SelectionRequest & { readonly deliverable?: Deliverable },
    ) => Route;
    /** Whether every Band leads to the same Route, so that there is nothing to ask. */
    readonly isSettled: (pool: Pool, request: AliasChoice) => boolean;
    /** The same model with another Effort, clamped to what its Family allows. */
    readonly withEffort: (route: Route, effort: Effort) => Route;
    /**
     * Where a Failover from this Route goes, at the Route's Effort. A Prose Family's Route goes to
     * another Prose Family if one is in reach.
     */
    readonly failover: (
      pool: Pool,
      from: Route,
      isHealthy: (candidate: Candidate) => boolean,
    ) => Option.Option<Route>;
    /** The Tier of a Route's Family. */
    readonly tierOf: (route: Route) => Option.Option<Tier>;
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
      Effect.gen(function* () {
        const { listModels } = yield* Host;
        const { admit } = yield* Admission;
        const familyOf = (route: Route) =>
          backends
            .find(({ name }) => name === route.backend)
            ?.families.find(({ name }) => name === route.family);
        return {
          pool: Effect.gen(function* () {
            const resolution = resolveCandidates(backends, {
              models: yield* listModels,
              providerFor: names.providerFor,
            });
            const { candidates, rejected } = yield* admit(resolution.candidates);
            for (const { backend, family, reason } of rejected) {
              yield* Effect.logInfo(`backends.${backend}.families.${family}: ${reason}`);
            }
            // A local server's models are declared in the agent, so this is likely a mistake.
            for (const { backend, family, reason } of resolution.rejected) {
              const local = backends.some(
                ({ name, location }) => name === backend && location === "local",
              );
              if (local && reason === "not-in-agent-catalog") {
                yield* Effect.logWarning(`backends.${backend}.families.${family}: ${reason}`);
              }
            }
            return {
              band: bandPool({ ...resolution, candidates }).candidates,
              prose: candidates.filter(({ family }) => family.prose),
            };
          }),
          select: ({ band, prose }, request) => {
            const picked = poolFor(band, prose, request.deliverable);
            return toRoute(selectForBand(picked, routing, request), names);
          },
          // With a Prose Family, the Deliverable can still change the Route.
          isSettled: ({ band, prose }, request) =>
            prose.length === 0 && isSettled(band, request, routing.disabledEfforts),
          withEffort: (route, requested) => {
            const family = familyOf(route);
            if (!family) return route;
            const { variant: _replaced, ...model } = route;
            const effort = effortFor(family, requested, routing.disabledEfforts);
            return effort === undefined
              ? model
              : { ...model, variant: names.variantFor(route.backend, effort) };
          },
          failover: ({ band, prose }, from, isHealthy) => {
            const source = familyOf(from);
            if (!source) return Option.none();
            const within = (pool: readonly Candidate[]) =>
              failoverCandidate(pool.filter(isHealthy), source.tier);
            const sent =
              effortScale.find(
                (effort) =>
                  effort !== "none" && names.variantFor(from.backend, effort) === from.variant,
              ) ?? "none";
            return (
              source.prose ? Option.orElse(within(prose), () => within(band)) : within(band)
            ).pipe(
              Option.map((candidate) => {
                const effort = effortFor(candidate.family, sent, routing.disabledEfforts);
                return toRoute(effort === undefined ? { candidate } : { candidate, effort }, names);
              }),
            );
          },
          tierOf: (route) => Option.fromUndefinedOr(familyOf(route)?.tier),
        };
      }),
    );
}
