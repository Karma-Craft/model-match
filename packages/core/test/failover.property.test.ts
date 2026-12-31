import { test } from "bun:test";
import assert from "node:assert/strict";
import { Option } from "effect";
import * as fc from "fast-check";
import { type Backend, type Candidate, failoverCandidate, type Tier } from "../src/index.ts";
import { backend } from "./pool.ts";

const tier = fc.constantFrom<Tier>(1, 2, 3, 4, 5);

/** Candidates in declaration order. */
const pool = fc
  .array(
    fc.record({
      location: fc.constantFrom<Backend["location"]>("local", "cloud"),
      tiers: fc.array(tier, { maxLength: 4 }),
    }),
    { maxLength: 4 },
  )
  .map((declared) =>
    declared.flatMap(({ location, tiers }, index) => {
      const declaredBackend = backend(
        `backend-${index}`,
        Object.fromEntries(tiers.map((familyTier, f) => [`family-${f}`, { tier: familyTier }])),
        location,
      );
      return declaredBackend.families.map(
        (family): Candidate => ({
          backend: declaredBackend,
          family,
          providerID: declaredBackend.name,
          id: family.name,
        }),
      );
    }),
  );

/** How good a target is, lower first: Tier distance, then the higher Tier, then local. */
const rank = ({ backend: { location }, family }: Candidate, from: Tier) => [
  Math.abs(family.tier - from),
  family.tier < from ? 1 : 0,
  location === "local" ? 0 : 1,
];

test("the Failover target is the best Candidate within one Tier", () => {
  fc.assert(
    fc.property(pool, tier, (candidates, from) => {
      const inReach = candidates.filter(({ family }) => Math.abs(family.tier - from) <= 1);
      // Sorting is stable, so declaration order breaks the last ties.
      const [best] = inReach.toSorted((a, b) => {
        const [x, y] = [rank(a, from), rank(b, from)];
        const index = x.findIndex((value, i) => value !== y[i]);
        return index < 0 ? 0 : Number(x[index]) - Number(y[index]);
      });
      assert.equal(Option.getOrUndefined(failoverCandidate(candidates, from)), best);
    }),
  );
});
