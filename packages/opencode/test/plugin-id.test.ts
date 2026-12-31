import { expect, test } from "bun:test";
import { pluginID } from "../src/index.ts";

test("the OpenCode plugin registers as model-match", () => {
  expect(pluginID).toBe("model-match");
});
