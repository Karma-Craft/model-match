import {
  Array as Arr,
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  RcMap,
  Semaphore,
  Stream,
} from "effect";
import type { Band } from "../domain/band.ts";
import type { Deliverable } from "../domain/deliverable.ts";
import type { Outage } from "../domain/health.ts";
import { type ModelRef, modelRef, type Route } from "../domain/model.ts";
import {
  type DecisionReport,
  type FallbackCause,
  type QuestionReading,
  RouteDecision,
} from "../domain/route-decision.ts";
import { type Answer, Classifier, type ClassifierError } from "../ports/classifier.ts";
import { Host, type HostError, type HostEvent } from "../ports/host.ts";
import { Admission } from "./admission.ts";
import { Health } from "./health.ts";
import { type AliasChoice, RouterAlias } from "./router-alias.ts";
import { type Pool, type RoutablePool, Selection } from "./selection.ts";
import { currentRoute, type SessionState, SessionStates } from "./session-states.ts";

type FailedRequest = Extract<HostEvent, { type: "request.failed" }>;

const sameModel = (a: ModelRef, b: ModelRef) =>
  a.providerID === b.providerID && a.id === b.id && a.variant === b.variant;

/** A decision, with the outage that it was diverted from. */
interface Decided {
  readonly decision: RouteDecision;
  readonly outage?: Outage;
}

const make = Effect.gen(function* () {
  const host = yield* Host;
  const classifier = yield* Classifier;
  const selection = yield* Selection;
  const alias = yield* RouterAlias;
  const health = yield* Health;
  const admission = yield* Admission;
  const sessions = new SessionStates();
  // One lock per session with work in progress, so concurrent first prompts share one decision.
  const locks = yield* RcMap.make({ lookup: (_sessionID: string) => Semaphore.make(1) });

  const locked = <A, E>(sessionID: string, effect: Effect.Effect<A, E>) =>
    Effect.scoped(
      Effect.flatMap(RcMap.get(locks, sessionID), (lock) => Semaphore.withPermit(lock, effect)),
    ).pipe(Effect.annotateLogs("sessionID", sessionID));

  /** The user's choice of the Router alias, or none if the session runs on any other model. */
  const aliasChoice = (sessionID: string) =>
    Effect.map(host.effectiveModel(sessionID), Option.flatMap(alias.read));

  /**
   * The outages of the pool's Backends that are Down, by Backend name, after any Probe that is due.
   * The Backend that just failed a request is not asked.
   */
  const downIn = Effect.fnUntraced(function* ({ band, prose }: Pool, failed?: string) {
    const names = new Set([...band, ...prose].map(({ backend }) => backend.name));
    if (failed !== undefined) names.delete(failed);
    yield* health.probe(names);
    const outages = yield* Effect.forEach(names, (name) =>
      Effect.map(
        health.outageOf(name),
        Option.map((outage) => [name, outage] as const),
      ),
    );
    return new Map(Arr.getSomes(outages));
  });

  /** One Notice for each move, which states any change of Tier. */
  const notifyMove = (title: string, why: string, from: Route, to: Route) => {
    const name = ({ backend, id }: Route) => `${backend}/${id}`;
    const before = Option.getOrUndefined(selection.tierOf(from));
    const after = Option.getOrUndefined(selection.tierOf(to));
    const tier = before === after ? "" : `, Tier ${before} → ${after}`;
    return host.notify({
      level: "warning",
      title: `Model Match ${title}`,
      message: `${why}: moved from ${name(from)} to ${name(to)}${tier}.`,
    });
  };

  const fallback = Effect.fnUntraced(function* (choice: AliasChoice, cause: FallbackCause) {
    const backing = yield* alias.backingModel(choice);
    return Option.match(backing, {
      onNone: (): Decided => ({
        decision: RouteDecision.Skipped({ cause: "NoFallbackModel" }),
      }),
      onSome: (chosen): Decided => ({ decision: RouteDecision.Fallback({ chosen, cause }) }),
    });
  });

  /** A decision keeps the error's tag at most, so the log is where its message is found. */
  const logError = ({ _tag, message }: ClassifierError) =>
    Effect.logWarning(message).pipe(Effect.annotateLogs("cause", _tag));

  const classifierFallback = (choice: AliasChoice, error: ClassifierError) =>
    Effect.andThen(logError(error), fallback(choice, error._tag));

  /**
   * Picks with the Down Backends in the pool, and diverts from a pick that is Down. The healthy
   * pool decides only when there is nowhere to divert to.
   */
  const divert = (
    pool: RoutablePool,
    healthy: RoutablePool,
    down: ReadonlyMap<string, Outage>,
    pick: (pool: RoutablePool) => Route,
  ): Decided => {
    const from = pick(pool);
    const outage = down.get(from.backend);
    if (!outage) return { decision: RouteDecision.Routed({ chosen: from }) };
    return Option.match(
      selection.failover(pool, from, ({ backend }) => !down.has(backend.name)),
      {
        onNone: () => ({ decision: RouteDecision.Routed({ chosen: pick(healthy) }) }),
        onSome: (chosen) => ({
          decision: RouteDecision.Diverted({ chosen, from, cause: outage.kind }),
          outage,
        }),
      },
    );
  };

  /** Notes what a question came to: its answer, or only the time it took to fail. */
  const noted = <A, E>(
    questions: QuestionReading[],
    question: QuestionReading["question"],
    ask: Effect.Effect<A, E>,
    answerOf: (result: A) => Answer<unknown>,
  ) =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      const result = yield* ask.pipe(
        Effect.tapError(() =>
          Effect.map(Clock.currentTimeMillis, (now) => {
            questions.push({ question, ms: now - started });
          }),
        ),
      );
      const { choice: _choice, ...answer } = answerOf(result);
      questions.push({ question, ...answer });
      return result;
    });

  const decide = Effect.fnUntraced(function* (
    sessionID: string,
    promptText: string,
    choice: AliasChoice,
    questions: QuestionReading[],
  ) {
    if (yield* host.hasUserHistory(sessionID)) {
      return { decision: RouteDecision.Skipped({ cause: "UserHistory" }) } as Decided;
    }
    // There is nothing to classify, and the session still needs a Route.
    if (promptText.trim() === "") return yield* fallback(choice, "NoText");
    const pool = yield* selection.pool;
    const down = yield* downIn(pool);
    const up = ({ backend }: { readonly backend: { readonly name: string } }) =>
      !down.has(backend.name);
    const healthyBand = pool.band.filter(up);
    if (!Arr.isReadonlyArrayNonEmpty(pool.band) || !Arr.isReadonlyArrayNonEmpty(healthyBand)) {
      return yield* fallback(choice, "NoCandidates");
    }
    const all: RoutablePool = { band: pool.band, prose: pool.prose };
    const healthy: RoutablePool = { band: healthyBand, prose: pool.prose.filter(up) };
    const picker = (band: Band, deliverable?: Deliverable) => (from: RoutablePool) =>
      selection.select(from, {
        band,
        ...choice,
        ...(deliverable === undefined ? {} : { deliverable }),
      });
    const routed = (pick: (pool: RoutablePool) => Route) => divert(all, healthy, down, pick);
    // Any Band gives the same Route here.
    if (selection.isSettled(all, choice)) return routed(picker("ordinary"));
    const asked = noted(questions, "difficulty", classifier.classify(promptText), (it) => it.band);
    return yield* asked.pipe(
      Effect.matchEffect({
        onFailure: (error) => classifierFallback(choice, error),
        onSuccess: ({ band, deliverable }) => {
          const forBand = picker(band.choice);
          if (all.prose.length === 0) return Effect.succeed(routed(forBand));
          const forDocument = picker(band.choice, "document");
          // The second question is only worth its time if the answer can change the Route.
          if (sameModel(forBand(all), forDocument(all))) return Effect.succeed(routed(forBand));
          return noted(questions, "deliverable", deliverable, (answer) => answer).pipe(
            Effect.map((answer) => (answer.choice === "document" ? forDocument : forBand)),
            // The Band was answered, so its pick stands.
            Effect.catch((error) => Effect.as(logError(error), forBand)),
            Effect.map(routed),
          );
        },
      }),
    );
  });

  /** The session's state from its first decision. A Divert is a Failover made before any request. */
  const stateOf = ({ decision }: Decided): SessionState => {
    if (decision._tag === "Skipped") return { moves: [], failedOver: false };
    if (decision._tag !== "Diverted") {
      return { route: decision.chosen, moves: [], failedOver: false };
    }
    const { from, chosen } = decision;
    return {
      route: from,
      moves: [{ to: chosen, backend: from.backend, held: true }],
      failedOver: true,
    };
  };

  /**
   * The moves a new turn keeps. It undoes those that were only for the last one, and those from a
   * Backend that is no longer Down, with every move made after one of them.
   */
  const keptMoves = Effect.fnUntraced(function* (moves: SessionState["moves"]) {
    const released = yield* Effect.forEach(moves, ({ backend, held }) =>
      Effect.map(health.outageOf(backend), (outage) => !held || Option.isNone(outage)),
    );
    const first = released.indexOf(true);
    return first < 0 ? moves : moves.slice(0, first);
  });

  /** Pins the session, unless the user has picked a model other than the one it was on. */
  const switchTo = (sessionID: string, route: Route) =>
    host.switchModel(sessionID, modelRef(route));

  /** A later prompt of a session that has a Route already. */
  const reroute = Effect.fnUntraced(function* (sessionID: string, state: SessionState) {
    // A Probe may Recover a Backend the session moved from, or find its server still stopped. It
    // takes a while, so it comes before the model is read: the user may pick another meanwhile.
    yield* health.probe(state.moves.filter(({ held }) => held).map(({ backend }) => backend));
    const model = yield* host.effectiveModel(sessionID);
    const choice = Option.flatMap(model, alias.read);
    const before = currentRoute(state);
    if (!state.route || !before) return;
    // Its Route after a move is as much ours as the Route itself. Any other model is the user's.
    const moved = Option.isSome(model) && sameModel(model.value, modelRef(before));
    if (Option.isNone(choice) && !moved) {
      state.moves = [];
      state.failedOver = false;
      state.left = undefined;
      return;
    }
    let { route, moves } = { route: state.route, moves: yield* keptMoves(state.moves) };
    state.failedOver = false;
    state.left = undefined;
    const effort = Option.getOrUndefined(choice)?.explicitEffort;
    // An Effort chosen when the alias is picked again applies to the pinned model.
    if (effort !== undefined) {
      route = selection.withEffort(route, effort);
      moves = moves.map((move) => ({ ...move, to: selection.withEffort(move.to, effort) }));
    }
    const after = currentRoute({ ...state, route, moves }) ?? route;
    if (Option.isSome(choice) || !sameModel(before, after)) yield* switchTo(sessionID, after);
    // Only now, so that a switch that failed is made again on the next prompt.
    state.route = route;
    state.moves = moves;
  });

  const routeLocked = Effect.fnUntraced(function* (
    sessionID: string,
    promptText: string,
    decided?: (report: DecisionReport) => Effect.Effect<void>,
  ) {
    const earlier = sessions.get(sessionID);
    if (earlier) {
      yield* reroute(sessionID, earlier);
      return Option.none<RouteDecision>();
    }
    const choice = yield* aliasChoice(sessionID);
    // On any other model the session is not ours.
    if (Option.isNone(choice)) return Option.none<RouteDecision>();
    const questions: QuestionReading[] = [];
    const started = yield* Clock.currentTimeMillis;
    const made = yield* decide(sessionID, promptText, choice.value, questions);
    if (decided) {
      const ms = (yield* Clock.currentTimeMillis) - started;
      yield* decided({ decision: made.decision, questions, ms }).pipe(
        Effect.catchCause((cause) => Effect.logWarning(cause)),
      );
    }
    const state = stateOf(made);
    sessions.set(sessionID, state);
    const route = currentRoute(state);
    // The user may have picked another model while the Classifier was answering. That choice wins.
    if (route && Option.isSome(yield* aliasChoice(sessionID))) {
      yield* switchTo(sessionID, route);
      const { decision } = made;
      if (decision._tag === "Diverted") {
        const why = `Backend ${decision.from.backend} is Down (${decision.cause})`;
        yield* notifyMove("Divert", why, decision.from, decision.chosen);
      }
    }
    return Option.some(made.decision);
  });

  const route = Effect.fn("Router.route")(
    (
      sessionID: string,
      promptText: string,
      decided?: (report: DecisionReport) => Effect.Effect<void>,
    ) => locked(sessionID, routeLocked(sessionID, promptText, decided)),
  );

  /** Moves the session off the Backend that failed it, if its kind asks for that. */
  const failover = Effect.fnUntraced(function* ({
    sessionID,
    backend,
    model,
    compaction,
    ...failure
  }: FailedRequest) {
    const classified = yield* health.failed(backend, failure);
    if (Option.isNone(classified) || classified.value.failover === false) return false;
    const { kind, failover, outage } = classified.value;
    // Its retry sends the request as it was built, so to the Backend that failed it.
    if (compaction) return false;
    const state = sessions.get(sessionID);
    if (!state?.route) return false;
    const from = currentRoute(state) ?? state.route;
    const isOn = (route: Route) =>
      Effect.map(
        host.effectiveModel(sessionID),
        (now) => Option.isSome(now) && sameModel(now.value, modelRef(route)),
      );
    if (state.failedOver) {
      // Another request of the model this turn left is sent again, where the session is now. Only
      // twice, as a compaction that passes for one would be sent to that model over and over.
      const { left } = state;
      if (left?.backend !== backend || left.id !== model || !(yield* isOn(from))) return false;
      return left.resends++ < 2;
    }
    // A request of another model says nothing about the session's.
    if (from.backend !== backend || from.id !== model) return false;
    const pool = yield* selection.pool;
    const down = yield* downIn(pool, backend);
    // The target is measured from the pinned Route, so that moves never add up to a Tier drift.
    const target = selection.failover(
      pool,
      state.route,
      (candidate) => candidate.backend.name !== backend && !down.has(candidate.backend.name),
    );
    // Asked last, so that a model the user has just picked is not replaced.
    if (Option.isNone(target) || !(yield* isOn(from))) return false;
    const to = target.value;
    yield* switchTo(sessionID, to);
    state.moves = [...state.moves, { to, backend, held: failover === true && !!outage }];
    state.failedOver = true;
    state.left = { backend, id: model, resends: 0 };
    yield* notifyMove("Failover", `A request to ${backend} failed (${kind})`, from, to);
    return true;
  });

  const handle = (event: HostEvent) => {
    switch (event.type) {
      case "request.failed": {
        const { answer } = event;
        const moved = locked(event.sessionID, failover(event)).pipe(
          Effect.catchCause((cause) => Effect.as(Effect.logWarning(cause), false)),
          Effect.flatMap((retry) => answer?.(retry) ?? Effect.void),
        );
        // Not waited for: one session's Failover must not hold up another's.
        return Effect.asVoid(Effect.forkScoped(moved));
      }
      case "connection.changed":
        // In order, so that each reading of the login is compared with the one before it.
        return health.loginChanged(event.backend);
      case "request.completed":
        return admission.completed(event.backend, event.model);
    }
  };

  yield* host.report.pipe(Stream.runForEach(handle), Effect.forkScoped);

  return { route };
});

/** Picks the model for each session on the Router alias, and moves it off a failing Backend. */
export class Router extends Context.Service<
  Router,
  {
    /**
     * Call on every real user prompt, before the agent runs it: it starts a turn. A session's first
     * prompt on the alias is classified and pins the session to its Route.
     *
     * Returns the decision this prompt made: none if the session already had one, or runs on a
     * model the user picked.
     *
     * `decided` is told of that decision before it is applied, and the prompt waits for it.
     */
    readonly route: (
      sessionID: string,
      promptText: string,
      decided?: (report: DecisionReport) => Effect.Effect<void>,
    ) => Effect.Effect<Option.Option<RouteDecision>, HostError>;
  }
>()("@model-match/core/Router") {
  static readonly layer = Layer.effect(this, make);
}
