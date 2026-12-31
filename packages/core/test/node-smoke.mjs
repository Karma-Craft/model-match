// Runs the built core bundle under Node: a failed import, call or assertion fails CI.
// Add a call here for each export the core gains.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import {
  backingModel,
  bandPool,
  Classifier,
  ClassifierInvalidAnswer,
  ClassifierTimeout,
  ClassifierUnavailable,
  Clock,
  ConfigInvalid,
  ConfigNotFound,
  ConfigParseError,
  ConfigUnreadable,
  configFile,
  defaultTo,
  Effort,
  effortScale,
  Host,
  HostError,
  isTier,
  loadConfig,
  RouteDecision,
  Router,
  RouterAlias,
  resolveCandidates,
  SecretRef,
  Selection,
  selectForBand,
  Tier,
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

// A Band and the agent's model list, to a Candidate and an Effort.
const family = {
  tier: 4,
  match: "claude-.*",
  efforts: ["low", "high"],
  prose: false,
  enable: true,
};
const claude = { name: "claude", location: "cloud", families: [{ name: "sonnet", ...family }] };
const models = [{ providerID: "claude-agent", id: "claude-sonnet-5", variants: [] }];
const catalog = { models, providerFor: (backend) => `${backend}-agent` };
const routing = { bands: { routine: 2, ordinary: 4, hard: 5 }, disabledEfforts: [] };
const { candidates } = bandPool(resolveCandidates([claude], catalog));
const selected = selectForBand(candidates, routing, { band: "routine" });
assert.deepEqual([selected.candidate.id, selected.effort], ["claude-sonnet-5", "low"]);
assert.equal(Option.getOrThrow(backingModel(claude, catalog, routing, {})).effort, "high");

// The config schemas, and the loader with each of its errors.
const decode = (schema, value) => Schema.decodeUnknownSync(schema)(value);
assert.equal(decode(Tier, 5), 5);
assert.equal(decode(Effort, "max"), "max");
assert.deepEqual(decode(SecretRef, { env: "KEY" }), { env: "KEY" });
assert.deepEqual(decode(Schema.Struct({ a: Effort.pipe(defaultTo("low")) }), {}), { a: "low" });
assert.equal(decode(configFile({}), { backends: {} }).routing.bias, "balanced");

const dir = await mkdtemp(join(tmpdir(), "model-match-smoke-"));
try {
  const load = (path) => loadConfig({ adapters: {}, env: { MODELMATCH_CONFIG: path } });
  const file = async (name, text) => {
    await writeFile(join(dir, name), text);
    return join(dir, name);
  };
  const loaded = await Effect.runPromise(load(await file("valid.json", '{ "backends": {} }')));
  assert.equal(loaded.config.classifier.budgetMs, 5000);
  for (const [path, ConfigError] of [
    [join(dir, "missing.json"), ConfigNotFound],
    [dir, ConfigUnreadable],
    [await file("text.json", "text"), ConfigParseError],
    [await file("empty.json", "{}"), ConfigInvalid],
  ]) {
    assert.ok((await Effect.runPromise(Effect.flip(load(path)))) instanceof ConfigError);
  }
} finally {
  await rm(dir, { recursive: true });
}
