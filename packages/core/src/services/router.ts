import { Array as Arr, Context, Effect, Layer, Option, RcMap, Semaphore } from "effect";
import type { Band } from "../domain/band.ts";
import type { Deliverable } from "../domain/deliverable.ts";
import { type ModelRef, modelRef, type Route } from "../domain/model.ts";
import { type FallbackCause, RouteDecision } from "../domain/route-decision.ts";
import { Classifier, type ClassifierError } from "../ports/classifier.ts";
import { Host, type HostError } from "../ports/host.ts";
import { type AliasChoice, RouterAlias } from "./router-alias.ts";
import { Selection } from "./selection.ts";
import { SessionDecisions } from "./session-decisions.ts";

const sameModel = (a: ModelRef, b: ModelRef) =>
  a.providerID === b.providerID && a.id === b.id && a.variant === b.variant;

const make = Effect.gen(function* () {
  const host = yield* Host;
  const classifier = yield* Classifier;
  const selection = yield* Selection;
  const alias = yield* RouterAlias;
  const decisions = new SessionDecisions();
  // One lock per session with a prompt in progress, so concurrent first prompts share one decision.
  const locks = yield* RcMap.make({ lookup: (_sessionID: string) => Semaphore.make(1) });

  /** The user's choice of the Router alias, or none if the session runs on any other model. */
  const aliasChoice = (sessionID: string) =>
    Effect.map(host.effectiveModel(sessionID), Option.flatMap(alias.read));

  const fallback = Effect.fnUntraced(function* (choice: AliasChoice, cause: FallbackCause) {
    const backing = yield* alias.backingModel(choice);
    return Option.match(backing, {
      onNone: (): RouteDecision => RouteDecision.Skipped({ cause: "NoFallbackModel" }),
      onSome: (chosen) => RouteDecision.Fallback({ chosen, cause }),
    });
  });

  /** A decision keeps the error's tag at most, so the log is where its message is found. */
  const logError = ({ _tag, message }: ClassifierError) =>
    Effect.logWarning(message).pipe(Effect.annotateLogs("cause", _tag));

  const classifierFallback = (choice: AliasChoice, error: ClassifierError) =>
    Effect.andThen(logError(error), fallback(choice, error._tag));

  const decide = Effect.fnUntraced(function* (
    sessionID: string,
    promptText: string,
    choice: AliasChoice,
  ) {
    if (yield* host.hasUserHistory(sessionID)) {
      return RouteDecision.Skipped({ cause: "UserHistory" });
    }
    // There is nothing to classify, and the session still needs a Route.
    if (promptText.trim() === "") return yield* fallback(choice, "NoText");
    const pool = yield* selection.pool;
    const { band: candidates, prose } = pool;
    if (!Arr.isReadonlyArrayNonEmpty(candidates)) return yield* fallback(choice, "NoCandidates");
    const pick = (band: Band, deliverable?: Deliverable) =>
      selection.select(
        { band: candidates, prose },
        { band, ...choice, ...(deliverable === undefined ? {} : { deliverable }) },
      );
    const routed = (chosen: Route) => RouteDecision.Routed({ chosen });
    // Any Band gives the same Route here.
    if (selection.isSettled(pool, choice)) return routed(pick("ordinary"));
    return yield* classifier.classify(promptText).pipe(
      Effect.matchEffect({
        onFailure: (error) => classifierFallback(choice, error),
        onSuccess: ({ band, deliverable }) => {
          const forBand = pick(band.choice);
          if (prose.length === 0) return Effect.succeed(routed(forBand));
          const forDocument = pick(band.choice, "document");
          // The second question is only worth its time if the answer can change the Route.
          if (sameModel(forBand, forDocument)) return Effect.succeed(routed(forBand));
          return deliverable.pipe(
            Effect.map((answer) => (answer.choice === "document" ? forDocument : forBand)),
            // The Band was answered, so its pick stands.
            Effect.catch((error) => Effect.as(logError(error), forBand)),
            Effect.map(routed),
          );
        },
      }),
    );
  });

  const routeLocked = Effect.fnUntraced(function* (sessionID: string, promptText: string) {
    const choice = yield* aliasChoice(sessionID);
    const earlier = decisions.get(sessionID);
    // On its Route there is nothing to do, and on any other model the session is not ours.
    if (Option.isNone(choice)) return Option.none<RouteDecision>();
    const made = earlier ?? (yield* decide(sessionID, promptText, choice.value));
    const { explicitEffort } = choice.value;
    // An Effort chosen when the alias is picked again applies to the pinned model.
    const decision =
      earlier && made._tag !== "Skipped" && explicitEffort !== undefined
        ? { ...made, chosen: selection.withEffort(made.chosen, explicitEffort) }
        : made;
    decisions.set(sessionID, decision);
    // The user may have picked another model while the Classifier was answering. That choice wins.
    if (decision._tag !== "Skipped" && Option.isSome(yield* aliasChoice(sessionID))) {
      yield* host.switchModel(sessionID, modelRef(decision.chosen));
    }
    return earlier ? Option.none<RouteDecision>() : Option.some(decision);
  });

  const route = Effect.fn("Router.route")(
    function* (sessionID: string, promptText: string) {
      const lock = yield* RcMap.get(locks, sessionID);
      return yield* Semaphore.withPermit(lock, routeLocked(sessionID, promptText));
    },
    Effect.scoped,
    (effect, sessionID) => Effect.annotateLogs(effect, "sessionID", sessionID),
  );

  return { route };
});

/** Picks the model for each session on the Router alias. */
export class Router extends Context.Service<
  Router,
  {
    /**
     * Call on every real user prompt, before the agent runs it. A session's first prompt on the
     * alias is classified and pins the session to its Route.
     *
     * Returns the decision this prompt made: none if the session already had one, or runs on a
     * model the user picked.
     */
    readonly route: (
      sessionID: string,
      promptText: string,
    ) => Effect.Effect<Option.Option<RouteDecision>, HostError>;
  }
>()("@model-match/core/Router") {
  static readonly layer = Layer.effect(this, make);
}
