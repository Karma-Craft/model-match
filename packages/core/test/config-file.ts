import { onTestFinished } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Effect, Schema } from "effect";
import { loadConfig } from "../src/index.ts";

/** An empty home directory, removed when the test that asked for it ends. */
export const makeHome = async () => {
  const home = await mkdtemp(join(tmpdir(), "model-match-home-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  return home;
};

export const write = async (path: string, text: string) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return path;
};

/** The sub-schema of an adapter that is installed in these tests. */
export const adapters = {
  agent: Schema.Struct({ enable: Schema.Boolean }),
};

export const load = (env: Record<string, string>) =>
  Effect.runPromise(loadConfig({ adapters, env }));

export const loadError = (env: Record<string, string>) =>
  Effect.runPromise(Effect.flip(loadConfig({ adapters, env })));

const fileEnv = async (config: unknown) => {
  const home = await makeHome();
  const path = await write(join(home, "config.json"), JSON.stringify(config));
  return { HOME: home, MODELMATCH_CONFIG: path };
};

/** Loads a config that is written to a file first. */
export const loadJson = async (config: unknown) => load(await fileEnv(config));

/** The `field: message` lines of a config that must not load. */
export const issuesOf = async (config: unknown) => {
  const error = await loadError(await fileEnv(config));
  if (error._tag !== "ConfigInvalid") throw error;
  return error.issues.map(({ field, message }) => `${field}: ${message}`);
};
