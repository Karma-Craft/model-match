import { expect, test } from "bun:test";
import { isTier } from "../src/index.ts";

test("a Tier is a whole number from 1 to 5", () => {
  expect([1, 2, 3, 4, 5].every(isTier)).toBe(true);
  expect([0, 6, 2.5, -1, Number.NaN].some(isTier)).toBe(false);
});
