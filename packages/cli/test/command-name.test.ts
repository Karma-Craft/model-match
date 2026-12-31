import { expect, test } from "bun:test";
import { commandName } from "../src/index.ts";

test("the CLI is called modelmatch", () => {
  expect(commandName).toBe("modelmatch");
});
