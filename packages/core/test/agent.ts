import { Effect, Layer, Logger, Option, Stream } from "effect";
import {
  Admission,
  type Backend,
  type Candidate,
  type Classification,
  Classifier,
  type ClassifierError,
  type Family,
  Health,
  Host,
  HostError,
  isSettled,
  type ModelRef,
  type Route,
  Router,
  RouterAlias,
  Selection,
  type SelectionRequest,
} from "../src/index.ts";
import { noResources } from "./pool.ts";

export const alias: ModelRef = { providerID: "claude-agent", id: "auto" };
export const haiku: Route = {
  backend: "claude",
  family: "haiku",
  providerID: "claude-agent",
  id: "claude-haiku-4-5",
  variant: "low",
};
export const sonnet: Route = {
  backend: "claude",
  family: "sonnet",
  providerID: "claude-agent",
  id: "claude-sonnet-5",
  variant: "medium",
};
export const ownModel: ModelRef = { providerID: "openai", id: "gpt-6" };

export const fable: Route = {
  backend: "claude",
  family: "fable",
  providerID: "claude-agent",
  id: "claude-fable-5",
};

/** What the Classifier says of a routine task. Without a Prose Family, nothing more is asked. */
export const routine: Classification = {
  band: { choice: "routine", index: 0, ms: 1 },
  deliverable: Effect.die(new Error("the Deliverable was asked")),
};

export const family: Family = {
  name: "haiku",
  tier: 2,
  match: "claude-haiku-.*",
  efforts: ["low"],
  prose: false,
  enable: true,
};
const backend: Backend = { name: "claude", location: "cloud", families: [family] };
export const candidate: Candidate = {
  backend,
  family,
  providerID: haiku.providerID,
  id: haiku.id,
};

/**
 * An in-memory agent with a Router. There are two Candidates, the Classifier says `routine` and
 * selection answers with Haiku, unless a test says otherwise.
 */
export class Agent {
  readonly sessions = new Map<string, { model: ModelRef | undefined; prompts: number }>();
  readonly classified: string[] = [];
  readonly selections: SelectionRequest[] = [];
  readonly switches: { sessionID: string; ref: ModelRef }[] = [];
  readonly logs: string[] = [];
  classify: Effect.Effect<Classification, ClassifierError> = Effect.succeed(routine);
  pool: readonly Candidate[] = [candidate, { ...candidate, id: "claude-haiku-4" }];
  prose: readonly Candidate[] = [];
  /** What selection answers for a document. */
  documentRoute: Route = fable;
  backing: Route | undefined = sonnet;
  switchFails = false;

  /** What the user does in the model picker. */
  pick(sessionID: string, model: ModelRef | undefined) {
    this.sessions.set(sessionID, { prompts: 0, ...this.sessions.get(sessionID), model });
  }

  model(sessionID: string) {
    return this.sessions.get(sessionID)?.model;
  }

  /** A real user prompt: the adapter calls the Router, and then the agent admits the prompt. */
  prompt(sessionID: string, text = "fix the typo") {
    return Effect.gen({ self: this }, function* () {
      const router = yield* Router;
      const decision = yield* router.route(sessionID, text);
      const session = this.sessions.get(sessionID);
      if (session) session.prompts += 1;
      return Option.getOrUndefined(decision);
    });
  }

  run<A, E>(effect: Effect.Effect<A, E, Router>) {
    return Effect.runPromise(Effect.provide(effect, this.#layer()));
  }

  #layer() {
    const host = Layer.succeed(Host, {
      listModels: Effect.succeed([]),
      effectiveModel: (sessionID) =>
        Effect.sync(() => Option.fromUndefinedOr(this.sessions.get(sessionID)?.model)),
      hasUserHistory: (sessionID) =>
        Effect.sync(() => (this.sessions.get(sessionID)?.prompts ?? 0) > 0),
      switchModel: (sessionID, ref) =>
        Effect.suspend(() => {
          if (this.switchFails) {
            return Effect.fail(new HostError({ operation: "switchModel", message: "offline" }));
          }
          this.switches.push({ sessionID, ref });
          this.pick(sessionID, ref);
          return Effect.void;
        }),
      notify: () => Effect.void,
      activeConnection: () => Effect.succeed(Option.none()),
      probe: () => Effect.succeed({ ok: true, status: 200 }),
      report: Stream.empty,
    });
    const classifier = Layer.succeed(Classifier, {
      classify: (text) =>
        Effect.suspend(() => {
          this.classified.push(text);
          return this.classify;
        }),
    });
    const selection = Layer.succeed(Selection, {
      pool: Effect.sync(() => ({ band: this.pool, prose: this.prose })),
      isSettled: ({ band, prose }, request) => prose.length === 0 && isSettled(band, request, []),
      withEffort: (route, effort) => ({ ...route, variant: effort }),
      failover: () => Option.none(),
      tierOf: () => Option.none(),
      select: (_pool, request) => {
        this.selections.push(request);
        return request.deliverable === "document" ? this.documentRoute : haiku;
      },
    });
    const routerAlias = Layer.succeed(RouterAlias, {
      read: (ref) =>
        ref.providerID === alias.providerID && ref.id === alias.id
          ? Option.some(ref.variant === "max" ? { explicitEffort: "max" as const } : {})
          : Option.none(),
      backingModel: ({ explicitEffort }) =>
        Effect.sync(() =>
          Option.map(Option.fromUndefinedOr(this.backing), (route) =>
            explicitEffort === undefined ? route : { ...route, variant: explicitEffort },
          ),
        ),
    });
    const log = Logger.map(Logger.formatLogFmt, (line) => this.logs.push(line));
    return Router.layer.pipe(
      Layer.provide(Layer.mergeAll(classifier, selection, routerAlias, Health.layer([]))),
      Layer.provide(Admission.layer({})),
      Layer.provide([host, noResources]),
      Layer.merge(Logger.layer([log])),
    );
  }
}
