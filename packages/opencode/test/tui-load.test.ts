import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { binary, startOpenCode } from "./opencode.ts";
import { startTui } from "./tui-terminal.ts";

describe.skipIf(!binary)("the TUI plugin in OpenCode", () => {
  test("shows the Route of the session once its first prompt pins it", async () => {
    const opencode = await startOpenCode();
    await opencode.models();
    const sessionID = await opencode.session({ providerID: "claude-agent", id: "auto" });
    const tui = await startTui(opencode, sessionID);
    await tui.shows("Model Match claude-agent");
    await opencode.prompt(sessionID, "Fix the typo");
    await tui.shows("claude-agent/claude-haiku-4-5 (low)");
    // A few, from the start and from loading. Asking in a loop makes hundreds.
    await Bun.sleep(1000);
    expect(tui.stateCalls.length).toBeGreaterThan(0);
    expect(tui.stateCalls.length).toBeLessThan(10);
  }, 90_000);

  test("loads from this package's folder, as the README says", async () => {
    const opencode = await startOpenCode({ config: "{" });
    await opencode.models();
    const tui = await startTui(opencode, undefined, join(import.meta.dir, ".."));
    await tui.shows("Model Match is off");
  }, 90_000);

  test("shows a Notice that was sent before it started", async () => {
    const opencode = await startOpenCode({ config: "{" });
    await opencode.models();
    const tui = await startTui(opencode);
    await tui.shows("Model Match is off");
  }, 90_000);
});
