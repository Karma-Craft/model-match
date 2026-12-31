import { onTestFinished } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { buildTui } from "../build.ts";
import { binary, type startOpenCode } from "./opencode.ts";

type OpenCode = Awaited<ReturnType<typeof startOpenCode>>;

/** The server stops first at the end of a test, which cuts the event stream. */
async function* untilCut(body: ReadableStream<Uint8Array>) {
  try {
    yield* body;
  } catch {}
}

/** Passes the TUI's requests on to the server, and keeps the body of each call of `state`. */
const countStateCalls = (server: string) => {
  const calls: string[] = [];
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // The event stream stays open.
    idleTimeout: 0,
    fetch: async (request) => {
      const { pathname, search } = new URL(request.url);
      const body = request.body ? await request.arrayBuffer() : undefined;
      if (pathname.includes("model-match") && pathname.endsWith("/state")) {
        calls.push(new TextDecoder().decode(body));
      }
      const response = await fetch(`${server}${pathname}${search}`, {
        method: request.method,
        headers: request.headers,
        signal: request.signal,
        // The bytes go through as they are, under the headers that describe them.
        decompress: false,
        ...(body && { body }),
      });
      return new Response(response.body && untilCut(response.body), response);
    },
    // The server stops first, at the end of a test.
    error: () => new Response(null, { status: 502 }),
  });
  onTestFinished(() => void proxy.stop(true));
  return { url: proxy.url.origin, calls };
};

/** Runs OpenCode's TUI on the test's server, with the built TUI plugin in its plugin list. */
export const startTui = async (
  opencode: OpenCode,
  sessionID?: string,
  /** The folder for `cli.json` to list: the built one by default, or `null` for no list. */
  folder?: string | null,
) => {
  if (!binary) throw new Error("MODELMATCH_TEST_OPENCODE is not set");
  const plugin = folder === undefined ? join(opencode.root, "tui") : folder;
  if (folder === undefined) await buildTui(join(opencode.root, "tui"));
  await writeFile(
    join(opencode.root, "config/opencode/cli.json"),
    JSON.stringify(plugin === null ? {} : { plugins: [plugin] }),
  );
  const proxy = countStateCalls(opencode.url);
  let output = "";
  const decoder = new TextDecoder();
  const child = Bun.spawn(
    [binary, "--server", proxy.url, ...(sessionID ? ["--session", sessionID] : [])],
    {
      cwd: opencode.directory,
      env: { ...opencode.env, TERM: "xterm-256color" },
      // Wide enough for the sidebar.
      terminal: {
        cols: 200,
        rows: 50,
        data: (_terminal, data) => {
          output += decoder.decode(data, { stream: true });
        },
      },
    },
  );
  onTestFinished(async () => {
    child.kill("SIGKILL");
    await child.exited;
    child.terminal?.close();
  });
  return {
    stateCalls: proxy.calls,
    /** Waits until the terminal has been told to draw this text. */
    shows: async (text: string) => {
      const deadline = Date.now() + 20_000;
      while (!stripVTControlCharacters(output).includes(text)) {
        if (Date.now() > deadline) {
          throw new Error(`Not shown: ${text}\n${stripVTControlCharacters(output).slice(-4000)}`);
        }
        await Bun.sleep(50);
      }
    },
  };
};
