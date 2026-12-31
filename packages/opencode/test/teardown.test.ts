import { expect, onTestFinished, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import plugin from "../src/plugin.ts";

// OpenCode closes a plugin's subscriptions itself only after the cleanup has run.
test("the cleanup stops watching the model catalog", async () => {
  const dir = await mkdtemp(join(tmpdir(), "model-match-opencode-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  await writeFile(path, JSON.stringify({ backends: {}, adapters: { opencode: { enable: true } } }));
  const previous = process.env.MODELMATCH_CONFIG;
  process.env.MODELMATCH_CONFIG = path;
  onTestFinished(() => {
    if (previous === undefined) delete process.env.MODELMATCH_CONFIG;
    else process.env.MODELMATCH_CONFIG = previous;
  });

  const watching = Promise.withResolvers<AbortSignal>();
  const registration = { dispose: async () => {} };
  const ctx = {
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    model: { transform: async () => registration },
    session: { hook: async () => registration },
    event: {
      // Gives no events, and ends when it is aborted, as OpenCode's does.
      async *subscribe({ signal }: { signal: AbortSignal }) {
        watching.resolve(signal);
        await new Promise((resolve) => signal.addEventListener("abort", resolve));
      },
    },
  } as unknown as Plugin.Context;

  const cleanup = await plugin.setup(ctx);
  const signal = await watching.promise;
  expect(signal.aborted).toBe(false);
  await cleanup?.();
  expect(signal.aborted).toBe(true);
});
