import { describe, expect, test } from "bun:test";
import { binary, claudeBackend, claudeModels, config, startOpenCode } from "./opencode.ts";

type OpenCode = Awaited<ReturnType<typeof startOpenCode>>;

const backup = { location: "cloud", families: { gpt: { tier: 4, match: "gpt-.*" } } };
const twoHosts = {
  backends: { claude: claudeBackend, backup },
  adapters: config.adapters,
};
const accounts = { "claude-agent": Object.keys(claudeModels) };

/** Waits for the providers that hold the Router alias to be these. */
const aliasIn = async (opencode: OpenCode, providers: string[]) => {
  let found: string[] = [];
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; await Bun.sleep(20)) {
    found = (await opencode.models())
      .filter(({ name }) => name === "Model Match")
      .map(({ providerID }) => providerID);
    if (JSON.stringify(found) === JSON.stringify(providers)) break;
  }
  expect(found).toEqual(providers);
};

/** The Notices of the project. OpenCode runs the plugin for other directories of its own too. */
const notices = ({ events, directory }: OpenCode) =>
  events.flatMap(({ type, data, location }) =>
    type === "rpc.model-match.notice" && location?.directory === directory
      ? [(data as { title: string }).title]
      : [],
  );

// Test titles with an Acceptance case ID also run against the installed flake package.
describe.skipIf(!binary)("the Alias host in the real OpenCode", () => {
  test("8.alias-host: disconnect it and the alias moves on, reconnect it and the alias moves back", async () => {
    const opencode = await startOpenCode({
      config: twoHosts,
      accounts,
      providers: { backup: { "gpt-6": [] } },
    });
    await aliasIn(opencode, ["backup"]);
    await opencode.signIn("claude-agent");
    await aliasIn(opencode, ["claude-agent"]);
    await opencode.signOut("claude-agent");
    await aliasIn(opencode, ["backup"]);
    await opencode.signIn("claude-agent");
    await aliasIn(opencode, ["claude-agent"]);
    expect(notices(opencode)).toEqual([]);
  }, 60_000);

  test("with none connected, there is no alias, and one Notice each time it goes", async () => {
    const opencode = await startOpenCode({
      accounts,
      // A model of no Backend, so that OpenCode has something to list.
      providers: { other: { unrouted: [] } },
    });
    const gone = ["Model Match has no Alias host"];
    await aliasIn(opencode, []);
    await Bun.sleep(1000);
    expect(notices(opencode)).toEqual(gone);

    await opencode.signIn("claude-agent");
    await aliasIn(opencode, ["claude-agent"]);
    await opencode.signOut("claude-agent");
    await aliasIn(opencode, []);
    await Bun.sleep(1000);
    expect(notices(opencode)).toEqual([...gone, ...gone]);
  }, 60_000);

  // What the README says of opencode.json.
  test("stays on a provider of opencode.json that is signed out", async () => {
    const opencode = await startOpenCode({ config: twoHosts, accounts });
    await aliasIn(opencode, ["claude-agent"]);
    await opencode.signIn("claude-agent");
    await opencode.signOut("claude-agent");
    await Bun.sleep(1000);
    await aliasIn(opencode, ["claude-agent"]);
  }, 60_000);

  test("moves without moving a pinned session", async () => {
    const opencode = await startOpenCode({
      config: {
        ...twoHosts,
        adapters: { opencode: { ...config.adapters.opencode, alias: { hosts: ["backup"] } } },
      },
      accounts: { backup: ["gpt-6"] },
    });
    // The sign-in method is there once the plugins have loaded, which the model list waits for.
    await aliasIn(opencode, ["claude-agent"]);
    await opencode.signIn("backup");
    await aliasIn(opencode, ["backup"]);
    const session = await opencode.session({ providerID: "backup", id: "auto" });
    const pinned = [{ model: "claude-haiku-4-5" }];
    expect(await opencode.prompt(session, "Fix the typo")).toMatchObject(pinned);
    await opencode.signOut("backup");
    await aliasIn(opencode, ["claude-agent"]);
    expect(await opencode.prompt(session, "Fix another")).toMatchObject(pinned);
  }, 60_000);
});
