import { describe, expect, test } from "bun:test";
import {
  type AgentNames,
  type Backend,
  type Band,
  type Effort,
  Host,
  type ListedModel,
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
  disabledEfforts: readonly Effort[] = [],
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
  const config = { routing: { ...routing, disabledEfforts }, backends };
  return Effect.runPromise(
    use.pipe(Effect.provide(Selection.layer(config, names).pipe(Layer.provide(host)))),
  );
};

/** The Route that a Band leads to, given what the agent lists. */
const select = (backends: readonly Backend[], models: readonly ListedModel[], band: Band) =>
  run(
    backends,
    models,
    Effect.gen(function* () {
      const selection = yield* Selection;
      const pool = yield* selection.pool;
      return Arr.isReadonlyArrayNonEmpty(pool) ? selection.select(pool, { band }) : undefined;
    }),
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

test("a Prose Family is not in the pool", async () => {
  expect(await select([claude], models, "hard")).toMatchObject({ id: "sonnet" });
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
      disabled,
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
    disabled,
  );
  expect(result).toBe(settled);
});
