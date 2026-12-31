import { Array as Arr, Option, Order } from "effect";
import type { Candidate } from "./model.ts";
import { localFirst } from "./select.ts";
import type { Tier } from "./tier.ts";

/**
 * The Candidate a Failover moves to: at the Tier of the Route it leaves, else one Tier away, the
 * higher one first, and never farther. The pool is in declaration order, which breaks the last ties.
 * Pass only Candidates that may be a target: of another, healthy Backend.
 */
export const failoverCandidate = (
  pool: readonly Candidate[],
  tier: Tier,
): Option.Option<Candidate> => {
  const inReach = pool.filter(({ family }) => Math.abs(family.tier - tier) <= 1);
  const order = Order.combineAll<Candidate>([
    Order.mapInput(Order.Number, ({ family }) => Math.abs(family.tier - tier)),
    Order.mapInput(Order.flip(Order.Number), ({ family }) => family.tier),
    localFirst,
  ]);
  return Arr.isReadonlyArrayNonEmpty(inReach)
    ? Option.some(Arr.min(inReach, order))
    : Option.none();
};
