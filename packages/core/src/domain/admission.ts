import { Option } from "effect";
import type { Snapshot } from "../ports/resources.ts";

/** Why the Resources don't cover what a Family requires. */
export type Shortfall =
  | {
      readonly reason: "insufficient-resource";
      /** The Resource's id. The amounts are in its unit. */
      readonly resource: string;
      readonly need: number;
      readonly available: number;
      readonly reserve: number;
    }
  | { readonly reason: "resource-unreadable"; readonly resource: string };

/** By the id's own entry, as an id can be named like something every object has. */
const own = <A>(record: Readonly<Record<string, A>>, id: string): A | undefined =>
  Object.hasOwn(record, id) ? record[id] : undefined;

/**
 * The first Resource, in the order `requires` declares them, that doesn't have
 * `available − reserve ≥ need`. A Resource with no Reserve counts as 0.
 */
export const shortfall = (
  requires: Readonly<Record<string, number>>,
  snapshot: Snapshot,
  reserves: Readonly<Record<string, number>>,
): Option.Option<Shortfall> => {
  for (const [resource, need] of Object.entries(requires)) {
    const read = own(snapshot, resource);
    if (!read) return Option.some({ reason: "resource-unreadable", resource });
    const { available } = read;
    const reserve = own(reserves, resource) ?? 0;
    if (available - reserve < need) {
      return Option.some({ reason: "insufficient-resource", resource, need, available, reserve });
    }
  }
  return Option.none();
};
