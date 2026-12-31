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

test.each([[5], ["local"], [null], [true], [[]]])(
  "a Backend that is %p is reported as itself",
  async (m) => {
    expect(await issuesOf({ backends: { m } })).toEqual(["backends.m: Expected an object"]);
  },
);

// JavaScript would list such a name before the others, whatever the declaration order.
test.each([
  ["a Backend", { backends: { "429": cloud({}) } }, "backends.429"],
  [
    "a cloud Family",
    { backends: { claude: cloud({ "429": haiku }) } },
    "backends.claude.families.429",
  ],
  [
    "a local Family",
    {
      backends: {
        mlx: {
          location: "local",
          baseURL: "http://127.0.0.1:8080/v1",
          families: { "429": haiku },
        },
      },
    },
    "backends.mlx.families.429",
  ],
  [
    "a Failure kind",
    {
      backends: {
        claude: {
          ...cloud({}),
          failureKinds: { "429": { match: { status: [429] }, down: "none", failover: true } },
        },
      },
    },
    "backends.claude.failureKinds.429",
  ],
])("%s cannot have an all-digit name", async (_name, config, field) => {
  expect(await issuesOf(config)).toEqual([`${field}: A name cannot be all digits`]);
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

const local = { location: "local", baseURL: "http://127.0.0.1:8080/v1", families: {} };
const withLocal = (fields: Record<string, unknown>) => ({
  backends: { mlx: { ...local, ...fields } },
});
const loadedLocal = async (fields: Record<string, unknown>) =>
  (await loadJson(withLocal(fields))).config.backends[0];
const qwen = { tier: 3, match: "Qwen.*" };
const withRequires = (requires: unknown) =>
  withLocal({ families: { qwen: { ...qwen, requires } } });
const withKinds = (failureKinds: unknown) => ({
  backends: { claude: { ...cloud({}), failureKinds } },
});
const complete = { match: { status: [400] }, down: "none", failover: "once" };

describe("reserve", () => {
  test("is empty by default, and keeps any Resource id", async () => {
    expect((await loadJson({ backends: {} })).config.reserve).toEqual({});
    const reserve = { unified: 12, ram: 1.5, "my-resource": 0 };
    expect((await loadJson({ reserve, backends: {} })).config.reserve).toEqual(reserve);
  });

  test.each([
    ["a negative amount", { ram: -1 }, "reserve.ram"],
    ["an amount in quotes", { ram: "12" }, "reserve.ram"],
    ["a list", [12], "reserve"],
  ])("rejects %s", async (_name, reserve, field) => {
    expect(await issuesOf({ reserve, backends: {} })).toEqual([
      expect.stringContaining(`${field}: `),
    ]);
  });
});

describe("a local Backend", () => {
  test("is OpenAI-compatible by default, and leaves its Probe to be derived", async () => {
    expect((await loadedLocal({}))?.server).toEqual({
      api: "openai-compatible",
      baseURL: local.baseURL,
    });
  });

  test("keeps probe: false", async () => {
    expect((await loadedLocal({ probe: false }))?.server?.probe).toBe(false);
  });

  test("gives a declared probe 2000 ms by default", async () => {
    const probe = { url: "http://127.0.0.1:8080/health", bearer: { env: "MLX_KEY" } };
    expect((await loadedLocal({ probe }))?.server?.probe).toEqual({ ...probe, timeoutMs: 2000 });
  });

  test("keeps what its Families require", async () => {
    const requires = { unified: 35, disk: 20 };
    const families = { qwen: { ...qwen, requires } };
    expect((await loadedLocal({ families }))?.families[0]?.requires).toEqual(requires);
  });

  const url = "http://127.0.0.1:8080/health";
  test.each([
    ["no baseURL", { baseURL: undefined }, "baseURL"],
    ["a baseURL that is not a URL", { baseURL: "127.0.0.1:8080" }, "baseURL"],
    ["a baseURL that is not HTTP", { baseURL: "file:///models" }, "baseURL"],
    ["an unknown api", { api: "ollama" }, "api"],
    ["probe: true", { probe: true }, "probe"],
    ["a probe without a url", { probe: {} }, "probe.url"],
    ["a probe url that is not a URL", { probe: { url: "/health" } }, "probe.url"],
    ["a probe timeout of 0", { probe: { url, timeoutMs: 0 } }, "probe.timeoutMs"],
    ["a probe timeout over 5000", { probe: { url, timeoutMs: 5001 } }, "probe.timeoutMs"],
    ["an unknown probe key", { probe: { url, timeout: 1 } }, "probe.timeout"],
    ["a probe bearer as text", { probe: { url, bearer: "sk-pasted" } }, "probe.bearer"],
    ["a secret outside probe.bearer", { key: { env: "KEY" } }, "key"],
  ])("rejects %s", async (_name, fields, field) => {
    expect(await issuesOf(withLocal(fields))).toEqual([
      expect.stringContaining(`backends.mlx.${field}: `),
    ]);
  });

  test.each([
    ["a username", "http://sk-pasted@127.0.0.1:8080/v1"],
    ["a password", "http://:sk-pasted@127.0.0.1:8080/v1"],
    ["a username and password", "https://user:sk-pasted@example.com/v1"],
    ["a query", "http://127.0.0.1:8080/v1?key=sk-pasted"],
    ["an empty query", "http://127.0.0.1:8080/v1?"],
    ["a fragment", "http://127.0.0.1:8080/v1#sk-pasted"],
    ["an empty fragment", "http://127.0.0.1:8080/v1#"],
    ["leading whitespace", " http://127.0.0.1:8080/sk-pasted"],
    ["trailing whitespace", "http://127.0.0.1:8080/sk-pasted "],
    ["a trailing newline", "http://127.0.0.1:8080/sk-pasted\n"],
    ["a space inside", "http://127.0.0.1:8080/sk-pasted v1"],
    ["a tab inside", "http://127.0.0.1:8080/sk-pasted\tv1"],
    ["a leading control character", "\u0001http://127.0.0.1:8080/sk-pasted"],
  ])("rejects a baseURL with %s, without repeating it", async (_name, baseURL) => {
    const issues = await issuesOf(withLocal({ baseURL }));
    expect(issues).toEqual([expect.stringContaining("backends.mlx.baseURL: ")]);
    expect(issues.join("\n")).not.toContain("sk-pasted");
  });

  test.each([
    ["a username", "http://sk-pasted@127.0.0.1:8080/health"],
    ["a password", "http://:sk-pasted@127.0.0.1:8080/health"],
    ["a username and password", "https://user:sk-pasted@example.com/health"],
  ])("rejects a probe url with %s, without repeating it", async (_name, url) => {
    const issues = await issuesOf(withLocal({ probe: { url } }));
    expect(issues).toEqual([expect.stringContaining("backends.mlx.probe.url: ")]);
    expect(issues.join("\n")).not.toContain("sk-pasted");
  });

  test("keeps the query of a probe url", async () => {
    const probe = { url: "http://127.0.0.1:8080/health?deep=1" };
    expect((await loadedLocal({ probe }))?.server?.probe).toMatchObject(probe);
  });

  test.each([
    ["a negative amount", { ram: -1 }, "requires.ram"],
    ["an amount in quotes", { ram: "35" }, "requires.ram"],
  ])("rejects a Family that requires %s", async (_name, requires, field) => {
    expect(await issuesOf(withRequires(requires))).toEqual([
      expect.stringContaining(`backends.mlx.families.qwen.${field}: `),
    ]);
  });
});

describe("a cloud Backend", () => {
  test.each([
    ["api", { api: "openai-compatible" }, "api"],
    ["baseURL", { baseURL: local.baseURL }, "baseURL"],
    ["probe", { probe: false }, "probe"],
    [
      "requires",
      { families: { haiku: { ...haiku, requires: { ram: 1 } } } },
      "families.haiku.requires",
    ],
  ])("rejects %s", async (_name, fields, field) => {
    expect(await issuesOf({ backends: { claude: { ...cloud({}), ...fields } } })).toEqual([
      expect.stringContaining(`backends.claude.${field}: `),
    ]);
  });
});

describe("failureKinds", () => {
  test("load amendments first, then the new kinds in declaration order", async () => {
    const failureKinds = {
      "context-overflow": { ...complete, match: { status: [400], message: "context length" } },
      quota: { match: { message: "usage limit reached" } },
      unreachable: { down: { cooldownSeconds: 15 }, failover: false },
      auth: {},
      other: { down: "untilRecovered", failover: true },
      gone: { ...complete, match: { connection: ["refused"] } },
    };
    const { config } = await loadJson(withKinds(failureKinds));
    const names = ["quota", "unreachable", "auth", "other", "context-overflow", "gone"] as const;
    const loaded = config.backends[0]?.failureKinds ?? [];
    expect(loaded.map(({ name }) => name).slice(-2)).toEqual(["context-overflow", "gone"]);
    expect(loaded).toHaveLength(names.length);
    for (const name of names) {
      expect(loaded).toContainEqual({ name, ...failureKinds[name] } as never);
    }
  });

  test.each([
    ["a new kind without match", { mine: { ...complete, match: undefined } }, "mine.match"],
    ["a new kind without down", { mine: { ...complete, down: undefined } }, "mine.down"],
    [
      "a new kind without failover",
      { mine: { ...complete, failover: undefined } },
      "mine.failover",
    ],
    ["a match for other", { other: { match: { status: [500] } } }, "other.match"],
    ["a match with no field", { auth: { match: {} } }, "auth.match"],
    ["a new kind's match with no field", { mine: { ...complete, match: {} } }, "mine.match"],
    ["an empty status list", { auth: { match: { status: [] } } }, "auth.match.status"],
    ["a status that is not whole", { auth: { match: { status: [4.5] } } }, "auth.match.status[0]"],
    [
      "a message that does not compile",
      { auth: { match: { message: "(" } } },
      "auth.match.message",
    ],
    [
      "an unknown connection",
      { auth: { match: { connection: ["reset"] } } },
      "auth.match.connection[0]",
    ],
    ["an empty connection list", { auth: { match: { connection: [] } } }, "auth.match.connection"],
    ["an unknown match field", { auth: { match: { body: "x" } } }, "auth.match.body"],
    ["an unknown down", { auth: { down: "forever" } }, "auth.down"],
    ["a Cooldown of 0", { auth: { down: { cooldownSeconds: 0 } } }, "auth.down.cooldownSeconds"],
    [
      "a Cooldown that is not whole",
      { auth: { down: { cooldownSeconds: 1.5 } } },
      "auth.down.cooldownSeconds",
    ],
    ["an unknown failover", { auth: { failover: "twice" } }, "auth.failover"],
    ["an unknown key", { auth: { retries: 1 } }, "auth.retries"],
  ])("rejects %s", async (_name, failureKinds, field) => {
    const issues = await issuesOf(withKinds(failureKinds));
    expect(issues).toEqual([expect.stringContaining(`backends.claude.failureKinds.${field}: `)]);
  });
});

describe("a required Resource with no live reader", () => {
  test("is a warning, not an error", async () => {
    const { warnings } = await loadJson(withRequires({ unified: 35, disk: 20, gpus: 1 }));
    const field = "backends.mlx.families.qwen.requires";
    expect(warnings).toEqual([
      {
        field: `${field}.disk`,
        message: expect.stringContaining("no live reader"),
        resource: "disk",
      },
      {
        field: `${field}.gpus`,
        message: expect.stringContaining("no live reader"),
        resource: "gpus",
      },
    ]);
  });

  test("is not warned about when it has one", async () => {
    const requires = { ram: 1, vram: 1, unified: 1, cpu: 1 };
    expect((await loadJson(withRequires(requires))).warnings).toEqual([]);
  });
});
