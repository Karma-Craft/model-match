import { Deferred, Effect, Layer, Logger, Option, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import {
  Admission,
  type Backend,
  type Connection,
  Classifier,
  type Failure,
  Health,
  Host,
  HostError,
  type HostEvent,
  type ModelRef,
  type Notice,
  type ProbeRequest,
  type ProbeResult,
  type Route,
  Resources,
  Router,
  RouterAlias,
  type RoutingConfig,
  Selection,
  type Snapshot,
} from "../src/index.ts";
import { backend, fullCatalog } from "./pool.ts";

export const alias: ModelRef = { providerID: "claude-agent", id: "auto" };
const names = {
  providerFor: (name: string) => `${name}-agent`,
  variantFor: (_: string, e: string) => e,
};
const routing: RoutingConfig = {
  bias: "balanced",
  bands: { routine: 2, ordinary: 4, hard: 5 },
  disabledEfforts: [],
};

export const claude = backend("claude", {
  haiku: { tier: 2 },
  sonnet: { tier: 4, efforts: ["low", "medium"] },
});
export const other = backend("other", { big: { tier: 4, efforts: ["low"] }, mid: { tier: 3 } });
/** `claude` with Tiers 2 and 4, and `other` with a Tier 4 and a Tier 3. */
export const twoBackends = [claude, other];

export const backingRoute: Route = {
  backend: "claude",
  family: "sonnet",
  providerID: "claude-agent",
  id: "sonnet",
  variant: "medium",
};

/** An in-memory agent that reports failed requests and logins, with a Router on a test clock. */
export class OutageAgent {
  readonly sessions = new Map<string, { model: ModelRef; prompts: number }>();
  readonly connections = new Map<string, Connection>();
  readonly notices: Notice[] = [];
  classified = 0;
  switchFails = false;
  /** What the machine has free, and what it keeps free. */
  resources: Snapshot = {};
  /** How often the machine was read. */
  reads = 0;
  reserve: Readonly<Record<string, number>> = {};
  /** How a Probe is run. It passes unless a test says otherwise. */
  probe: (request: ProbeRequest) => Effect.Effect<ProbeResult> = () => Effect.succeed({ ok: true });
  /** Where a Probe's bearer is read from. */
  env: Readonly<Record<string, string>> = {};
  readonly logs: string[] = [];
  /** Which of the models the agent lists. */
  listed: (model: { readonly providerID: string }) => boolean = () => true;
  /** Runs when the core lists the models. */
  onList = () => {};
  /** Holds back the next reading of a login, which answers what it was when asked. */
  holdLogin: Deferred.Deferred<void> | undefined;
  readonly #events = Effect.runSync(Queue.unbounded<HostEvent>());

  constructor(readonly backends: readonly Backend[] = twoBackends) {}

  pick(sessionID: string, model: ModelRef) {
    this.sessions.set(sessionID, { prompts: 0, ...this.sessions.get(sessionID), model });
  }

  /** `<providerID>/<id>` of the model a session is on, with its variant. */
  on(sessionID: string) {
    const model = this.sessions.get(sessionID)?.model;
    return model && [`${model.providerID}/${model.id}`, model.variant].filter(Boolean).join("#");
  }

  /** A real user prompt. A session that does not exist yet is on the alias. */
  prompt(sessionID: string) {
    return Effect.gen({ self: this }, function* () {
      if (!this.sessions.has(sessionID)) this.pick(sessionID, alias);
      const router = yield* Router;
      const decision = yield* router.route(sessionID, "a task");
      const session = this.sessions.get(sessionID);
      if (session) session.prompts += 1;
      return Option.getOrUndefined(decision);
    });
  }

  /** A request of the session's model fails. Says whether the agent is to send it again. */
  fail(
    sessionID: string,
    failure: Failure = { status: 401 },
    model?: { backend: string; id: string },
    compaction?: true,
  ) {
    return Effect.gen({ self: this }, function* () {
      const current = this.sessions.get(sessionID)?.model;
      const answered = yield* Deferred.make<boolean>();
      yield* Queue.offer(this.#events, {
        type: "request.failed",
        sessionID,
        backend: model?.backend ?? current?.providerID.replace("-agent", "") ?? "claude",
        model: model?.id ?? current?.id ?? "",
        ...failure,
        ...(compaction && { compaction }),
        answer: (retry) => Effect.asVoid(Deferred.succeed(answered, retry)),
      });
      return yield* Deferred.await(answered);
    });
  }

  /** A request of a model succeeded, and the core has taken note when this returns. */
  complete(sessionID: string, backend: string, model: string) {
    return Effect.gen({ self: this }, function* () {
      yield* Queue.offer(this.#events, { type: "request.completed", sessionID, backend, model });
      yield* this.#taken();
    });
  }

  /** Events are taken in order, so the answer to this one comes after every earlier one. */
  #taken() {
    return this.fail("nobody", {}, { backend: "undeclared", id: "" });
  }

  /** Reports a changed login, without waiting for the core to have read it. */
  changeLogin(backendName: string, connection: Connection) {
    this.connections.set(backendName, connection);
    return Queue.offer(this.#events, { type: "connection.changed", backend: backendName });
  }

  /** The agent says a login may have changed, and the core has read it when this returns. */
  login(backendName: string, connection: Connection | undefined) {
    return Effect.gen({ self: this }, function* () {
      if (connection) this.connections.set(backendName, connection);
      else this.connections.delete(backendName);
      yield* Queue.offer(this.#events, { type: "connection.changed", backend: backendName });
      yield* this.#taken();
    });
  }

  run<A, E>(effect: Effect.Effect<A, E, Router>) {
    return Effect.runPromise(
      effect.pipe(Effect.provide(this.#layer()), Effect.provide(TestClock.layer())),
    );
  }

  #layer() {
    const host = Layer.succeed(Host, {
      listModels: Effect.sync(() => {
        this.onList();
        return fullCatalog(this.backends).models.filter(this.listed);
      }),
      effectiveModel: (sessionID) =>
        Effect.sync(() => Option.fromUndefinedOr(this.sessions.get(sessionID)?.model)),
      hasUserHistory: (sessionID) =>
        Effect.sync(() => (this.sessions.get(sessionID)?.prompts ?? 0) > 0),
      switchModel: (sessionID, ref) =>
        Effect.suspend(() => {
          if (this.switchFails) {
            return Effect.fail(new HostError({ operation: "switchModel", message: "offline" }));
          }
          this.pick(sessionID, ref);
          return Effect.void;
        }),
      notify: (notice) => Effect.sync(() => void this.notices.push(notice)),
      activeConnection: (name) =>
        Effect.suspend(() => {
          const connection = Option.fromUndefinedOr(this.connections.get(name));
          const held = this.holdLogin;
          this.holdLogin = undefined;
          return held ? Effect.as(Deferred.await(held), connection) : Effect.succeed(connection);
        }),
      probe: (request) => Effect.suspend(() => this.probe(request)),
      report: Stream.fromQueue(this.#events),
    });
    const classifier = Layer.succeed(Classifier, {
      classify: () =>
        Effect.sync(() => {
          this.classified += 1;
          return {
            band: { choice: "ordinary" as const, index: 1, ms: 1 },
            deliverable: Effect.die(new Error("the Deliverable was asked")),
          };
        }),
    });
    const routerAlias = Layer.succeed(RouterAlias, {
      read: (ref) =>
        ref.id === "auto"
          ? Option.some(ref.variant === "low" ? { explicitEffort: "low" as const } : {})
          : Option.none(),
      backingModel: () => Effect.succeed(Option.some(backingRoute)),
    });
    const resources = Layer.succeed(Resources, {
      read: Effect.sync(() => {
        this.reads += 1;
        return this.resources;
      }),
    });
    return Router.layer.pipe(
      Layer.provide([
        classifier,
        routerAlias,
        Selection.layer({ routing, backends: this.backends }, names),
        Health.layer(this.backends, this.env),
      ]),
      // After the services that use it, so that the Router and Selection share what is resident.
      Layer.provide(Layer.suspend(() => Admission.layer(this.reserve))),
      Layer.provide([host, resources]),
      Layer.merge(Logger.layer([Logger.map(Logger.formatLogFmt, (line) => this.logs.push(line))])),
    );
  }
}
