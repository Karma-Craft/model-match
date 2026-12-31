import { describe, test } from "bun:test";
import assert from "node:assert/strict";
import { Array as Arr, Effect, Layer } from "effect";
import * as fc from "fast-check";
import {
  type Backend,
  type Band,
  type Candidate,
  type Deliverable,
  type RoutingConfig,
  Selection,
  selectForBand,
  type Tier,
  Admission,
} from "../src/index.ts";
import { fullCatalog, lister, noResources } from "./pool.ts";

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

/** Backends where any Family may be a Prose Family, and at least one is not. */
const withProse = fc
  .tuple(backends, fc.array(fc.boolean(), { minLength: 16, maxLength: 16 }))
  .map(([declared, prose]) =>
    declared.map((backend, index) => ({
      ...backend,
      families: backend.families.map((family, at) => ({
        ...family,
        match: family.name,
        prose: prose[index * 4 + at] === true,
      })),
    })),
  )
  .filter((declared) => declared.some(({ families }) => families.some(({ prose }) => !prose)));

describe("with Prose Families", () => {
  test("only a document with Prose Candidates picks a Prose Family, and it always does", () => {
    fc.assert(
      fc.property(
        withProse,
        scenario,
        fc.constantFrom(...biases),
        fc.constantFrom<Deliverable | undefined>("change", "answer", "document", undefined),
        (declared, { bands, band }, bias, deliverable) => {
          const config = { routing: { bias, bands, disabledEfforts: [] }, backends: declared };
          const names = { providerFor: fullCatalog(declared).providerFor, variantFor: String };
          const picked = Effect.gen(function* () {
            const selection = yield* Selection;
            const { band: candidates, prose } = yield* selection.pool;
            assert.ok(Arr.isReadonlyArrayNonEmpty(candidates));
            const request = { band, ...(deliverable === undefined ? {} : { deliverable }) };
            const route = selection.select({ band: candidates, prose }, request);
            return { route, hasProse: prose.length > 0 };
          });
          const host = lister(fullCatalog(declared).models);
          const { route, hasProse } = Effect.runSync(
            Effect.provide(
              picked,
              Selection.layer(config, names).pipe(
                Layer.provide(Admission.layer({})),
                Layer.provide([host, noResources]),
              ),
            ),
          );
          const family = declared
            .find(({ name }) => name === route.backend)
            ?.families.find(({ name }) => name === route.family);
          assert.equal(family?.prose, deliverable === "document" && hasProse);
        },
      ),
    );
  });
});
