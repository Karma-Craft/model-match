import { describe, expect, test } from "bun:test";
import {
  type AgentNames,
  type Backend,
  type Band,
  type Deliverable,
  type Effort,
  Host,
  type ListedModel,
  type RoutingConfig,
  Selection,
} from "../src/index.ts";
import { Array as Arr, Effect, Layer, Option, Stream } from "effect";
import { backend, catalog } from "./pool.ts";

const routing = {
  bias: "balanced",
  bands: { routine: 2, ordinary: 4, hard: 5 },
  disabledEfforts: [],
} as const;

const names: AgentNames = {
  providerFor: (name) => `${name}-agent`,
  variantFor: (name, effort) => `${name}:${effort}`,
};

const run = <A, E>(
  backends: readonly Backend[],
  models: readonly ListedModel[],
  use: Effect.Effect<A, E, Selection>,
  changes: Partial<RoutingConfig> = {},
) => {
  const host = Layer.succeed(Host, {
    listModels: Effect.succeed(models),
    effectiveModel: () => Effect.succeed(Option.none()),
    hasUserHistory: () => Effect.succeed(false),
    switchModel: () => Effect.void,
    notify: () => Effect.void,
    activeConnection: () => Effect.succeed(Option.none()),
    probe: () => Effect.succeed({ ok: true }),
    report: Stream.empty,
  });
  const config = { routing: { ...routing, ...changes }, backends };
  return Effect.runPromise(
    use.pipe(Effect.provide(Selection.layer(config, names).pipe(Layer.provide(host)))),
  );
};

/** The Route that a Band leads to, given what the agent lists. */
const select = (
  backends: readonly Backend[],
  models: readonly ListedModel[],
  band: Band,
  deliverable?: Deliverable,
  bias: RoutingConfig["bias"] = "balanced",
) =>
  run(
    backends,
    models,
    Effect.gen(function* () {
      const selection = yield* Selection;
      const pool = yield* selection.pool;
      if (!Arr.isReadonlyArrayNonEmpty(pool.band)) return undefined;
      const request = { band, ...(deliverable === undefined ? {} : { deliverable }) };
      return selection.select({ ...pool, band: pool.band }, request);
    }),
    { bias },
  );

const claude = backend("claude", {
  haiku: { tier: 2, efforts: ["low"] },
  sonnet: { tier: 4 },
  fable: { tier: 5, prose: true },
});
const { models } = catalog({ claude: ["haiku", "sonnet", "fable"] });

test("a Route has the agent's own names for the provider and the Effort", async () => {
  expect(await select([claude], models, "routine")).toEqual({
    backend: "claude",
    providerID: "claude-agent",
    family: "haiku",
    id: "haiku",
    variant: "claude:low",
  });
});

test("a Route without an Effort has no variant", async () => {
  expect(await select([claude], models, "ordinary")).toEqual({
    backend: "claude",
    providerID: "claude-agent",
    family: "sonnet",
    id: "sonnet",
  });
});

test.each([undefined, "change", "answer"] as const)(
  "a Prose Family is not picked when the Deliverable is %s",
  async (deliverable) => {
    expect(await select([claude], models, "hard", deliverable)).toMatchObject({ id: "sonnet" });
  },
);

describe("a document", () => {
  const writers = backend("claude", {
    sonnet: { tier: 4 },
    draft: { tier: 2, prose: true, efforts: ["low", "high"] },
    fable: { tier: 4, prose: true, efforts: ["low", "high"] },
    saga: { tier: 5, prose: true },
  });
  const listed = catalog({ claude: ["sonnet", "draft", "fable", "saga"] }).models;

  test.each<[Band, string, string | undefined]>([
    ["routine", "draft", "claude:low"],
    ["ordinary", "fable", "claude:high"],
    ["hard", "saga", undefined],
  ])("uses a %s task's target over the Prose Families: %s", async (band, id, variant) => {
    const route = await select([writers], listed, band, "document");
    expect([route?.id, route?.variant]).toEqual([id, variant]);
  });

  test("falls through to Band routing with no Prose Family Candidate", async () => {
    const withoutProse = listed.filter(({ id }) => id === "sonnet");
    expect(await select([writers], withoutProse, "routine", "document")).toMatchObject({
      id: "sonnet",
    });
  });

  test("is picked by the Bias too", async () => {
    const local = backend("mlx", { qwen: { tier: 3, prose: true } }, "local");
    const { models } = catalog({ claude: ["sonnet", "fable"], mlx: ["qwen"] });
    const cloud = backend("claude", { sonnet: { tier: 4 }, fable: { tier: 4, prose: true } });
    const route = await select([cloud, local], models, "ordinary", "document", "prefer-local");
    expect(route).toMatchObject({ id: "qwen" });
  });
});

test("the pool is empty when the agent lists no model of a Family", async () => {
  expect(await select([claude], [], "routine")).toBeUndefined();
});

describe("another Effort on a Route", () => {
  const route = { backend: "claude", providerID: "claude-agent", id: "opus", family: "opus" };
  const opus = backend("claude", { opus: { efforts: ["low", "high", "max"] } });
  const withEffort = (effort: Effort, disabled: readonly Effort[] = []) =>
    run(
      [opus],
      [],
      Effect.map(Selection, ({ withEffort }) =>
        withEffort({ ...route, variant: "claude:low" }, effort),
      ),
      { disabledEfforts: disabled },
    );

  test("is clamped to what the Family allows", async () => {
    expect(await withEffort("max")).toEqual({ ...route, variant: "claude:max" });
    expect(await withEffort("max", ["max"])).toEqual({ ...route, variant: "claude:high" });
  });

  test("leaves no variant when the Family allows none", async () => {
    expect(await withEffort("high", ["low", "high", "max"])).toEqual(route);
  });
});

test.each([
  ["config disables every level but none", ["low"], true],
  ["a level is left to choose", [], false],
] as const)("one Candidate is settled or not: %s", async (_name, disabled, settled) => {
  const haiku = backend("claude", { haiku: { efforts: ["none", "low"] } });
  const { models } = catalog({ claude: ["haiku"] });
  const result = await run(
    [haiku],
    models,
    Effect.gen(function* () {
      const { pool, isSettled } = yield* Selection;
      return isSettled(yield* pool, {});
    }),
    { disabledEfforts: disabled },
  );
  expect(result).toBe(settled);
});

test("a Prose Family Candidate leaves one Band Candidate unsettled", async () => {
  const both = backend("claude", { haiku: {}, fable: { prose: true } });
  const { models } = catalog({ claude: ["haiku", "fable"] });
  const result = await run(
    [both],
    models,
    Effect.gen(function* () {
      const { pool, isSettled } = yield* Selection;
      return isSettled(yield* pool, {});
    }),
  );
  expect(result).toBe(false);
});
