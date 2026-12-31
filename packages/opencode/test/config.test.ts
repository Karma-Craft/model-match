import { describe, expect, onTestFinished, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "@model-match/core";
import { Effect } from "effect";
import { OpenCodeConfig, providerFor } from "../src/index.ts";

const cloud = { location: "cloud", families: {} };
const backends = { claude: cloud, mlx: cloud };

/** Loads a config whose `adapters.opencode` is this section, the way the plugin does. */
const load = async (opencode: unknown) => {
  const dir = await mkdtemp(join(tmpdir(), "model-match-opencode-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  await writeFile(path, JSON.stringify({ backends, adapters: { opencode } }));
  return loadConfig({ adapters: { opencode: OpenCodeConfig }, env: { MODELMATCH_CONFIG: path } });
};
const section = async (opencode: unknown) =>
  (await Effect.runPromise(await load(opencode))).config.adapters.opencode;

describe("adapters.opencode", () => {
  test("has a default for everything but enable", async () => {
    expect(await section({ enable: true })).toEqual({
      enable: true,
      providers: {},
      efforts: {},
      alias: { hosts: [] },
      decisionLog: { enable: true, promptText: false },
    });
  });

  test("keeps what the user set, and the order of the alias hosts", async () => {
    const set = {
      enable: false,
      providers: { claude: "claude-agent" },
      efforts: { claude: { max: "ultra", low: "minimal" } },
      alias: { hosts: ["mlx", "claude"] },
      decisionLog: { enable: false, promptText: true },
    };
    expect(await section(set)).toEqual(set);
  });

  test("keeps the default of the decision log field that is not set", async () => {
    const config = await section({ enable: true, decisionLog: { promptText: true } });
    expect(config?.decisionLog).toEqual({ enable: true, promptText: true });
  });

  test.each([
    ["no enable", {}, "enable"],
    ["an unknown key", { enable: true, provider: {} }, "provider"],
    ["an empty provider ID", { enable: true, providers: { claude: "" } }, "providers.claude"],
    ["an Effort off the scale", { enable: true, efforts: { a: { huge: "x" } } }, "efforts.a.huge"],
    ["an empty variant", { enable: true, efforts: { a: { max: "" } } }, "efforts.a.max"],
    ["one alias host as a string", { enable: true, alias: { hosts: "claude" } }, "alias.hosts"],
    ["an unknown alias key", { enable: true, alias: { exclude: [] } }, "alias.exclude"],
    ["a wrong log switch", { enable: true, decisionLog: { enable: 1 } }, "decisionLog.enable"],
  ])("rejects %s", async (_name, opencode, field) => {
    const error = await Effect.runPromise(Effect.flip(await load(opencode)));
    expect(error).toMatchObject({
      _tag: "ConfigInvalid",
      issues: [{ field: `adapters.opencode.${field}` }],
    });
  });
});

test("a Backend's provider ID is its own name unless config maps it", async () => {
  const config = await section({ enable: true, providers: { claude: "claude-agent" } });
  if (!config) throw new Error("the section is missing");
  expect(providerFor(config, "claude")).toBe("claude-agent");
  expect(providerFor(config, "openai")).toBe("openai");
  expect(providerFor(config, "constructor")).toBe("constructor");
});

describe("adapters.opencode.alias.hosts", () => {
  test("names only declared Backends", async () => {
    const error = await Effect.runPromise(
      Effect.flip(await load({ enable: true, alias: { hosts: ["nope"] } })),
    );
    expect(error).toMatchObject({
      _tag: "ConfigInvalid",
      issues: [{ field: "adapters.opencode.alias.hosts[0]" }],
    });
  });
});
