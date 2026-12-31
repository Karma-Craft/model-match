import { describe, onTestFinished, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { buildTui } from "../build.ts";
import { binary, startOpenCode } from "./opencode.ts";

type OpenCode = Awaited<ReturnType<typeof startOpenCode>>;

/** Runs OpenCode's TUI on the test's server, with the built TUI plugin in its plugin list. */
const startTui = async (opencode: OpenCode, sessionID?: string) => {
  if (!binary) throw new Error("MODELMATCH_TEST_OPENCODE is not set");
  const plugin = join(opencode.root, "tui");
  await buildTui(plugin);
  await writeFile(
    join(opencode.root, "config/opencode/cli.json"),
    JSON.stringify({ plugins: [plugin] }),
  );
  let output = "";
  const decoder = new TextDecoder();
  const child = Bun.spawn(
    [binary, "--server", opencode.url, ...(sessionID ? ["--session", sessionID] : [])],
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

describe.skipIf(!binary)("the TUI plugin in OpenCode", () => {
  test("shows the Route of the session once its first prompt pins it", async () => {
    const opencode = await startOpenCode();
    await opencode.models();
    const sessionID = await opencode.session({ providerID: "claude-agent", id: "auto" });
    const tui = await startTui(opencode, sessionID);
    await tui.shows("Model Match claude-agent");
    await opencode.prompt(sessionID, "Fix the typo");
    await tui.shows("claude-agent/claude-haiku-4-5 (low)");
  }, 90_000);

  test("shows a Notice that was sent before it started", async () => {
    const opencode = await startOpenCode({ config: "{" });
    await opencode.models();
    const tui = await startTui(opencode);
    await tui.shows("Model Match is off");
  }, 90_000);
});
