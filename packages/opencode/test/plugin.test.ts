import { describe, expect, test } from "bun:test";
import { reply, send } from "../../core/test/fake-classifier.ts";
import {
  binary,
  claudeBackend,
  claudeModels,
  config,
  type ModelRef,
  startOpenCode,
} from "./opencode.ts";

type OpenCode = Awaited<ReturnType<typeof startOpenCode>>;

const alias = { providerID: "claude-agent", id: "auto" };
const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const aliases = async (opencode: OpenCode) =>
  (await opencode.models()).filter(({ name }) => name === "Model Match");

const firstPrompt = async (opencode: OpenCode, model: ModelRef = alias) =>
  opencode.prompt(await opencode.session(model), "Fix the typo");

/** config.json with another `adapters.opencode`, or other Families of `claude`. */
const configWith = (opencode: object, families: object = claudeBackend.families) => ({
  backends: { claude: { ...claudeBackend, families } },
  adapters: { opencode: { ...config.adapters.opencode, ...opencode } },
});

const notices = ({ events }: OpenCode) =>
  events.filter(({ type }) => type === "rpc.model-match.notice").map(({ data }) => data);

describe.skipIf(!binary)("the Router alias", () => {
  test("is one model, with the Efforts of the Backing model", async () => {
    const opencode = await startOpenCode();
    const found = await aliases(opencode);
    expect(found).toMatchObject([alias]);
    expect(found[0]?.variants.map(({ id }) => id)).toEqual(["low", "medium", "high"]);
  }, 60_000);

  // OpenCode applies the models of opencode.json after it has asked the plugins for theirs.
  test("copies the Backing model with what opencode.json says of it", async () => {
    const sonnet = { modelID: "sonnet-upstream" };
    const opencode = await startOpenCode({
      providers: { "claude-agent": { ...claudeModels, "claude-sonnet-5": sonnet } },
    });
    await aliases(opencode);
    const answered = await opencode.synthetic(await opencode.session(alias), "A task ended");
    expect(answered).toMatchObject([{ model: "sonnet-upstream" }]);
  }, 60_000);

  test("does not copy a model that opencode.json disables", async () => {
    const opencode = await startOpenCode({
      providers: { "claude-agent": { ...claudeModels, "claude-sonnet-5": { disabled: true } } },
    });
    opencode.classifier.respond = send(reply({ choice: "o9" }));
    await aliases(opencode);
    const answered = await opencode.synthetic(await opencode.session(alias), "A task ended");
    expect(answered).toMatchObject([{ model: "claude-opus-5" }]);
    expect(await firstPrompt(opencode)).toMatchObject([{ model: "claude-opus-5" }]);
  }, 60_000);

  // The requests above come after the model list, which has loaded the plugins. These don't, and
  // OpenCode doesn't wait for the alias to be added again. Without a key, the Classifier gives the
  // plugin no time to catch up.
  test.each([
    ["a synthetic turn", "synthetic"],
    ["a prompt that falls back to it", "prompt"],
  ] as const)(
    "is up to date for %s that is the first request of a project",
    async (_name, request) => {
      const opencode = await startOpenCode({
        providers: { "claude-agent": { ...claudeModels, "claude-sonnet-5": { disabled: true } } },
        config: (url) => ({ ...config, classifier: { url, key: { env: "NO_SUCH_KEY" } } }),
      });
      const answered = await opencode[request](await opencode.session(alias), "Fix the typo");
      expect(answered).toMatchObject([{ model: "claude-opus-5" }]);
    },
    60_000,
  );

  const openai = { location: "cloud", families: { gpt: { tier: 4, match: "gpt-.*" } } };
  const empty = { location: "cloud", families: { gone: { tier: 4, match: "gone" } } };
  const providers = { "claude-agent": claudeModels, openai: { "gpt-6": [] } };

  test.each([
    ["the first declared Backend", [], "claude-agent"],
    ["the Backend that alias.hosts puts first", ["openai"], "openai"],
    ["the next one, if a Backend has no Backing model", ["empty", "openai"], "openai"],
  ])(
    "is hosted by %s",
    async (_name, hosts, providerID) => {
      const opencode = await startOpenCode({
        providers,
        config: {
          backends: { claude: claudeBackend, empty, openai },
          adapters: { opencode: { ...config.adapters.opencode, alias: { hosts } } },
        },
      });
      expect(await aliases(opencode)).toMatchObject([{ providerID, id: "auto" }]);
    },
    60_000,
  );

  test("routes to another Backend than its host", async () => {
    const opencode = await startOpenCode({
      providers,
      config: {
        backends: { claude: claudeBackend, openai },
        adapters: { opencode: { ...config.adapters.opencode, alias: { hosts: ["openai"] } } },
      },
    });
    const answered = await firstPrompt(opencode, { providerID: "openai", id: "auto" });
    expect(answered).toMatchObject([{ model: "claude-haiku-4-5" }]);
  }, 60_000);

  test("is never routed to, even if a Family matches every ID", async () => {
    // By version "auto" is the oldest, so it can only win where it is the only match.
    const families = { any: { tier: 2, match: "auto|none-.*" }, ...claudeBackend.families };
    const opencode = await startOpenCode({ config: configWith({}, families) });
    expect(await firstPrompt(opencode)).toMatchObject([{ model: "claude-haiku-4-5" }]);
  }, 60_000);

  test("does not replace a model of the provider that is called auto", async () => {
    const opencode = await startOpenCode({
      providers: { "claude-agent": { ...claudeModels, auto: [] } },
    });
    expect(await aliases(opencode)).toEqual([]);
    expect(await firstPrompt(opencode)).toMatchObject([{ model: "auto" }]);
    expect(opencode.classifier.requests).toEqual([]);
  }, 60_000);
});

describe.skipIf(!binary)("a first prompt", () => {
  test("is sent with OpenCode's own name for the Effort", async () => {
    const opencode = await startOpenCode({
      providers: { "claude-agent": { ...claudeModels, "claude-haiku-4-5": ["minimal"] } },
      config: configWith({ efforts: { claude: { low: "minimal" } } }),
    });
    expect(await firstPrompt(opencode)).toMatchObject([{ effort: "minimal" }]);
  }, 60_000);

  // What the README says of a Family's Efforts.
  test("fails if OpenCode lists no variant for its Effort", async () => {
    const opencode = await startOpenCode({
      config: configWith({ efforts: { claude: { low: "minimal" } } }),
    });
    const session = await opencode.session(alias);
    expect(await opencode.prompt(session, "Fix the typo")).toEqual([]);
    expect((await opencode.messages(session)).at(-1)).toMatchObject({ outcome: "failed" });
  }, 60_000);

  test("keeps the Effort that the user chose on the alias", async () => {
    const opencode = await startOpenCode();
    const answered = await firstPrompt(opencode, { ...alias, variant: "high" });
    expect(answered).toMatchObject([{ model: "claude-haiku-4-5", effort: "high" }]);
  }, 60_000);

  test("takes an Effort chosen when the alias is picked again", async () => {
    const opencode = await startOpenCode();
    const session = await opencode.session(alias);
    await opencode.prompt(session, "The first prompt");
    // Haiku has no `medium`, and the nearest levels tie, so the higher one is sent.
    await opencode.pick(session, { ...alias, variant: "medium" });
    expect(await opencode.prompt(session, "The second prompt")).toMatchObject([
      { model: "claude-haiku-4-5", effort: "high" },
    ]);
    expect(opencode.classifier.requests).toHaveLength(1);
  }, 60_000);

  const { haiku } = claudeBackend.families;

  test("is not classified if one Candidate has no Effort to choose", async () => {
    const families = { haiku: { ...haiku, efforts: ["none"] } };
    const opencode = await startOpenCode({ config: configWith({}, families) });
    const session = await opencode.session(alias);
    const [answered] = await opencode.prompt(session, "Fix the typo");
    expect(answered?.model).toBe("claude-haiku-4-5");
    expect(answered).not.toHaveProperty("effort");
    expect(opencode.classifier.requests).toEqual([]);
    expect((await opencode.messages(session))[0]).toMatchObject({
      type: "model-switched",
      model: { id: "claude-haiku-4-5" },
    });
  }, 60_000);

  test("is not classified if config disables every Effort of the one Candidate", async () => {
    const opencode = await startOpenCode({
      config: { ...configWith({}, { haiku }), routing: { disabledEfforts: ["low", "high"] } },
    });
    expect(await firstPrompt(opencode)).toMatchObject([{ model: "claude-haiku-4-5" }]);
    expect(opencode.classifier.requests).toEqual([]);
  }, 60_000);

  test("is not classified if the user chose the Effort of the one Candidate", async () => {
    const opencode = await startOpenCode({ config: configWith({}, { haiku }) });
    const answered = await firstPrompt(opencode, { ...alias, variant: "high" });
    expect(answered).toMatchObject([{ model: "claude-haiku-4-5", effort: "high" }]);
    expect(opencode.classifier.requests).toEqual([]);
  }, 60_000);

  test("of only an image is not classified, and pins the Backing model", async () => {
    const opencode = await startOpenCode();
    const session = await opencode.session(alias);
    const answered = await opencode.prompt(session, "", [{ uri: png, name: "dot.png" }]);
    expect(answered).toMatchObject([{ model: "claude-sonnet-5", effort: "medium" }]);
    expect((await opencode.messages(session))[0]).toMatchObject({
      type: "model-switched",
      model: { id: "claude-sonnet-5" },
    });
    expect(await opencode.prompt(session, "Fix the typo")).toMatchObject([
      { model: "claude-sonnet-5" },
    ]);
    expect(opencode.classifier.requests).toEqual([]);
  }, 60_000);
});

describe.skipIf(!binary)("when the Classifier can't answer", () => {
  const backing = [{ model: "claude-sonnet-5", effort: "medium" }];

  test("in time, the Backing model does", async () => {
    const opencode = await startOpenCode({
      config: (url) => ({
        ...config,
        classifier: { url, key: { env: "TEST_CLASSIFIER_KEY" }, budgetMs: 200 },
      }),
    });
    opencode.classifier.respond = () => {};
    expect(await firstPrompt(opencode)).toMatchObject(backing);
    expect(opencode.log()).toContain("ClassifierTimeout");
  }, 60_000);

  test("because it has no key, the log says so and the Backing model does", async () => {
    const opencode = await startOpenCode({
      config: (url) => ({ ...config, classifier: { url, key: { env: "NO_SUCH_KEY" } } }),
    });
    expect(await firstPrompt(opencode)).toMatchObject(backing);
    expect(opencode.log()).toContain(
      "There is no Classifier key in the environment variable NO_SUCH_KEY",
    );
    // stdout is for OpenCode's own JSON.
    expect(opencode.stdout.join("\n")).not.toContain("Classifier");
  }, 60_000);
});

describe.skipIf(!binary)("routing is off, and OpenCode works", () => {
  const haiku = { providerID: "claude-agent", id: "claude-haiku-4-5" };
  const works = async (opencode: OpenCode) => {
    expect(await aliases(opencode)).toEqual([]);
    expect(await firstPrompt(opencode, haiku)).toMatchObject([{ model: "claude-haiku-4-5" }]);
  };

  test("with an invalid config, and one Notice names the file and the field", async () => {
    const families = { haiku: { ...claudeBackend.families.haiku, tier: 9 } };
    const opencode = await startOpenCode({ config: configWith({}, families) });
    await works(opencode);
    expect(notices(opencode)).toEqual([
      {
        level: "warning",
        title: "Model Match is off",
        message: expect.stringMatching(
          /model-match\/config\.json is not a valid config\n +backends\.claude\.families\.haiku\.tier: /,
        ),
      },
    ]);
  }, 60_000);

  test("with a config that is not JSON", async () => {
    const opencode = await startOpenCode({ config: "{" });
    await works(opencode);
    expect(notices(opencode)).toMatchObject([
      { message: expect.stringMatching(/model-match\/config\.json is not valid JSON$/) },
    ]);
  }, 60_000);

  test("without a config", async () => {
    const opencode = await startOpenCode({ config: null });
    await works(opencode);
    expect(notices(opencode)).toMatchObject([
      { message: expect.stringMatching(/^There is no config file at .*config\.json$/) },
    ]);
  }, 60_000);

  test("without an adapters.opencode section, without a Notice", async () => {
    const opencode = await startOpenCode({ config: { backends: config.backends } });
    await works(opencode);
    expect(notices(opencode)).toEqual([]);
  }, 60_000);

  test("when config.json disables the adapter, without a Notice", async () => {
    const opencode = await startOpenCode({ config: configWith({ enable: false }) });
    await works(opencode);
    expect(notices(opencode)).toEqual([]);
  }, 60_000);
});
