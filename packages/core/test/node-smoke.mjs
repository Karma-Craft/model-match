// Runs the built core bundle under Node: a failed import, call or assertion fails CI.
// Add a call here for each export the core gains.
import assert from "node:assert/strict";
import { Effect, Layer, Option, Stream } from "effect";
import {
  Classifier,
  ClassifierInvalidAnswer,
  ClassifierTimeout,
  ClassifierUnavailable,
  Clock,
  effortScale,
  Host,
  HostError,
  isTier,
  RouteDecision,
  Router,
  RouterAlias,
  Selection,
} from "../dist/index.js";

assert.equal(isTier(5), true);
assert.equal(isTier(6), false);
assert.deepEqual(effortScale, ["none", "low", "medium", "high", "max"]);
assert.equal(new HostError({ operation: "listModels", message: "offline" })._tag, "HostError");
for (const [ClassifierError, tag] of [
  [ClassifierUnavailable, "ClassifierUnavailable"],
  [ClassifierTimeout, "ClassifierTimeout"],
  [ClassifierInvalidAnswer, "ClassifierInvalidAnswer"],
]) {
  assert.equal(new ClassifierError({ message: "failed" })._tag, tag);
}
assert.ok((await Effect.runPromise(Clock.currentTimeMillis)) > 0);

// One first prompt, from the Router alias to its Route.
const chosen = { backend: "claude", providerID: "claude-agent", id: "claude-haiku-4-5" };
let model = { providerID: "claude-agent", id: "auto" };
const services = Layer.mergeAll(
  Layer.succeed(Host, {
    listModels: Effect.succeed([]),
    effectiveModel: () => Effect.succeed(Option.some(model)),
    hasUserHistory: () => Effect.succeed(false),
    switchModel: (_sessionID, ref) =>
      Effect.sync(() => {
        model = ref;
      }),
    notify: () => Effect.void,
    activeConnection: () => Effect.succeed(Option.none()),
    probe: () => Effect.succeed({ ok: true }),
    report: Stream.empty,
  }),
  Layer.succeed(Classifier, { classify: () => Effect.succeed({ band: "routine" }) }),
  Layer.succeed(Selection, { pool: Effect.succeed([{}]), select: () => chosen }),
  Layer.succeed(RouterAlias, {
    read: (ref) => (ref.id === "auto" ? Option.some({}) : Option.none()),
    backingModel: () => Effect.succeed(Option.none()),
  }),
);
const decision = await Effect.runPromise(
  Router.use((router) => router.route("s", "fix the typo")).pipe(
    Effect.provide(Router.layer.pipe(Layer.provide(services))),
  ),
);
assert.deepEqual(Option.getOrThrow(decision), RouteDecision.Routed({ chosen }));
assert.deepEqual(model, { providerID: "claude-agent", id: "claude-haiku-4-5" });
