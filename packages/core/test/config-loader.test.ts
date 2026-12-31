import { describe, expect, onTestFinished, test } from "bun:test";
import { join } from "node:path";
import { Effect } from "effect";
import { loadConfig } from "../src/index.ts";
import { issuesOf, load, loadError, loadJson, makeHome, write } from "./config-file.ts";

const minimal = JSON.stringify({ backends: {} });

describe("a config that sets nothing", () => {
  test("gets every default", async () => {
    const home = await makeHome();
    const path = await write(join(home, ".config/model-match/config.json"), minimal);
    expect(await load({ HOME: home })).toEqual({
      path,
      warnings: [],
      config: {
        routing: {
          bias: "balanced",
          bands: { routine: 2, ordinary: 4, hard: 5 },
          disabledEfforts: [],
        },
        reserve: {},
        classifier: {
          url: "http://127.0.0.1:18791",
          model: "vllm-sr/d3.1-nano",
          key: { file: join(home, ".local/state/model-match/classifier-key") },
          budgetMs: 5000,
        },
        backends: [],
        adapters: {},
      },
    });
  });
});

describe("the config path", () => {
  // Each file has its own Bias, so the loaded value shows which file was read.
  const biasOf = (bias: string) => JSON.stringify({ routing: { bias }, backends: {} });

  test("is under XDG_CONFIG_HOME when that is set", async () => {
    const home = await makeHome();
    await write(join(home, ".config/model-match/config.json"), biasOf("balanced"));
    const path = await write(join(home, "xdg/model-match/config.json"), biasOf("best"));
    const loaded = await load({ HOME: home, XDG_CONFIG_HOME: join(home, "xdg") });
    expect(loaded.path).toBe(path);
    expect(loaded.config.routing.bias).toBe("best");
  });

  test("is MODELMATCH_CONFIG when that is set, over XDG_CONFIG_HOME", async () => {
    const home = await makeHome();
    await write(join(home, "xdg/model-match/config.json"), biasOf("best"));
    const path = await write(join(home, "mine.json"), biasOf("prefer-local"));
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, "xdg"), MODELMATCH_CONFIG: path };
    const loaded = await load(env);
    expect(loaded.path).toBe(path);
    expect(loaded.config.routing.bias).toBe("prefer-local");
  });

  test("comes from the process's own environment by default", async () => {
    const path = join(await makeHome(), "missing.json");
    const before = process.env.MODELMATCH_CONFIG;
    onTestFinished(() => {
      if (before === undefined) delete process.env.MODELMATCH_CONFIG;
      else process.env.MODELMATCH_CONFIG = before;
    });
    process.env.MODELMATCH_CONFIG = path;
    const error = await Effect.runPromise(Effect.flip(loadConfig({ adapters: {} })));
    expect(error).toMatchObject({ _tag: "ConfigNotFound", path });
  });

  // The XDG spec: an empty or relative base directory counts as unset.
  test.each(["", "relative/dir"])("ignores XDG_CONFIG_HOME=%p", async (value) => {
    const home = await makeHome();
    const path = await write(join(home, ".config/model-match/config.json"), minimal);
    const loaded = await load({ HOME: home, XDG_CONFIG_HOME: value, MODELMATCH_CONFIG: "" });
    expect(loaded.path).toBe(path);
  });
});

test("the default classifier key is under XDG_STATE_HOME when that is set", async () => {
  const home = await makeHome();
  await write(join(home, ".config/model-match/config.json"), minimal);
  const { config } = await load({ HOME: home, XDG_STATE_HOME: "/state" });
  expect(config.classifier.key).toEqual({ file: "/state/model-match/classifier-key" });
});

describe("a config that cannot be read", () => {
  test("is ConfigNotFound when there is no file", async () => {
    const home = await makeHome();
    const error = await loadError({ HOME: home });
    const path = join(home, ".config/model-match/config.json");
    expect(error).toMatchObject({ _tag: "ConfigNotFound", path });
    expect(error.message).toContain(path);
  });

  test("is ConfigParseError when it is not JSON, without quoting the file", async () => {
    const home = await makeHome();
    const path = await write(join(home, "config.json"), '{ "key": sk-pasted-secret }');
    const error = await loadError({ HOME: home, MODELMATCH_CONFIG: path });
    expect(error).toMatchObject({ _tag: "ConfigParseError", path });
    expect(error.message).toContain(path);
    expect(JSON.stringify(error) + error.message).not.toContain("sk-pasted");
  });

  test("is ConfigInvalid when the schema refuses it, and names each field", async () => {
    const home = await makeHome();
    const text = JSON.stringify({ routing: { bias: "cheap" }, classifier: { budgetMs: "5s" } });
    const path = await write(join(home, "config.json"), text);
    const error = await loadError({ HOME: home, MODELMATCH_CONFIG: path });
    expect(error).toMatchObject({ _tag: "ConfigInvalid", path });
    expect(error.message).toContain(path);
    for (const field of ["routing.bias", "classifier.budgetMs", "backends"]) {
      expect(error.message).toContain(`${field}: `);
    }
  });

  test("is ConfigUnreadable when the file is there but cannot be read", async () => {
    const path = await makeHome();
    const error = await loadError({ HOME: path, MODELMATCH_CONFIG: path });
    expect(error).toMatchObject({ _tag: "ConfigUnreadable", path });
  });
});

describe("adapters", () => {
  test("pass through the adapter's own sub-schema", async () => {
    const { config, warnings } = await loadJson({
      backends: {},
      adapters: { agent: { enable: true } },
    });
    expect(config.adapters).toEqual({ agent: { enable: true } });
    expect(warnings).toEqual([]);
  });

  test("an adapter that is not installed is a warning, and is left out", async () => {
    const { config, warnings } = await loadJson({
      backends: {},
      adapters: { agent: { enable: true }, other: { anything: 1 } },
    });
    expect(config.adapters).toEqual({ agent: { enable: true } });
    expect(warnings).toEqual([
      { field: "adapters.other", message: expect.stringContaining("not installed") },
    ]);
  });

  test.each([
    ["an unknown key", { enable: true, extra: 1 }, "adapters.agent.extra"],
    ["a wrong value", { enable: "yes" }, "adapters.agent.enable"],
    ["null", null, "adapters.agent"],
  ])("an installed adapter's section rejects %s", async (_name, agent, field) => {
    expect(await issuesOf({ backends: {}, adapters: { agent } })).toEqual([
      expect.stringContaining(`${field}: `),
    ]);
  });

  test("are reported together with the rest of the config", async () => {
    const issues = await issuesOf({ routing: { bias: "cheap" }, adapters: { agent: {} } });
    expect(issues.map((issue) => issue.split(":")[0]).sort()).toEqual([
      "adapters.agent.enable",
      "backends",
      "routing.bias",
    ]);
  });
});
