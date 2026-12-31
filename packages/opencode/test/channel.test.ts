import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { Effect } from "effect";
import { openChannel } from "../src/plugin.ts";
import type { PluginState, pluginRpc } from "../src/rpc.ts";

test("keeps the Route of only the 256 sessions last switched or asked about", async () => {
  let state: (input: { sessionID: string }) => Promise<PluginState> = async () => ({ notices: [] });
  const channel = await openChannel({
    rpc: {
      register: async (_rpc: typeof pluginRpc, methods: { state: typeof state }) => {
        state = methods.state;
        return { events: { emit: async () => {} } };
      },
    },
  } as unknown as Plugin.Context);
  const routeOf = async (sessionID: string) => (await state({ sessionID })).route;
  const route = { providerID: "openai", id: "gpt-6" };
  const switched = (index: number) => Effect.runPromise(channel.routed(`ses_${index}`, route));
  for (let index = 0; index < 256; index++) await switched(index);
  expect(await routeOf("ses_0")).toEqual(route);
  await switched(256);
  expect(await routeOf("ses_0")).toEqual(route);
  expect(await routeOf("ses_1")).toBeUndefined();
  expect(await routeOf("ses_256")).toEqual(route);
});
