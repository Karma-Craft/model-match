import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configJsonSchema, loadConfig } from "@model-match/core";
import Ajv from "ajv/dist/2020.js";
import { Effect } from "effect";
import { OpenCodeConfig } from "../src/index.ts";

const adapters = { opencode: OpenCodeConfig };
const spec = join(import.meta.dir, "../../../docs/specs/cross-backend-routing.md");

/** The config in the spec's "JSON example" section, read from the spec so that they stay equal. */
const specExample = async () => {
  const text = await Bun.file(spec).text();
  const block = /^### JSON example\n\n```json\n(.*?)\n```/ms.exec(text)?.[1];
  if (!block) throw new Error("the spec has no JSON example");
  return block;
};

const schema = configJsonSchema(adapters);
const validate = new Ajv({ strict: false, validateFormats: false }).compile(schema);
const cloud = { location: "cloud", families: {} };
const local = { location: "local", baseURL: "http://127.0.0.1:8080/v1", families: {} };
const backend = (value: unknown) => ({ backends: { one: value } });
const kinds = (failureKinds: unknown) => backend({ ...cloud, failureKinds });

describe("the JSON Schema", () => {
  test("is draft 2020-12", () => {
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
  });

  test("accepts the spec's JSON example, and so does the loader", async () => {
    const example = await specExample();
    expect(validate(JSON.parse(example))).toBe(true);
    const dir = await mkdtemp(join(tmpdir(), "model-match-schema-"));
    try {
      const path = join(dir, "config.json");
      await writeFile(path, example);
      const env = { MODELMATCH_CONFIG: path };
      const { warnings } = await Effect.runPromise(loadConfig({ adapters, env }));
      expect(warnings).toEqual([]);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  test.each([
    ["an empty config of Backends", { backends: {} }],
    ["a local Backend with only what it must have", backend(local)],
    ["another adapter's section", { backends: {}, adapters: { other: { anything: 1 } } }],
    ["an amendment that changes nothing", kinds({ auth: {} })],
  ])("accepts %s", (_name, config) => {
    expect(validate(config)).toBe(true);
  });

  test.each([
    ["no backends", {}],
    ["an unknown key", { backends: {}, extra: 1 }],
    ["a cloud Backend with a baseURL", backend({ ...cloud, baseURL: local.baseURL })],
    ["a local Backend without a baseURL", backend({ location: "local", families: {} })],
    ["a new Failure kind that is not complete", kinds({ mine: { down: "none" } })],
    ["a match for other", kinds({ other: { match: { status: [500] } } })],
    ["a match with no field", kinds({ auth: { match: {} } })],
    ["a Tier of 6", { routing: { bands: { hard: 6 } }, backends: {} }],
    ["an Effort off the scale", { routing: { disabledEfforts: ["huge"] }, backends: {} }],
    ["a secret written out", { classifier: { key: "sk-pasted" }, backends: {} }],
    ["an unknown adapter key", { backends: {}, adapters: { opencode: { enabled: true } } }],
  ])("rejects %s", (_name, config) => {
    expect(validate(config)).toBe(false);
  });
});
