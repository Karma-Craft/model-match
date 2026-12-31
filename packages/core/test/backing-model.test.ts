import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { type Backend, backingModel, type Effort, type Family } from "../src/index.ts";
import { backend, catalog, fullCatalog } from "./pool.ts";

const routing = {
  bias: "balanced",
  bands: { routine: 2, ordinary: 4, hard: 5 },
  disabledEfforts: [],
} as const;

const backing = (
  aliasHost: Backend,
  explicitEffort?: Effort,
  changes: Partial<Parameters<typeof backingModel>[2]> = {},
) =>
  backingModel(
    aliasHost,
    fullCatalog([aliasHost]),
    { ...routing, ...changes },
    explicitEffort === undefined ? {} : { explicitEffort },
  ).pipe(
    Option.map(({ candidate, effort }) => [candidate.id, effort ?? "no variant"]),
    Option.getOrUndefined,
  );

describe("the Backing model", () => {
  test.each<[string, Record<string, Partial<Family>>, string]>([
    [
      "at the ordinary Tier",
      { haiku: { tier: 2 }, sonnet: { tier: 4 }, opus: { tier: 5 } },
      "sonnet",
    ],
    ["at the lowest Tier above it", { haiku: { tier: 3 }, opus: { tier: 5 } }, "opus"],
    ["at the highest Tier below it", { small: { tier: 1 }, haiku: { tier: 3 } }, "haiku"],
    ["declared first at one Tier", { zeta: { tier: 4 }, alpha: { tier: 4 } }, "zeta"],
    [
      "that is not a Prose Family",
      { fable: { tier: 4, prose: true }, haiku: { tier: 2 } },
      "haiku",
    ],
    ["that is enabled", { sonnet: { tier: 4, enable: false }, haiku: { tier: 2 } }, "haiku"],
    ["that the agent lists", { sonnet: { tier: 4, match: "gpt" }, haiku: { tier: 2 } }, "haiku"],
  ])("is the Family %s", (_name, families, expected) => {
    expect(backing(backend("claude", families))?.[0]).toBe(expected);
  });

  test("follows the Tier config gives the ordinary Band", () => {
    const aliasHost = backend("claude", { haiku: { tier: 2 }, sonnet: { tier: 4 } });
    const bands = { routine: 4, ordinary: 2, hard: 4 } as const;
    expect(backing(aliasHost, undefined, { bands })?.[0]).toBe("haiku");
  });

  test.each(["prefer-local", "best"] as const)("is the balanced pick under %s", (bias) => {
    const aliasHost = backend(
      "mlx",
      { small: { tier: 3 }, mid: { tier: 4 }, big: { tier: 5 } },
      "local",
    );
    expect(backing(aliasHost, undefined, { bias })?.[0]).toBe("mid");
  });

  test("is none when the Alias host has no such Family", () => {
    const families = { opus: { enable: false }, fable: { prose: true }, haiku: { match: "gpt" } };
    expect(backing(backend("claude", families))).toBeUndefined();
  });

  test("is none when only another Backend lists the model", () => {
    const aliasHost = backend("claude", { sonnet: {} });
    expect(backingModel(aliasHost, catalog({ other: ["sonnet"] }), routing, {})).toEqual(
      Option.none(),
    );
  });

  test.each<[string, readonly Effort[], Effort | undefined, readonly Effort[], string]>([
    ["medium", ["low", "medium", "high"], undefined, [], "medium"],
    ["medium, clamped", ["low", "high"], undefined, [], "high"],
    ["medium, clamped to the levels left enabled", ["low", "medium"], undefined, ["medium"], "low"],
    ["no variant if the Family has no level", ["none"], undefined, [], "no variant"],
    ["the explicit one if it is allowed", ["low", "medium", "max"], "max", [], "max"],
    ["the explicit one, clamped, if it is not", ["low", "medium", "high"], "max", [], "high"],
  ])("runs at %s", (_name, efforts, explicitEffort, disabledEfforts, expected) => {
    const aliasHost = backend("claude", { sonnet: { efforts } });
    expect(backing(aliasHost, explicitEffort, { disabledEfforts })).toEqual(["sonnet", expected]);
  });
});
