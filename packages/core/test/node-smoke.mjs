// Runs the built core bundle under Node: a failed import, call or assertion fails CI.
// Add a call here for each export the core gains.
import assert from "node:assert/strict";
import { isTier } from "../dist/index.js";

assert.equal(isTier(5), true);
assert.equal(isTier(6), false);
