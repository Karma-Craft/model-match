import { describe, expect, test } from "bun:test";
import Ajv from "ajv/dist/2020.js";
import { assertSchema, matchGolden } from "./golden.ts";
import { config, makeHome } from "./modelmatch.ts";

const cases: [name: string, args: string[], exitCode: number][] = [
  ["resolve", ["resolve"], 0],
  ["resolve-routine", ["resolve", "--band", "routine"], 0],
  ["resolve-document", ["resolve", "--deliverable", "document", "--band", "hard"], 0],
  ["resolve-tier", ["resolve", "--tier", "3", "--effort", "max"], 0],
  ["backends", ["backends"], 0],
  ["config-validate", ["config", "validate"], 0],
];

describe("the JSON envelope of each command", () => {
  test.each(cases)("%s", async (name, args, exitCode) => {
    const { modelsFile, json } = await makeHome();
    const models = args[0] === "config" ? [] : ["--models", modelsFile];
    const result = await json([...args, ...models]);
    expect(result.exitCode).toBe(exitCode);
    await matchGolden(name, result.envelope);
    await assertSchema(result.envelope);
  });

  test("schema", async () => {
    const { json } = await makeHome(null);
    const result = await json(["schema"]);
    expect(result.exitCode).toBe(0);
    await matchGolden("schema", result.envelope);
    await assertSchema(result.envelope);
  });

  test("schema holds the JSON Schema of config.json", async () => {
    const { json } = await makeHome(null);
    const { envelope } = await json(["schema"]);
    const validate = new Ajv({ strict: false, validateFormats: false }).compile(
      envelope.data.configSchema,
    );
    expect(validate(config)).toBe(true);
    expect(validate({ backends: {}, adapters: { opencode: { enabled: true } } })).toBe(false);
  });

  test("an empty pool", async () => {
    const { write, json } = await makeHome();
    const none = await write("none.txt", "");
    const result = await json(["resolve", "--models", none]);
    expect(result.exitCode).toBe(3);
    await matchGolden("resolve-empty", result.envelope);
    await assertSchema(result.envelope);
  });
});
