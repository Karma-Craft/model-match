import { Schema } from "effect";

export const Tier = Schema.Literals([1, 2, 3, 4, 5]);
/** A Family's capability level, on one scale shared by every Backend. 5 is the most capable. */
export type Tier = typeof Tier.Type;

export const isTier = (value: number): value is Tier =>
  Number.isInteger(value) && value >= 1 && value <= 5;
