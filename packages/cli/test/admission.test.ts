import { expect, onTestFinished, test } from "bun:test";
import { join } from "node:path";
import { Resources, type Snapshot } from "@model-match/core";
import { Effect } from "effect";
import { backends, resolve } from "../src/commands.ts";
import type { BackendsData, ResolveData } from "../src/envelope.ts";
import { renderData } from "../src/text.ts";
import { config, makeHome } from "./modelmatch.ts";

/** The config with a local Family that requires these, and a Reserve. */
const requiring = (requires: Record<string, number>) => ({
  ...config,
  reserve: { unified: 12 },
  backends: {
    ...config.backends,
    mlx: {
      ...config.backends.mlx,
      families: { qwen: { tier: 4, match: "org/Qwen.*", requires } },
    },
  },
});

/** Runs a command in this process, on a machine that has this free. */
const on = async <A, E>(
  snapshot: Snapshot,
  requires: Record<string, number>,
  command: (models: string) => Effect.Effect<A, E, Resources>,
) => {
  const { home, modelsFile } = await makeHome(requiring(requires));
  const before = process.env.MODELMATCH_CONFIG;
  onTestFinished(() => {
    if (before === undefined) delete process.env.MODELMATCH_CONFIG;
    else process.env.MODELMATCH_CONFIG = before;
  });
  process.env.MODELMATCH_CONFIG = join(home, "config/model-match/config.json");
  return Effect.runPromise(
    command(modelsFile).pipe(Effect.provideService(Resources, { read: Effect.succeed(snapshot) })),
  );
};

const unified = (available: number) => ({ unified: { available, total: 48, unit: "GiB" } });

const request = {
  band: "ordinary",
  deliverable: undefined,
  bias: undefined,
  tier: undefined,
  effort: undefined,
} as const;

const missing = {
  reason: "insufficient-resource",
  resource: "unified",
  need: 35,
  available: 40,
  reserve: 12,
} as const;

test("resolve routes to a local Family that fits", async () => {
  const outcome = await on(unified(47), { unified: 35 }, (models) =>
    resolve({ ...request, models }),
  );
  expect((outcome.data as ResolveData).route?.family).toBe("qwen");
});

test("resolve says what a local Family that doesn't fit is missing", async () => {
  const outcome = await on(unified(40), { unified: 35 }, (models) =>
    resolve({ ...request, models }),
  );
  const { route, candidates, rejected } = outcome.data as ResolveData;
  expect(route?.family).toBe("sonnet");
  expect(candidates.map(({ family }) => family)).toEqual(["haiku", "sonnet"]);
  expect(rejected).toContainEqual({ backend: "mlx", family: "qwen", tier: 4, ...missing });
});

test.each([
  [{ need: 35, available: 34.96, reserve: 0 }, "need 35, available 34.9, Reserve 0"],
  [{ need: 35.01, available: 47, reserve: 12.04 }, "need 35.1, available 47, Reserve 12.1"],
  // An amount with one decimal is left as it is.
  [{ need: 1.1, available: 0.7, reserve: 0.3 }, "need 1.1, available 0.7, Reserve 0.3"],
])("the text never rounds a miss into a fit: %o", (amounts, expected) => {
  const data: ResolveData = {
    request: { band: "ordinary", deliverable: "change", bias: "balanced", tier: 4 },
    candidates: [],
    rejected: [{ backend: "mlx", family: "qwen", tier: 4, ...missing, ...amounts }],
  };
  expect(renderData("resolve", data)).toContain(expected);
});

test("backends gives the reason in place of the Candidate", async () => {
  const outcome = await on(unified(40), { unified: 35 }, (models) => backends({ models }));
  const [, mlx] = (outcome.data as BackendsData).backends;
  expect(mlx?.families).toEqual([
    { name: "qwen", tier: 4, efforts: ["none"], prose: false, enable: true, ...missing },
  ]);
});

test("a Family that requires a Resource nothing reads is rejected", async () => {
  const outcome = await on({}, { disk: 20 }, (models) => resolve({ ...request, models }));
  expect((outcome.data as ResolveData).rejected).toContainEqual({
    backend: "mlx",
    family: "qwen",
    tier: 4,
    reason: "resource-unreadable",
    resource: "disk",
  });
});

test("the binary checks the machine it runs on", async () => {
  // No machine has a reader for `disk`, so this holds wherever the test runs.
  const { modelsFile, run } = await makeHome(requiring({ cpu: 0, disk: 1 }));
  const { stdout, exitCode } = await run(["resolve", "--models", modelsFile, "--output", "text"]);
  expect(exitCode).toBe(0);
  expect(stdout).toContain("mlx/qwen  Tier 4  resource-unreadable (disk)");
});
