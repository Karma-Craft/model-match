import { expect, test } from "bun:test";
import {
  type AgentNames,
  type Backend,
  type Band,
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

/** The Route that a Band leads to, given what the agent lists. */
const select = (backends: readonly Backend[], models: readonly ListedModel[], band: Band) => {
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
  return Effect.runPromise(
    Effect.gen(function* () {
      const selection = yield* Selection;
      const pool = yield* selection.pool;
      return Arr.isReadonlyArrayNonEmpty(pool) ? selection.select(pool, { band }) : undefined;
    }).pipe(
      Effect.provide(Selection.layer({ routing, backends }, names).pipe(Layer.provide(host))),
    ),
  );
};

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
    id: "haiku",
    variant: "claude:low",
  });
});

test("a Route without an Effort has no variant", async () => {
  expect(await select([claude], models, "ordinary")).toEqual({
    backend: "claude",
    providerID: "claude-agent",
    id: "sonnet",
  });
});

test("a Prose Family is not in the pool", async () => {
  expect(await select([claude], models, "hard")).toMatchObject({ id: "sonnet" });
});

test("the pool is empty when the agent lists no model of a Family", async () => {
  expect(await select([claude], [], "routine")).toBeUndefined();
});
