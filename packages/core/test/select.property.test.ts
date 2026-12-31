import { describe, test } from "bun:test";
import assert from "node:assert/strict";
import { Array as Arr } from "effect";
import * as fc from "fast-check";
import {
  type Backend,
  type Band,
  type Candidate,
  type RoutingConfig,
  selectForBand,
  type Tier,
} from "../src/index.ts";

const biases = ["prefer-local", "balanced", "best"] as const;
const tier = fc.constantFrom<Tier>(1, 2, 3, 4, 5);

/** Backends in declaration order, each with its Families in declaration order. */
const backends = fc
  .array(
    fc.record({
      location: fc.constantFrom<Backend["location"]>("local", "cloud"),
      tiers: fc.array(tier, { minLength: 1, maxLength: 4 }),
    }),
    { minLength: 1, maxLength: 4 },
  )
  .map((declared) =>
    declared.map(
      ({ location, tiers }, index): Backend => ({
        name: `backend-${index}`,
        location,
        families: tiers.map((familyTier, family) => ({
          name: `family-${family}`,
          tier: familyTier,
          match: "model",
          efforts: ["none"],
          prose: false,
          enable: true,
        })),
      }),
    ),
  );

/** Every Family of the Backends as a Candidate, so the order of the pool is declaration order. */
const poolOf = (declared: readonly Backend[]) => {
  const pool = declared.flatMap((backend) =>
    backend.families.map(
      (family): Candidate => ({ backend, family, providerID: backend.name, id: family.name }),
    ),
  );
  assert.ok(Arr.isArrayNonEmpty(pool));
  return pool;
};

const scenario = fc.record({
  pool: backends.map(poolOf),
  bands: fc.record({ routine: tier, ordinary: tier, hard: tier }),
  band: fc.constantFrom<Band>("routine", "ordinary", "hard"),
});

const pick = (
  pool: Arr.NonEmptyReadonlyArray<Candidate>,
  bands: RoutingConfig["bands"],
  band: Band,
  bias: RoutingConfig["bias"],
) => selectForBand(pool, { bias, bands, disabledEfforts: [] }, { band }).candidate;

const isLocal = ({ backend }: Candidate) => backend.location === "local";

describe("for any pool, target and Bias", () => {
  test("a non-empty pool always yields a Candidate of it", () => {
    fc.assert(
      fc.property(scenario, fc.constantFrom(...biases), ({ pool, bands, band }, bias) => {
        assert.ok(pool.includes(pick(pool, bands, band, bias)));
      }),
    );
  });

  test("the pick reaches the target if any Candidate does", () => {
    fc.assert(
      fc.property(scenario, fc.constantFrom(...biases), ({ pool, bands, band }, bias) => {
        const target = bands[band];
        fc.pre(pool.some(({ family }) => family.tier >= target));
        const picked = pick(pool, bands, band, bias);
        const exception =
          bias === "prefer-local" && isLocal(picked) && picked.family.tier === target - 1;
        assert.ok(picked.family.tier >= target || exception);
      }),
    );
  });

  test("prefer-local never picks above the Tier balanced picks", () => {
    fc.assert(
      fc.property(scenario, ({ pool, bands, band }) => {
        const preferred = pick(pool, bands, band, "prefer-local");
        const balanced = pick(pool, bands, band, "balanced");
        assert.ok(preferred.family.tier <= balanced.family.tier);
      }),
    );
  });

  test("a tie at one Tier goes to local, then Backend order, then Family order", () => {
    fc.assert(
      fc.property(scenario, fc.constantFrom(...biases), ({ pool, bands, band }, bias) => {
        const picked = pick(pool, bands, band, bias);
        const tied = pool.filter(({ family }) => family.tier === picked.family.tier);
        assert.equal(picked, tied.find(isLocal) ?? tied[0]);
      }),
    );
  });
});
