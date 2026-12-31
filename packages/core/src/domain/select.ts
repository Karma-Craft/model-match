import { Array as Arr, Order } from "effect";
import type { Band } from "./band.ts";
import type { Family } from "./backend.ts";
import type { RoutingConfig } from "./config.ts";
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

/** Best first: at or above the target, then the nearest Tier, then local. */
const balanced = (target: Tier) =>
  Order.combineAll<Candidate>([
    Order.mapInput(Order.Boolean, ({ family }) => family.tier < target),
    Order.mapInput(Order.Number, ({ family }) => Math.abs(family.tier - target)),
    Order.mapInput(Order.Boolean, ({ backend }) => backend.location !== "local"),
  ]);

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

/** Picks by the `balanced` rule. The pool is in declaration order, which breaks the last ties. */
export const selectForBand = (
  pool: Arr.NonEmptyReadonlyArray<Candidate>,
  { bands, disabledEfforts }: Pick<RoutingConfig, "bands" | "disabledEfforts">,
  { band, explicitEffort }: SelectionRequest,
): Selected => {
  const candidate = Arr.min(pool, balanced(bands[band]));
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
