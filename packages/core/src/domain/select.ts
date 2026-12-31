import { Array as Arr, Order } from "effect";
import type { Band } from "./band.ts";
import type { Family } from "./backend.ts";
import type { RoutingConfig } from "./config.ts";
import type { Deliverable } from "./deliverable.ts";
import { type Effort, effortScale } from "./effort.ts";
import type { Candidate } from "./model.ts";
import type { Tier } from "./tier.ts";

export interface SelectionRequest {
  readonly band: Band;
  /** The Effort the user chose on the Router alias, which replaces the Band's. */
  readonly explicitEffort?: Effort;
}

export interface Selected {
  readonly candidate: Candidate;
  /** Absent when the model is sent no variant. */
  readonly effort?: Exclude<Effort, "none">;
}

const bandEfforts: Readonly<Record<Band, Effort>> = {
  routine: "low",
  ordinary: "medium",
  hard: "high",
};

/** Local before cloud. `Arr.min` keeps the first of equals, so declaration order breaks the rest. */
export const localFirst = Order.mapInput(
  Order.Boolean,
  ({ backend }: Candidate) => backend.location !== "local",
);

/** Best first: at or above the target, then the nearest Tier, then local. */
const balancedOrder = (target: Tier) =>
  Order.combineAll<Candidate>([
    Order.mapInput(Order.Boolean, ({ family }) => family.tier < target),
    Order.mapInput(Order.Number, ({ family }) => Math.abs(family.tier - target)),
    localFirst,
  ]);

const byTier = Order.mapInput(Order.Number, ({ family }: Candidate) => family.tier);

type Rule = (pool: Arr.NonEmptyReadonlyArray<Candidate>, target: Tier) => Candidate;

const balanced: Rule = (pool, target) => Arr.min(pool, balancedOrder(target));

/** The rule of each Bias. */
const picks: Readonly<Record<RoutingConfig["bias"], Rule>> = {
  balanced,
  // A local Candidate from one Tier below the target, but never above what `balanced` picks.
  "prefer-local": (pool, target) => {
    const other = balanced(pool, target);
    const inReach = pool.filter(
      ({ backend, family }) =>
        backend.location === "local" &&
        family.tier >= target - 1 &&
        family.tier <= other.family.tier,
    );
    return Arr.isReadonlyArrayNonEmpty(inReach) ? Arr.min(inReach, byTier) : other;
  },
  best: (pool) => Arr.min(pool, Order.combine(Order.flip(byTier), localFirst)),
};

/** The allowed level nearest to the requested one, and the higher of two equally near. */
const clamp = (requested: Effort, allowed: readonly Effort[]): Effort => {
  const level = (effort: Effort) => effortScale.indexOf(effort);
  const nearest = Order.combine(
    Order.mapInput(Order.Number, (effort: Effort) => Math.abs(level(effort) - level(requested))),
    Order.mapInput(Order.flip(Order.Number), level),
  );
  return Arr.isReadonlyArrayNonEmpty(allowed) ? Arr.min(allowed, nearest) : "none";
};

/** The Family's Efforts that config doesn't disable. */
const allowedEfforts = (
  { efforts }: Family,
  disabledEfforts: readonly Effort[],
): readonly Effort[] => efforts.filter((effort) => !disabledEfforts.includes(effort));

/** The Effort a model of the Family is sent for a requested one. Absent for no variant. */
export const effortFor = (
  family: Family,
  requested: Effort,
  disabledEfforts: readonly Effort[],
): Selected["effort"] => {
  const effort = clamp(requested, allowedEfforts(family, disabledEfforts));
  return effort === "none" ? undefined : effort;
};

/**
 * The Candidates a Route is picked from. A document is picked from the Prose Families, and by Band
 * routing when they have no Candidate.
 */
export const poolFor = (
  band: Arr.NonEmptyReadonlyArray<Candidate>,
  prose: readonly Candidate[],
  deliverable?: Deliverable,
): Arr.NonEmptyReadonlyArray<Candidate> =>
  deliverable === "document" && Arr.isReadonlyArrayNonEmpty(prose) ? prose : band;

/** Picks by the rule of the Bias. The pool is in declaration order, which breaks the last ties. */
export const selectForBand = (
  pool: Arr.NonEmptyReadonlyArray<Candidate>,
  { bias, bands, disabledEfforts }: Pick<RoutingConfig, "bias" | "bands" | "disabledEfforts">,
  { band, explicitEffort }: SelectionRequest,
): Selected => {
  const candidate = picks[bias](pool, bands[band]);
  const requested = explicitEffort ?? bandEfforts[band];
  const effort = effortFor(candidate.family, requested, disabledEfforts);
  return effort === undefined ? { candidate } : { candidate, effort };
};

/** Whether every Band leads to the same Route, so that there is nothing to ask the Classifier. */
export const isSettled = (
  pool: readonly Candidate[],
  { explicitEffort }: Pick<SelectionRequest, "explicitEffort">,
  disabledEfforts: readonly Effort[],
): boolean => {
  const [candidate, ...others] = pool;
  if (!candidate || others.length > 0) return false;
  return (
    explicitEffort !== undefined ||
    allowedEfforts(candidate.family, disabledEfforts).every((effort) => effort === "none")
  );
};
