import { Schema } from "effect";

/** The Effort scale, from the least reasoning to the most. */
export const effortScale = ["none", "low", "medium", "high", "max"] as const;

export const Effort = Schema.Literals(effortScale);
/** The reasoning level a Route sets on its model. */
export type Effort = typeof Effort.Type;
