import { describe, expect, test } from "bun:test";
import { Array as Arr } from "effect";
import {
  type Backend,
  type Band,
  bandPool,
  type Effort,
  resolveCandidates,
  selectForBand,
  type Tier,
} from "../src/index.ts";
import { loadJson } from "./config-file.ts";
import { backend, catalog, fullCatalog } from "./pool.ts";

const bands = { routine: 2, ordinary: 4, hard: 5 } as const;
const routingDefaults = { bias: "balanced", bands, disabledEfforts: [] } as const;

/** Selects from every Family of these Backends. */
const select = (
  backends: readonly Backend[],
  request: { band: Band; explicitEffort?: Effort },
  routing: Partial<Parameters<typeof selectForBand>[1]> = {},
) => {
  const { candidates } = bandPool(resolveCandidates(backends, fullCatalog(backends)));
  if (!Arr.isReadonlyArrayNonEmpty(candidates)) throw new Error("The pool is empty");
  return selectForBand(candidates, { ...routingDefaults, ...routing }, request);
};

describe("balanced picks the lowest Tier at or above the target, else the highest below it", () => {
  const pick = (tiers: readonly Tier[], band: Band, routing?: Parameters<typeof select>[2]) => {
    const families = Object.fromEntries(tiers.map((tier) => [`tier-${tier}`, { tier }]));
    return select([backend("claude", families)], { band }, routing).candidate.family.tier;
  };

  test.each<[Band, readonly Tier[], Tier]>([
    ["routine", [1, 2, 3, 4, 5], 2],
    ["ordinary", [1, 2, 3, 4, 5], 4],
    ["hard", [1, 2, 3, 4, 5], 5],
    ["routine", [1, 5, 3], 3],
    ["routine", [1, 5], 5],
    ["ordinary", [3, 5], 5],
    ["ordinary", [1, 3, 2], 3],
    ["hard", [2, 4, 3], 4],
    ["hard", [1], 1],
    ["routine", [1], 1],
  ])("%s, from Tiers %p: Tier %p", (band, tiers, expected) => {
    expect(pick(tiers, band)).toBe(expected);
    expect(pick(tiers.toReversed(), band)).toBe(expected);
  });

  test("the target is the one config gives the Band", () => {
    const routing = { bands: { routine: 1, ordinary: 3, hard: 4 } } as const;
    expect(pick([1, 2, 3, 4, 5], "routine", routing)).toBe(1);
    expect(pick([1, 2, 3, 4, 5], "ordinary", routing)).toBe(3);
    expect(pick([1, 2, 3, 4, 5], "hard", routing)).toBe(4);
  });
});

describe("a tie at one Tier", () => {
  const picked = (...backends: Backend[]) => {
    const { candidate } = select(backends, { band: "ordinary" });
    return `${candidate.backend.name}/${candidate.family.name}`;
  };
  const four = { tier: 4 } as const;

  test.each([
    [
      "goes to a local Backend first",
      [backend("claude", { sonnet: four }), backend("mlx", { qwen: four }, "local")],
      "mlx/qwen",
    ],
    [
      "then to the Backend declared first",
      [backend("zeta", { z: four }), backend("alpha", { a: four })],
      "zeta/z",
    ],
    [
      "also between local Backends",
      [backend("zeta", { z: four }, "local"), backend("alpha", { a: four }, "local")],
      "zeta/z",
    ],
    [
      "then to the Family declared first",
      [backend("claude", { sonnet: four, fable: four })],
      "claude/sonnet",
    ],
    [
      "below the target goes to a local Backend first too",
      [backend("claude", { haiku: { tier: 2 } }), backend("mlx", { qwen: { tier: 2 } }, "local")],
      "mlx/qwen",
    ],
  ])("%s", (_name, backends, expected) => {
    expect(picked(...backends)).toBe(expected);
  });

  test("is the only time local comes first", () => {
    const claude = backend("claude", { sonnet: four });
    expect(picked(claude, backend("mlx", { qwen: { tier: 5 } }, "local"))).toBe("claude/sonnet");
    expect(picked(claude, backend("mlx", { qwen: { tier: 3 } }, "local"))).toBe("claude/sonnet");
  });
});

/** The picked Candidate, as `cloud 4` or `local 3`. Each Tier given is one Family. */
const pickBy = (
  bias: "prefer-local" | "best",
  band: Band,
  cloud: readonly Tier[],
  local: readonly Tier[] = [],
) => {
  const families = (tiers: readonly Tier[]) =>
    Object.fromEntries(tiers.map((tier) => [`tier-${tier}`, { tier }]));
  const backends = [backend("claude", families(cloud)), backend("mlx", families(local), "local")];
  const { candidate } = select(backends, { band }, { bias });
  return `${candidate.backend.location} ${candidate.family.tier}`;
};

describe("best picks the highest Tier in the pool", () => {
  test.each<[Band, readonly Tier[], readonly Tier[], string]>([
    ["routine", [1, 2, 3, 4, 5], [], "cloud 5"],
    ["hard", [1, 3, 2], [], "cloud 3"],
    ["routine", [2, 4], [3], "cloud 4"],
    ["routine", [5], [5], "local 5"],
  ])("%s, from cloud %p and local %p: %s", (band, cloud, local, expected) => {
    expect(pickBy("best", band, cloud, local)).toBe(expected);
  });
});

describe("prefer-local", () => {
  test.each<[string, Band, readonly Tier[], readonly Tier[], string]>([
    ["a local one Tier below beats cloud at the target", "ordinary", [4], [3], "local 3"],
    ["a local two Tiers below does not", "ordinary", [4], [2], "cloud 4"],
    ["a local Tier-5 never beats a cloud Tier-2 on a routine task", "routine", [2], [5], "cloud 2"],
    ["a local above the target wins up to balanced's Tier", "routine", [5], [4], "local 4"],
    ["the lowest local Tier in reach wins", "ordinary", [5], [5, 4, 3], "local 3"],
    ["a local at the target beats a cloud above it", "ordinary", [5], [4], "local 4"],
    ["no local in reach leaves balanced's pick", "hard", [2, 4], [1], "cloud 4"],
    ["with only local below the reach, balanced decides", "hard", [], [1, 2], "local 2"],
  ])("%s", (_name, band, cloud, local, expected) => {
    expect(pickBy("prefer-local", band, cloud, local)).toBe(expected);
  });
});

describe("Effort", () => {
  const effort = (
    efforts: readonly Effort[],
    request: Parameters<typeof select>[1],
    disabledEfforts: readonly Effort[] = [],
  ) => {
    const selected = select([backend("claude", { sonnet: { efforts } })], request, {
      disabledEfforts,
    });
    return "effort" in selected ? selected.effort : "no variant";
  };
  const every = ["none", "low", "medium", "high", "max"] as const;

  test.each<[Band, Effort]>([
    ["routine", "low"],
    ["ordinary", "medium"],
    ["hard", "high"],
  ])("a %s task asks for %s", (band, expected) => {
    expect(effort(every, { band })).toBe(expected);
  });

  test.each<[string, readonly Effort[], Band, Effort | "no variant"]>([
    ["up to the nearest level", ["high", "max"], "routine", "high"],
    ["down to the nearest level", ["none", "low"], "hard", "low"],
    ["to the nearer of two levels", ["low", "max"], "hard", "max"],
    ["to the higher level on a tie", ["low", "high"], "ordinary", "high"],
    ["to the higher level on a tie, in any declared order", ["high", "low"], "ordinary", "high"],
    ["to the higher level on a tie of two steps", ["none", "max"], "ordinary", "max"],
    ["to none, which sends no variant", ["none", "high"], "routine", "no variant"],
    ["and sends no variant if the Family supports only none", ["none"], "hard", "no variant"],
    ["and sends no variant if the Family supports no level", [], "hard", "no variant"],
  ])("is clamped %s", (_name, efforts, band, expected) => {
    expect(effort(efforts, { band })).toBe(expected);
  });

  test.each<[string, readonly Effort[], readonly Effort[], Effort | "no variant"]>([
    ["is skipped for the nearest one left", ["low", "medium", "max"], ["medium"], "low"],
    ["is skipped for the higher one on a tie", ["low", "medium", "high"], ["medium"], "high"],
    ["the Family does not support changes nothing", ["low", "medium"], ["max"], "medium"],
    ["leaves no variant if it was the last one", ["medium"], ["medium"], "no variant"],
  ])("a disabled level %s", (_name, efforts, disabled, expected) => {
    expect(effort(efforts, { band: "ordinary" }, disabled)).toBe(expected);
  });

  test.each<[string, Effort, readonly Effort[], readonly Effort[], Effort | "no variant"]>([
    ["replaces the Band's", "max", every, [], "max"],
    ["is clamped to the Family", "max", ["low", "medium"], [], "medium"],
    ["is clamped to the levels left enabled", "max", every, ["max"], "high"],
    ["can be none, which sends no variant", "none", every, [], "no variant"],
    ["of none is clamped too", "none", ["low", "high"], [], "low"],
  ])("an explicit Effort %s", (_name, explicitEffort, efforts, disabled, expected) => {
    expect(effort(efforts, { band: "routine", explicitEffort }, disabled)).toBe(expected);
  });
});

describe("the cloud Backend of the spec's example config", () => {
  const family = (name: string, tier: Tier, efforts: readonly Effort[]) => ({
    tier,
    match: `claude-${name}-(?<version>\\d+(?:-\\d+)?)`,
    efforts,
  });
  const config = {
    routing: { disabledEfforts: ["max"] },
    backends: {
      claude: {
        location: "cloud",
        families: {
          haiku: family("haiku", 2, ["low", "medium", "high"]),
          sonnet: family("sonnet", 4, ["low", "medium", "high", "max"]),
          opus: { ...family("opus", 5, ["low", "medium", "high", "max"]), enable: false },
          fable: { ...family("fable", 4, ["low", "medium", "high"]), prose: true },
        },
      },
    },
  };
  const listed = catalog({
    claude: [
      "claude-fable-5",
      "claude-haiku-4",
      "claude-haiku-4-5",
      "claude-opus-5",
      "claude-sonnet-4-5",
      "claude-sonnet-5",
    ],
  });

  test.each<[Band, string, Effort]>([
    ["routine", "claude-haiku-4-5", "low"],
    ["ordinary", "claude-sonnet-5", "medium"],
    ["hard", "claude-sonnet-5", "high"],
  ])("serves a %s task with %s at %s", async (band, id, effort) => {
    const { backends, routing } = (await loadJson(config)).config;
    const { candidates } = bandPool(resolveCandidates(backends, listed));
    if (!Arr.isReadonlyArrayNonEmpty(candidates)) throw new Error("The pool is empty");
    const selected = selectForBand(candidates, routing, { band });
    expect([selected.candidate.id, selected.effort]).toEqual([id, effort]);
  });
});
