import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { Effect } from "effect";
import type { Alias } from "../src/alias.ts";
import { keepAlias } from "../src/plugin.ts";

/** How often the alias is said to be gone, when it has no host and these events arrive. */
const toldAfter = async (events: readonly object[]) => {
  let told = 0;
  const ctx = {
    location: { directory: "/project" },
    model: { transform: async () => ({ dispose: async () => {} }) },
    event: {
      subscribe: async function* () {
        yield* events;
      },
    },
  } as unknown as Plugin.Context;
  const watch = await keepAlias(ctx, { hosted: false } as Alias, async () => {
    told += 1;
  });
  await Effect.runPromise(watch);
  return told;
};

const event = (type: string, directory: string) => ({ type, location: { directory } });

// Before the plugins have loaded, a Backend's provider may just not be there yet.
test("another directory's events don't say that the Alias host is gone", async () => {
  const other = [event("plugin.updated", "/other"), event("model.updated", "/other")];
  expect(await toldAfter(other)).toBe(0);
  expect(await toldAfter([...other, event("model.updated", "/project")])).toBe(0);
  expect(await toldAfter([event("plugin.updated", "/project")])).toBe(1);
});

test("an event without a location counts", async () => {
  expect(await toldAfter([{ type: "plugin.updated" }])).toBe(1);
});
