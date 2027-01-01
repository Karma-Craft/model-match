import { describe, expect, onTestFinished, test } from "bun:test";
import type { Snapshot } from "../../core/src/ports/resources.ts";
import { binary, claudeBackend, claudeModels, startOpenCode } from "./opencode.ts";

const alias = { providerID: "claude-agent", id: "auto" };
const small = { providerID: "mlx", id: "local-small" };
const fixedResources = { cpu: { available: 2, total: 2, unit: "cores" } } satisfies Snapshot;

/** The port of a server, and the server itself once it is started. */
const probeTarget = async () => {
  const probes: string[] = [];
  const start = (port: number) =>
    Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch: ({ url }) => {
        probes.push(new URL(url).pathname);
        return new Response('{"data":[]}');
      },
    });
  let server: ReturnType<typeof start> | undefined = start(0);
  const { port } = server;
  if (port === undefined) throw new Error("the stub has no port");
  await server.stop(true);
  server = undefined;
  onTestFinished(() => server?.stop(true));
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    probes,
    up: () => {
      server = start(port);
    },
  };
};

/**
 * OpenCode with a cloud Backend and a local one that wins at its Tier. Only the Probe goes to the
 * local server's `baseURL`: the stub cloud answers the LLM requests of both.
 */
const startWithLocal = async (
  baseURL: string,
  requires: Record<string, number>,
  resources?: Snapshot,
) =>
  startOpenCode({
    ...(resources === undefined ? {} : { resources }),
    config: {
      backends: {
        claude: claudeBackend,
        mlx: {
          location: "local",
          baseURL,
          families: { small: { tier: 2, match: "local-small", efforts: ["low"], requires } },
        },
      },
      adapters: { opencode: { enable: true, providers: { claude: "claude-agent" } } },
    },
    providers: { "claude-agent": claudeModels, mlx: { "local-small": ["low"] } },
  });

type OpenCode = Awaited<ReturnType<typeof startWithLocal>>;
const firstPrompt = async (opencode: OpenCode) =>
  opencode.prompt(await opencode.session(alias), "Fix the typo");
const titles = ({ events }: OpenCode) =>
  events.flatMap(({ type, data }) =>
    type === "rpc.model-match.notice" ? [(data as { title: string }).title] : [],
  );

// Test titles with an Acceptance case ID also run against the installed flake package.
describe.skipIf(!binary)("a local Backend in the real OpenCode", () => {
  test("9.divert-recovery: a stopped server causes a Divert, and a passing Probe Recovers it", async () => {
    const target = await probeTarget();
    const opencode = await startWithLocal(target.baseURL, { cpu: 1 }, fixedResources);
    expect(await firstPrompt(opencode)).toMatchObject([{ model: "claude-haiku-4-5" }]);
    expect(titles(opencode)).toEqual(["Model Match Divert"]);

    target.up();
    // A Probe's result stands for 5 s. The Cooldown is 30 s, so only a Probe can end it.
    await Bun.sleep(5200);
    expect(await firstPrompt(opencode)).toMatchObject([{ model: "local-small" }]);
    expect(target.probes).toEqual(["/v1/models"]);
  }, 60_000);

  test("9.insufficient-resource: a Family that doesn't fit is not routed to, until it is resident", async () => {
    const target = await probeTarget();
    target.up();
    const opencode = await startWithLocal(target.baseURL, { cpu: 3 }, fixedResources);
    expect(await firstPrompt(opencode)).toMatchObject([{ model: "claude-haiku-4-5" }]);
    expect(opencode.log()).toContain("backends.mlx.families.small: insufficient-resource");
    expect(target.probes).toEqual([]);

    // A request of the model that the user picked shows that it is loaded.
    await opencode.prompt(await opencode.session(small), "Load the model");
    // The core hears of it through an event, so give it until it has.
    await Bun.sleep(1000);
    expect(await firstPrompt(opencode)).toMatchObject([{ model: "local-small" }]);
  }, 60_000);

  test("9.live-cpu: the default plugin admits a local Family using live CPU", async () => {
    const target = await probeTarget();
    target.up();
    // Zero fits even under load, but an unreadable Resource still rejects the Family.
    const opencode = await startWithLocal(target.baseURL, { cpu: 0 });
    expect(await firstPrompt(opencode)).toMatchObject([{ model: "local-small" }]);
    expect(target.probes).toEqual(["/v1/models"]);
  }, 60_000);
});
