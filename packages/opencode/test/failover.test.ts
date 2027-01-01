import { describe, expect, test } from "bun:test";
import { claudeBackend, claudeModels, binary, config, startOpenCode } from "./opencode.ts";

const alias = { providerID: "claude-agent", id: "auto" };
const haiku = { providerID: "claude-agent", id: "claude-haiku-4-5", variant: "low" };
const other = { providerID: "other-agent", id: "other-haiku", variant: "low" };

/** A second Backend with one Family at the Tier that the fake Classifier's answer leads to. */
const twoBackends = {
  backends: {
    claude: claudeBackend,
    other: {
      location: "cloud",
      families: { haiku: { tier: 2, match: "other-haiku", efforts: ["low", "high"] } },
    },
  },
  adapters: {
    opencode: { enable: true, providers: { claude: "claude-agent", other: "other-agent" } },
  },
};
const providers = {
  "claude-agent": claudeModels,
  "other-agent": { "other-haiku": ["low", "high"] },
};

type OpenCode = Awaited<ReturnType<typeof startOpenCode>>;
const notices = ({ events }: OpenCode) =>
  events.flatMap(({ type, data }) => (type === "rpc.model-match.notice" ? [data] : []));

// Test titles with an Acceptance case ID also run against the installed flake package.
describe.skipIf(!binary)("a failed request in the real OpenCode", () => {
  test("6.expired-login: an expired login marks the Backend Down", async () => {
    const opencode = await startOpenCode({ config });
    const session = await opencode.session(alias);
    opencode.cloud.rejected.set("claude-haiku-4-5", 401);
    await opencode.prompt(session, "Fix the typo");
    // With no other Backend there is no target.
    expect((await opencode.messages(session)).at(-2)?.model).toEqual(haiku);
    expect(notices(opencode)).toEqual([]);
    const asked = opencode.classifier.requests.length;
    const answered = await opencode.prompt(await opencode.session(alias), "Fix another typo");
    expect(opencode.classifier.requests).toHaveLength(asked);
    expect(answered).toMatchObject([{ model: "claude-sonnet-5", effort: "medium" }]);
  }, 60_000);

  test.each([401, 503])(
    "a %d moves the session to another Backend, which answers the same turn",
    async (status) => {
      const opencode = await startOpenCode({ config: twoBackends, providers });
      const session = await opencode.session(alias);
      opencode.cloud.rejected.set("claude-haiku-4-5", status);
      const sent = await opencode.prompt(session, "Fix the typo");
      expect(sent.map(({ model }) => model)).toEqual(["claude-haiku-4-5", "other-haiku"]);
      expect(sent[1]?.effort).toBe("low");
      expect((await opencode.messages(session)).at(-2)?.model).toEqual(other);
      expect(notices(opencode)).toMatchObject([{ title: "Model Match Failover" }]);

      // A new session is diverted before its first request.
      const next = await opencode.session(alias);
      expect(await opencode.prompt(next, "Fix another typo")).toMatchObject([
        { model: "other-haiku", effort: "low" },
      ]);
      expect(notices(opencode)).toMatchObject([{}, { title: "Model Match Divert" }]);
    },
    60_000,
  );

  test("a failed compaction leaves the session where it is", async () => {
    const opencode = await startOpenCode({ config: twoBackends, providers });
    const session = await opencode.session(alias);
    await opencode.prompt(session, "Fix the typo");
    opencode.cloud.rejected.set("claude-haiku-4-5", 401);
    const sent = opencode.cloud.requests.length;
    await opencode.api(`/api/session/${session}/compact`, {});
    const compaction = async () =>
      (await opencode.messages(session)).find(({ type }) => type === "compaction");
    while ((await compaction())?.status !== "failed") await Bun.sleep(20);
    expect(opencode.cloud.requests.slice(sent).map(({ model }) => model)).toEqual([
      "claude-haiku-4-5",
    ]);
    expect(notices(opencode)).toEqual([]);
    // The Backend is Down all the same.
    expect(await opencode.prompt(await opencode.session(alias), "Fix another typo")).toMatchObject([
      { model: "other-haiku" },
    ]);
  }, 60_000);

  test("a failed compaction whose body is cut off keeps its status", async () => {
    const opencode = await startOpenCode({ config: twoBackends, providers });
    const session = await opencode.session(alias);
    await opencode.prompt(session, "Fix the typo");
    opencode.cloud.rejected.set("claude-haiku-4-5", 401);
    opencode.cloud.truncated.add("claude-haiku-4-5");
    await opencode.api(`/api/session/${session}/compact`, {});
    const compaction = async () =>
      (await opencode.messages(session)).find(({ type }) => type === "compaction");
    while ((await compaction())?.status !== "failed") await Bun.sleep(20);
    expect(await opencode.prompt(await opencode.session(alias), "Fix another typo")).toMatchObject([
      { model: "other-haiku" },
    ]);
  }, 60_000);

  test("a refused connection takes a local Backend Down as unreachable", async () => {
    const local = {
      backends: {
        claude: claudeBackend,
        mlx: {
          location: "local",
          // The discard port, where nothing listens.
          baseURL: "http://127.0.0.1:9/v1",
          // A Probe would divert the session before its request.
          probe: false,
          families: { small: { tier: 2, match: "local-small", efforts: ["low"] } },
        },
      },
      adapters: { opencode: { enable: true, providers: { claude: "claude-agent" } } },
    };
    const opencode = await startOpenCode({
      config: local,
      providers: { "claude-agent": claudeModels, mlx: { "local-small": ["low"] } },
      urls: { mlx: "http://127.0.0.1:9/v1" },
    });
    const session = await opencode.session(alias);
    const sent = await opencode.prompt(session, "Fix the typo");
    expect(sent).toMatchObject([{ model: "claude-haiku-4-5", effort: "low" }]);
    expect(notices(opencode)).toMatchObject([
      { message: expect.stringContaining("A request to mlx failed (unreachable)") },
    ]);
  }, 60_000);

  test("a switch to another credential Recovers the Backend", async () => {
    // `claude-agent` takes no key, so this Backend is another provider of OpenCode.
    const keyed = {
      backends: { claude: claudeBackend },
      adapters: { opencode: { enable: true, providers: { claude: "stub" } } },
    };
    const opencode = await startOpenCode({ config: keyed, providers: { stub: claudeModels } });
    const alias = { providerID: "stub", id: "auto" };
    await opencode.models();
    const connect = (key: string) =>
      opencode.api("/api/integration/stub/connect/key", { key, label: key });
    const connections = async (): Promise<{ id: string; label: string }[]> =>
      (await opencode.api("/api/integration/stub")).connections;

    await connect("first");
    await connect("second");
    // The active connection is listed first, which `activeConnection` relies on.
    expect((await connections()).map(({ label }) => label)).toEqual(["second", "first"]);
    const [, first] = await connections();
    await opencode.api(`/api/credential/${first?.id}/activate`, {});
    expect((await connections()).map(({ label }) => label)).toEqual(["first", "second"]);

    opencode.cloud.rejected.set("claude-haiku-4-5", 401);
    await opencode.prompt(await opencode.session(alias), "Fix the typo");
    opencode.cloud.rejected.clear();
    const down = await opencode.prompt(await opencode.session(alias), "While it is Down");
    expect(down).toMatchObject([{ model: "claude-sonnet-5" }]);

    const [, second] = await connections();
    await opencode.api(`/api/credential/${second?.id}/activate`, {});
    // The core hears of the switch through an event, so give it until it has.
    await Bun.sleep(1000);
    const recovered = await opencode.prompt(await opencode.session(alias), "Once it Recovered");
    expect(recovered).toMatchObject([{ model: "claude-haiku-4-5" }]);
  }, 60_000);
});
