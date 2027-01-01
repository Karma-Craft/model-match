import { onTestFinished } from "bun:test";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Snapshot } from "../../core/src/ports/resources.ts";
import { reply, send, startClassifier } from "../../core/test/fake-classifier.ts";
import { buildPlugin } from "../build.ts";
import { startCloud } from "./stub-cloud.ts";

/** The OpenCode to test against. The dev shells set it. */
export const binary = process.env.MODELMATCH_TEST_OPENCODE;

/** Long enough for a slow CI machine, and only ever reached by a failure. */
const patience = 20_000;
const password = "test-password";
const classifierKey = "test-classifier-key";

export interface ModelRef {
  readonly providerID: string;
  readonly id: string;
  readonly variant?: string;
}

interface Message {
  readonly type: string;
  readonly status?: string;
  readonly outcome?: string;
  readonly model?: ModelRef;
}

/** One provider of opencode.json: its model IDs, each with its variants or with other settings. */
export type Models = Readonly<Record<string, readonly string[] | object>>;

export const claudeModels = {
  "claude-haiku-4-5": ["low", "high"],
  "claude-sonnet-5": ["low", "medium", "high"],
  "claude-opus-5": ["high", "max"],
} satisfies Models;

export const claudeBackend = {
  location: "cloud",
  families: {
    haiku: { tier: 2, match: "claude-haiku-.*", efforts: ["low", "high"] },
    sonnet: { tier: 4, match: "claude-sonnet-.*", efforts: ["low", "medium", "high"] },
    opus: { tier: 5, match: "claude-opus-.*", efforts: ["high", "max"] },
  },
};

export const config = {
  backends: { claude: claudeBackend },
  adapters: { opencode: { enable: true, providers: { claude: "claude-agent" } } },
};

/**
 * A plugin whose providers are listed only while they are signed in to. A provider of opencode.json
 * is always listed, so it can't stand for one that disconnects.
 */
const accountsPlugin = (providers: Readonly<Record<string, readonly string[]>>, url: string) => `
export default {
  id: "test.accounts",
  setup: async (ctx) => {
    const providers = ${JSON.stringify(providers)};
    await ctx.integration.transform((editor) => {
      for (const id of Object.keys(providers)) {
        editor.update(id, (integration) => { integration.name = id; });
        editor.method.update({ integrationID: id, method: { type: "key" } });
      }
    });
    await ctx.provider.transform((editor) => {
      for (const [id, models] of Object.entries(providers)) {
        editor.update(id, (provider) => {
          provider.name = id;
          provider.package = "@opencode/ai/providers/anthropic";
          provider.settings = { baseURL: ${JSON.stringify(url)} };
        });
        for (const model of models) {
          editor.models.update(id, model, (info) => {
            info.name = model;
            info.capabilities = { tools: true, input: ["text"], output: ["text"] };
          });
        }
      }
    });
  },
};
`;

const poll = async <A>(what: string, read: () => Promise<A | undefined>, log: () => string) => {
  const deadline = Date.now() + patience;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) return value;
    await Bun.sleep(20);
  }
  throw new Error(`Timed out waiting for ${what}. OpenCode's log:\n${log()}`);
};

/**
 * Runs the real OpenCode with the installed package, or with a local build when none was requested.
 * It has its own home, only stub providers, and a dead proxy in the way of any request that is not
 * to this machine.
 */
export const startOpenCode = async (
  options: {
    /** config.json, its text, the whole of it for a Classifier at this URL, or null for no file. */
    readonly config?: object | string | null | ((classifierUrl: string) => object);
    readonly providers?: Readonly<Record<string, Models>>;
    /** Providers that are listed only while signed in to, by ID, with their model IDs. */
    readonly accounts?: Readonly<Record<string, readonly string[]>>;
    /** A provider's own server, instead of the stub cloud. */
    readonly urls?: Readonly<Record<string, string>>;
    /** The rest of opencode.json. */
    readonly settings?: object;
    /**
     * The folder of an installed package to list in `plugins`. Defaults to MODELMATCH_TEST_PACKAGE
     * in the package smoke run, or to a locally built file in OpenCode's plugins directory.
     */
    readonly installed?: string;
    /**
     * The folder of an installed package whose server plugin to link into OpenCode's plugins
     * directory, as the Home Manager module does.
     */
    readonly linked?: string;
    /** Supplies fixed Resources to the real server plugin in place of the machine's readers. */
    readonly resources?: Snapshot;
    /** More environment variables for OpenCode. */
    readonly env?: Readonly<Record<string, string>>;
  } = {},
) => {
  if (!binary) throw new Error("MODELMATCH_TEST_OPENCODE is not set");
  const folder = options.linked
    ? undefined
    : (options.installed ?? process.env.MODELMATCH_TEST_PACKAGE);
  // A missing package must fail the test, not fall back to building from source.
  const installed = folder === undefined ? undefined : await realpath(folder);
  const cloud = await startCloud();
  const classifier = await startClassifier(
    send(reply({ choice: "o1", probabilities: { o1: 0.8, o2: 0.1, o3: 0.1 }, confidence: 0.8 })),
  );
  // The real path, as OpenCode sees its own directory: macOS reaches the temporary one by a link,
  // and OpenCode would take the two paths of the project for two locations.
  const root = await realpath(await mkdtemp(join(tmpdir(), "model-match-opencode-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "project");
  const plugins = join(root, "config/opencode/plugins");
  await mkdir(directory, { recursive: true });
  await mkdir(join(root, "config/model-match"), { recursive: true });
  await mkdir(join(root, "tmp"));
  await mkdir(plugins, { recursive: true });
  if (options.resources !== undefined) {
    const artifact = installed
      ? join(installed, "dist/model-match.js")
      : (await buildPlugin(join(root, "build"))).path;
    const fixture = join(root, "with-resources.js");
    await writeFile(
      fixture,
      `import { createPlugin } from ${JSON.stringify(artifact)};
export default createPlugin(async () => (${JSON.stringify(options.resources)}));`,
    );
    // OpenCode provides its own Effect to the plugin's entry file. Keep the fixture and the
    // already-built adapter in one file so the adapter gets that same Effect instance.
    await Bun.build({
      entrypoints: [fixture],
      outdir: plugins,
      naming: "model-match.js",
      external: ["effect", "effect/*"],
      target: "node",
    });
  } else if (options.linked) {
    const file = join(options.linked, "dist/model-match.js");
    await symlink(file, join(plugins, "model-match.js"));
  } else if (installed === undefined) {
    const bundle = await buildPlugin(join(root, "build"));
    await cp(bundle.path, join(plugins, "model-match.js"));
  }
  if (options.accounts) {
    await writeFile(join(plugins, "accounts.js"), accountsPlugin(options.accounts, cloud.url));
  }

  const given = options.config === undefined ? config : options.config;
  const written = typeof given === "function" ? given(classifier.url) : given;
  if (written !== null) {
    const text =
      typeof written === "string"
        ? written
        : JSON.stringify({
            classifier: { url: classifier.url, key: { env: "TEST_CLASSIFIER_KEY" } },
            ...written,
          });
    await writeFile(join(root, "config/model-match/config.json"), text);
  }
  const provider = (name: string, models: Models) => ({
    name,
    package: "@opencode/ai/providers/anthropic",
    settings: { apiKey: "test-only", baseURL: options.urls?.[name] ?? cloud.url },
    models: Object.fromEntries(
      Object.entries(models).map(([id, model]) => [
        id,
        {
          name: id,
          capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
          ...(Array.isArray(model)
            ? { variants: model.map((effort) => ({ id: effort, settings: { effort } })) }
            : model),
        },
      ]),
    ),
  });
  await writeFile(
    join(root, "config/opencode/opencode.json"),
    JSON.stringify({
      providers: Object.fromEntries(
        Object.entries(options.providers ?? { "claude-agent": claudeModels }).map(
          ([name, models]) => [name, provider(name, models)],
        ),
      ),
      ...options.settings,
      ...(installed !== undefined && options.resources === undefined && { plugins: [installed] }),
    }),
  );

  // Nothing of the user's own environment gets through but the PATH.
  const env = {
    PATH: process.env.PATH,
    HOME: join(root, "home"),
    TMPDIR: join(root, "tmp"),
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_STATE_HOME: join(root, "state"),
    XDG_CACHE_HOME: join(root, "cache"),
    XDG_RUNTIME_DIR: join(root, "tmp"),
    OPENCODE_CONFIG_DIR: join(root, "config/opencode"),
    OPENCODE_PASSWORD: password,
    OPENCODE_DISABLE_MODELS_FETCH: "true",
    OPENCODE_DISABLE_FREE_MODELS: "true",
    OPENCODE_DISABLE_AUTOUPDATE: "true",
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1",
    TEST_CLASSIFIER_KEY: classifierKey,
    ...options.env,
  };
  const child = spawn(binary, ["serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: directory,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let log = "";
  const readLog = () => log;
  child.stderr.on("data", (chunk) => {
    log += chunk;
  });
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  // It stops by itself once its stdin closes. The kill is for one that hangs.
  onTestFinished(async () => {
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    await closed;
    clearTimeout(timer);
  });
  const stdout: string[] = [];
  createInterface(child.stdout).on("line", (line) => stdout.push(line));
  const url = await poll(
    "the server's URL",
    async () => {
      const line = stdout.find((line) => line.startsWith("{"));
      return line === undefined ? undefined : new URL(JSON.parse(line).url).origin;
    },
    readLog,
  );

  const headers = { Authorization: `Basic ${btoa(`opencode:${password}`)}` };
  const location = `location[directory]=${encodeURIComponent(directory)}`;

  // Listens before the first request that loads the plugin, so that no event is missed.
  const events: {
    readonly type: string;
    readonly data: unknown;
    readonly location?: { readonly directory: string };
  }[] = [];
  const listening = new AbortController();
  onTestFinished(() => listening.abort());
  const stream = await fetch(`${url}/api/event`, { headers, signal: listening.signal });
  const listen = async (body: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    let text = "";
    for await (const chunk of body) {
      const lines = (text + decoder.decode(chunk, { stream: true })).split("\n");
      text = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("data:")) events.push(JSON.parse(line.slice("data:".length)));
      }
    }
  };
  if (!stream.body) throw new Error("the event stream has no body");
  listen(stream.body).catch(() => {});

  const api = async (path: string, body?: object) => {
    const response = await fetch(`${url}${path}?${location}`, {
      signal: AbortSignal.timeout(patience),
      ...(body
        ? {
            method: "POST",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : { headers }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${path}: ${response.status} ${text}\n${log}`);
    if (text === "") return undefined;
    const answer = JSON.parse(text);
    // An RPC method answers with `output`, the rest of the API with `data`.
    return "output" in answer ? answer.output : answer.data;
  };

  const messages = (sessionID: string): Promise<Message[]> =>
    api(`/api/session/${sessionID}/context`);
  const idles = async (sessionID: string) =>
    (await messages(sessionID)).filter(({ type }) => type === "idle").length;
  /** How many turns of the session the event stream has ended so far. */
  const ended = (sessionID: string) =>
    events.filter(
      ({ type, data }) =>
        /^session\.execution\.(succeeded|failed|interrupted)$/.test(type) &&
        (data as { sessionID: string }).sessionID === sessionID,
    ).length;
  /**
   * Sends the session something, and waits until the agent is done with it and the event stream has
   * said so. Every event from before then has arrived too.
   */
  const turn = async (sessionID: string, path: string, body: object) => {
    const before = await idles(sessionID);
    const sent = cloud.requests.length;
    const streamed = ended(sessionID);
    await api(`/api/session/${sessionID}/${path}`, body);
    await poll(
      `the answer to ${JSON.stringify(body)}`,
      async () =>
        (await idles(sessionID)) > before && ended(sessionID) > streamed ? true : undefined,
      readLog,
    );
    return cloud.requests.slice(sent);
  };

  return {
    /** Signs in to a provider of `accounts`. */
    signIn: (providerID: string) =>
      api(`/api/integration/${providerID}/connect/key`, { key: "test-only" }),
    signOut: async (providerID: string) => {
      const { connections } = await api(`/api/integration/${providerID}`);
      for (const { id } of connections) {
        const response = await fetch(`${url}/api/credential/${id}?${location}`, {
          method: "DELETE",
          headers,
          signal: AbortSignal.timeout(patience),
        });
        if (!response.ok) throw new Error(`sign out of ${providerID}: ${response.status}\n${log}`);
      }
    },
    cloud,
    classifier,
    directory,
    url,
    /** The home of this OpenCode: its environment, and the folder that holds it. */
    env,
    root,
    api,
    events,
    stdout,
    log: readLog,
    /** What the model picker shows, once OpenCode has loaded its providers and plugins. */
    models: () =>
      poll(
        "the model list",
        async (): Promise<
          (ModelRef & { name: string; variants: { id: string }[] })[] | undefined
        > => {
          const models = await api("/api/model");
          return models.length > 0 ? models : undefined;
        },
        readLog,
      ),
    session: async (model: ModelRef): Promise<string> =>
      (await api("/api/session", { title: "test", model })).id,
    pick: (sessionID: string, model: ModelRef) => api(`/api/session/${sessionID}/model`, { model }),
    /** Each returns the LLM requests that it led to. */
    prompt: (sessionID: string, text: string, files?: object[]) =>
      turn(sessionID, "prompt", { text, ...(files && { files }) }),
    synthetic: (sessionID: string, text: string) => turn(sessionID, "synthetic", { text }),
    /** Summarizes the session's history, and waits until that is done. */
    compact: async (sessionID: string) => {
      await api(`/api/session/${sessionID}/compact`, {});
      await poll(
        "the compaction",
        async () =>
          (await messages(sessionID)).find(
            ({ type, status }) => type === "compaction" && status === "completed",
          ),
        readLog,
      );
    },
    messages,
  };
};
