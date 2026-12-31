import { describe, expect, test } from "bun:test";
import { issuesOf, loadJson } from "./config-file.ts";

const haiku = { tier: 2, match: "claude-haiku-(?<version>\\d+(?:-\\d+)?)" };
const cloud = (families: Record<string, unknown>) => ({ location: "cloud", families });

/** A valid config with one Family, `backends.claude.families.haiku`, changed by `family`. */
const withFamily = (family: Record<string, unknown>) => ({
  backends: { claude: cloud({ haiku: { ...haiku, ...family } }) },
});
const withRouting = (routing: unknown) => ({ routing, backends: {} });
const withClassifier = (classifier: unknown) => ({ classifier, backends: {} });

describe("backends", () => {
  test("load in declaration order, with each Family's defaults", async () => {
    const { config } = await loadJson({
      backends: {
        zeta: cloud({ small: haiku }),
        claude: cloud({
          opus: { ...haiku, tier: 5, efforts: ["low", "max"], enable: false },
          fable: { ...haiku, tier: 4, prose: true },
        }),
      },
    });
    const { match } = haiku;
    expect(config.backends).toEqual([
      {
        name: "zeta",
        location: "cloud",
        families: [
          { name: "small", tier: 2, match, efforts: ["none"], prose: false, enable: true },
        ],
      },
      {
        name: "claude",
        location: "cloud",
        families: [
          { name: "opus", tier: 5, match, efforts: ["low", "max"], prose: false, enable: false },
          { name: "fable", tier: 4, match, efforts: ["none"], prose: true, enable: true },
        ],
      },
    ]);
  });

  test.each([
    ["a missing tier", { tier: undefined }, "tier"],
    ["tier 0", { tier: 0 }, "tier"],
    ["tier 6", { tier: 6 }, "tier"],
    ["tier 2.5", { tier: 2.5 }, "tier"],
    ["a tier in quotes", { tier: "2" }, "tier"],
    ["a missing match", { match: undefined }, "match"],
    ["a match that does not compile", { match: "claude-(" }, "match"],
    ["a match with a bad named group", { match: "(?<version" }, "match"],
    ["an Effort off the scale", { efforts: ["low", "huge"] }, "efforts[1]"],
    ["a prose that is not a boolean", { prose: "yes" }, "prose"],
    ["an enable that is not a boolean", { enable: null }, "enable"],
    ["an unknown key", { teir: 2 }, "teir"],
  ])("reject a Family with %s", async (_name, family, field) => {
    const issues = await issuesOf(withFamily(family));
    expect(issues).toEqual([expect.stringContaining(`backends.claude.families.haiku.${field}: `)]);
  });

  test.each([
    ["no location", { families: {} }, "backends.claude.location"],
    ["an unknown location", { location: "moon", families: {} }, "backends.claude.location"],
    ["no families", { location: "cloud" }, "backends.claude.families"],
    ["an unknown key", { ...cloud({}), key: "x" }, "backends.claude.key"],
  ])("reject a Backend with %s", async (_name, claude, field) => {
    expect(await issuesOf({ backends: { claude } })).toEqual([
      expect.stringContaining(`${field}: `),
    ]);
  });
});

describe("routing", () => {
  test("keeps the defaults of the Bands it does not set", async () => {
    const { config } = await loadJson(
      withRouting({ bias: "best", bands: { hard: 4 }, disabledEfforts: ["max"] }),
    );
    expect(config.routing).toEqual({
      bias: "best",
      bands: { routine: 2, ordinary: 4, hard: 4 },
      disabledEfforts: ["max"],
    });
  });

  test.each([
    ["Tier 0", { bands: { routine: 0 } }, "bands.routine"],
    ["Tier 6", { bands: { ordinary: 6 } }, "bands.ordinary"],
    ["Tier 4.5", { bands: { hard: 4.5 } }, "bands.hard"],
    ["an unknown Band", { bands: { extreme: 5 } }, "bands.extreme"],
    ["an unknown Bias", { bias: "cheap" }, "bias"],
    ["a disabled Effort off the scale", { disabledEfforts: ["huge"] }, "disabledEfforts[0]"],
    ["an unknown key", { bandEfforts: {} }, "bandEfforts"],
  ])("rejects %s", async (_name, routing, field) => {
    expect(await issuesOf(withRouting(routing))).toEqual([
      expect.stringContaining(`routing.${field}: `),
    ]);
  });
});

describe("classifier.url", () => {
  test.each([
    "http://127.0.0.1:18791",
    "http://127.9.8.7:80",
    "http://localhost:8080",
    "http://localhost",
    "http://[::1]:18791",
    "https://localhost:8443",
  ])("accepts the loopback origin %s", async (url) => {
    const { config } = await loadJson(withClassifier({ url }));
    expect(config.classifier.url).toBe(url);
  });

  test.each([
    "http://192.168.1.10:18791",
    "http://example.com",
    "http://127.0.0.1.example.com",
    "http://localhost.example.com",
    "http://127.0.0.1@example.com",
    "http://0.0.0.0:18791",
    "http://127.0.0.1:18791/",
    "http://127.0.0.1:18791/v1/systemone",
    "http://127.0.0.1:18791?a=b",
    "http://127.0.0.1:18791#a",
    "http://user:pass@127.0.0.1:18791",
    "http://127.0.0.1:99999",
    "ftp://127.0.0.1",
    "127.0.0.1:18791",
    "localhost",
    " http://127.0.0.1:18791",
    "",
  ])("rejects %p", async (url) => {
    expect(await issuesOf(withClassifier({ url }))).toEqual([
      expect.stringContaining("classifier.url: "),
    ]);
  });
});

describe("classifier", () => {
  test("keeps the defaults of the fields it does not set", async () => {
    const { config } = await loadJson(withClassifier({ key: { env: "CLASSIFIER_KEY" } }));
    expect(config.classifier).toEqual({
      url: "http://127.0.0.1:18791",
      model: "vllm-sr/d3.1-nano",
      key: { env: "CLASSIFIER_KEY" },
      budgetMs: 5000,
    });
  });

  test("takes an absolute key file as it is", async () => {
    const key = { file: "/run/secrets/classifier-key" };
    expect((await loadJson(withClassifier({ key }))).config.classifier.key).toEqual(key);
  });

  test.each([
    ["a section that is null", null, "classifier"],
    ["an empty model", { model: "" }, "classifier.model"],
    ["a budget of 0", { budgetMs: 0 }, "classifier.budgetMs"],
    ["a budget that is not whole", { budgetMs: 1.5 }, "classifier.budgetMs"],
    ["an unknown key", { timeout: 5 }, "classifier.timeout"],
    ["a relative key file", { key: { file: "classifier-key" } }, "classifier.key.file"],
    ["a key file with a variable", { key: { file: "$HOME/key" } }, "classifier.key.file"],
    ["an empty key variable", { key: { env: "" } }, "classifier.key.env"],
  ])("rejects %s", async (_name, classifier, field) => {
    expect(await issuesOf(withClassifier(classifier))).toEqual([
      expect.stringContaining(`${field}: `),
    ]);
  });

  test("rejects a key that names two sources", async () => {
    const issues = await issuesOf(withClassifier({ key: { env: "KEY", file: "/key" } }));
    expect(issues.join("\n")).toContain("classifier.key");
  });

  test.each([
    ["the key itself", { key: "sk-pasted" }],
    ["a variable name", { key: { env: "sk-pasted" } }],
    ["a file path", { key: { file: "sk-pasted" } }],
  ])("never repeats a secret that was written as %s", async (_name, classifier) => {
    const issues = (await issuesOf(withClassifier(classifier))).join("\n");
    expect(issues).toContain("classifier.key");
    expect(issues).not.toContain("sk-pasted");
  });
});

describe("the top level", () => {
  test("accepts $schema", async () => {
    const loaded = await loadJson({ $schema: "file:///schema.json", backends: {} });
    expect(loaded.warnings).toEqual([]);
    expect(loaded.config).not.toHaveProperty("$schema");
  });

  test.each([
    ["an unknown key", { backends: {}, backend: {} }, "backend"],
    ["no backends", {}, "backends"],
    ["a config that is not an object", [], "(root)"],
  ])("rejects %s", async (_name, config, field) => {
    expect(await issuesOf(config)).toEqual([expect.stringContaining(`${field}: `)]);
  });
});

test("every problem is reported at once, and a name that is not a word is quoted", async () => {
  const backends = { "my.backend": cloud({ "haiku 4": { match: "(" } }) };
  const issues = await issuesOf({ routing: { bias: "cheap" }, backends });
  expect(issues).toHaveLength(3);
  expect(issues.join("\n")).toContain('backends["my.backend"].families["haiku 4"].tier: ');
});
