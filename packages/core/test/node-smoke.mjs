// Runs the built core bundle under Node: a failed import, call or assertion fails CI.
// Add a call here for each export the core gains.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import {
  Admission,
  classifyFailure,
  downUntil,
  failoverCandidate,
  failureKindsOf,
  Health,
  loginFixed,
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
  classifierClient,
  configFile,
  configJsonSchema,
  cutPrompt,
  defaultFailureKindNames,
  defaultTo,
  Effort,
  effortScale,
  FailureKinds,
  Host,
  HostError,
  isSettled,
  isTier,
  loadConfig,
  poolFor,
  RouteDecision,
  Resources,
  resourcesFrom,
  Router,
  RouterAlias,
  resolveCandidates,
  SecretRef,
  Selection,
  selectForBand,
  shortfall,
  httpProbe,
  liveReaders,
  liveResources,
  maskedUrl,
  probeOf,
  probeTimeoutMs,
  describeProbeFailure,
  readableResources,
  runProbe,
  nodeSystem,
  readCpu,
  readLinuxMemory,
  readUnified,
  Tier,
  toRoute,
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
  Layer.succeed(Classifier, {
    classify: () => Effect.succeed({ band: { choice: "routine", index: 0, ms: 1 } }),
  }),
  Layer.succeed(Selection, {
    pool: Effect.succeed({
      band: [{ backend: { name: "claude" } }, { backend: { name: "claude" } }],
      prose: [],
    }),
    select: () => chosen,
    isSettled: () => false,
    withEffort: (route) => route,
  }),
  Layer.succeed(RouterAlias, {
    read: (ref) => (ref.id === "auto" ? Option.some({}) : Option.none()),
    backingModel: () => Effect.succeed(Option.none()),
  }),
);
const unread = Layer.succeed(Resources, { read: Effect.succeed({}) });
const reports = [];
const decided = (report) => Effect.sync(() => reports.push(report));
const decision = await Effect.runPromise(
  Router.use((router) => router.route("s", "fix the typo", decided)).pipe(
    Effect.provide(
      Router.layer.pipe(
        Layer.provide(Health.layer([])),
        Layer.provide(Admission.layer({}).pipe(Layer.provide(unread))),
        Layer.provide(services),
      ),
    ),
  ),
);
assert.deepEqual(Option.getOrThrow(decision), RouteDecision.Routed({ chosen }));
assert.deepEqual(model, { providerID: "claude-agent", id: "claude-haiku-4-5" });
assert.deepEqual(
  reports.map(({ questions }) => questions.map(({ question, index }) => [question, index])),
  [[["difficulty", 0]]],
);

// A failed request, to its kind, its Down and a Failover target.
const unreachable = classifyFailure(failureKindsOf(), { connection: "refused" });
assert.deepEqual([unreachable.name, unreachable.failover], ["unreachable", true]);
assert.equal(Option.getOrThrow(downUntil(unreachable.down, 1000)), 31_000);
assert.equal(loginFixed(Option.none(), Option.some({ id: "a", needsAuth: false })), true);
const near = { backend: { location: "local" }, family: { tier: 3 } };
assert.equal(Option.getOrThrow(failoverCandidate([near], 4)), near);

// Admission, with its rule, the resident rule and the live readers.
const needy = (requires) => ({
  backend: { name: "mlx" },
  family: { name: "q", requires },
  id: "q",
});
const free = { ram: { available: 10, total: 16, unit: "GiB" } };
const admission = Admission.layer({ ram: 4 }).pipe(
  Layer.provide(Layer.succeed(Resources, { read: Effect.succeed(free) })),
);
await Effect.runPromise(
  Effect.gen(function* () {
    const { admit, completed } = yield* Admission;
    const big = needy({ ram: 7 });
    assert.equal((yield* admit([big])).rejected[0].reason, "insufficient-resource");
    yield* completed("mlx", "q");
    assert.deepEqual((yield* admit([big])).candidates, [big]);
  }).pipe(Effect.provide(admission)),
);
assert.equal(Option.getOrThrow(shortfall({ disk: 1 }, free, {})).reason, "resource-unreadable");
const read = (layer) => Effect.runPromise(Resources.use((r) => r.read).pipe(Effect.provide(layer)));
const machine = await read(liveResources);
assert.ok(machine.cpu.total > 0);
// Only a Mac can show that its reader understands the real output of `sysctl` and `vm_stat`.
if (process.platform === "darwin") {
  const { unified } = machine;
  assert.ok(unified, "unified memory is unreadable");
  assert.ok(unified.total > 0 && unified.available > 0, JSON.stringify(unified));
  assert.ok(unified.available <= unified.total, JSON.stringify(unified));
}
assert.deepEqual(liveReaders, [readUnified, readLinuxMemory, readCpu]);
// On a system where every reading fails, only the cores are left.
const fails = () => Promise.reject(new Error("unreadable"));
const bare = { ...nodeSystem, platform: "linux", readFile: fails, readDir: fails, run: fails };
assert.deepEqual(Object.keys(await read(resourcesFrom(liveReaders, bare))), ["cpu"]);
const failed = await Effect.runPromise(
  Health.use((health) => health.failed("claude", { status: 401 })).pipe(
    Effect.provide(
      Health.layer([{ name: "claude", location: "cloud", families: [] }]).pipe(
        Layer.provide(
          Layer.succeed(Host, { activeConnection: () => Effect.succeed(Option.none()) }),
        ),
      ),
    ),
  ),
);
assert.equal(Option.getOrThrow(failed).kind, "auth");

// A local Backend's Probe: derived, run over HTTP, and masked before it is shown.
const served = { server: { api: "openai-compatible", baseURL: "http://127.0.0.1:9/v1" } };
const derived = Option.getOrThrow(probeOf(served));
assert.deepEqual(derived, { url: "http://127.0.0.1:9/v1/models", timeoutMs: probeTimeoutMs });
assert.equal(maskedUrl("http://127.0.0.1:9/a?key=s"), "http://127.0.0.1:9/a?***");
assert.equal((await Effect.runPromise(httpProbe(derived))).ok, false);
const probed = createServer((_request, response) => response.end("{}"));
await new Promise((resolve) => probed.listen(0, "127.0.0.1", resolve));
try {
  const url = `http://127.0.0.1:${probed.address().port}`;
  const ran = await Effect.runPromise(httpProbe({ url, timeoutMs: 1000, bearer: "b" }));
  assert.deepEqual(ran, { ok: true, status: 200 });
} finally {
  probed.close();
}
const report = await Effect.runPromise(runProbe(derived, { probe: httpProbe }, {}));
assert.equal(report.ok, false);
assert.ok(describeProbeFailure(report).startsWith("GET http://127.0.0.1:9/v1/models: "));
assert.deepEqual(readableResources, ["ram", "vram", "unified", "cpu"]);
const mlx = { name: "mlx", location: "local", families: [], ...served };
await Effect.runPromise(
  Effect.gen(function* () {
    const health = yield* Health;
    yield* health.probe(["mlx"]);
    assert.equal(Option.getOrThrow(yield* health.outageOf("mlx")).kind, "unreachable");
  }).pipe(
    Effect.provide(
      Health.layer([mlx]).pipe(
        Layer.provide(
          Layer.succeed(Host, {
            activeConnection: () => Effect.succeed(Option.none()),
            probe: httpProbe,
          }),
        ),
      ),
    ),
  ),
);

// The Classifier client, with each way a request can end.
assert.equal(cutPrompt("🔥".repeat(1001)), `${"🔥".repeat(600)}\n…\n${"🔥".repeat(400)}`);
let respond;
const server = createServer((_request, response) => respond(response));
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
try {
  const classify = (key = "test-key") =>
    Classifier.use((classifier) => classifier.classify("fix the typo")).pipe(
      Effect.provide(
        classifierClient(
          {
            url: `http://127.0.0.1:${server.address().port}`,
            model: "m",
            key: { env: "KEY" },
            budgetMs: 1000,
          },
          { KEY: key },
        ),
      ),
    );
  const route = { type: "choice", choice: "o3", probabilities: { o3: 1, o2: 0, o1: 0 } };
  respond = (response) => response.end(JSON.stringify({ model: "m", answers: { route } }));
  const { band, deliverable } = await Effect.runPromise(classify());
  assert.equal(band.choice, "hard");
  assert.deepEqual(band.shares, [0, 0, 1]);
  assert.equal((await Effect.runPromise(deliverable)).choice, "document");

  const failure = async (next, key) => {
    respond = next;
    return Effect.runPromise(Effect.flip(classify(key)));
  };
  for (const [next, tag] of [
    [(response) => response.writeHead(503).end(), "ClassifierUnavailable"],
    [(response) => response.destroy(), "ClassifierUnavailable"],
    [
      (response) => {
        response.writeHead(200, { "Content-Length": "9" });
        response.write("{", () => response.destroy());
      },
      "ClassifierUnavailable",
    ],
    [(response) => response.end(" ".repeat(1_048_577)), "ClassifierUnavailable"],
    [(response) => response.end("text"), "ClassifierInvalidAnswer"],
    [() => {}, "ClassifierTimeout"],
  ]) {
    assert.equal((await failure(next))._tag, tag);
  }
  const unsendable = await failure(() => {}, "one\ntwo");
  assert.equal(unsendable._tag, "ClassifierUnavailable");
  assert.ok(!`${unsendable.stack}`.includes("two"));
} finally {
  server.close();
  server.closeAllConnections();
}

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
const routing = {
  bias: "balanced",
  bands: { routine: 2, ordinary: 4, hard: 5 },
  disabledEfforts: [],
};
const { candidates } = bandPool(resolveCandidates([claude], catalog));
const selected = selectForBand(candidates, routing, { band: "routine" });
assert.deepEqual([selected.candidate.id, selected.effort], ["claude-sonnet-5", "low"]);
assert.equal(Option.getOrThrow(backingModel(claude, catalog, routing, {})).effort, "high");

assert.equal(poolFor(candidates, [], "document"), candidates);
assert.equal(isSettled(candidates, {}, []), false);
assert.equal(isSettled(candidates, { explicitEffort: "low" }, []), true);

// The same, in the agent's own names.
const names = { ...catalog, variantFor: (_backend, effort) => `${effort}-effort` };
const route = {
  backend: "claude",
  family: "sonnet",
  providerID: "claude-agent",
  id: "claude-sonnet-5",
};
assert.deepEqual(toRoute(selected, names), { ...route, variant: "low-effort" });
const lister = Layer.succeed(Host, { listModels: Effect.succeed(models) });
const live = Selection.layer({ routing, backends: [claude] }, names).pipe(
  Layer.provide(Admission.layer({}).pipe(Layer.provide(unread))),
  Layer.provide(lister),
);
await Effect.runPromise(
  Effect.gen(function* () {
    const selection = yield* Selection;
    const pool = yield* selection.pool;
    const hard = { ...route, variant: "high-effort" };
    assert.deepEqual(selection.select(pool, { band: "hard" }), hard);
  }).pipe(Effect.provide(live)),
);

// The config schemas, and the loader with each of its errors.
const decode = (schema, value) => Schema.decodeUnknownSync(schema)(value);
assert.equal(decode(Tier, 5), 5);
assert.equal(decode(Effort, "max"), "max");
assert.deepEqual(decode(SecretRef, { env: "KEY" }), { env: "KEY" });
assert.deepEqual(decode(Schema.Struct({ a: Effort.pipe(defaultTo("low")) }), {}), { a: "low" });
assert.equal(decode(configFile({}), { backends: {} }).routing.bias, "balanced");
assert.deepEqual(decode(FailureKinds, { other: {} }), { other: {} });
assert.equal(defaultFailureKindNames.at(-1), "other");
assert.equal(configJsonSchema({}).additionalProperties, false);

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
