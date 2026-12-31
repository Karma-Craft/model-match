// The installed package in the real OpenCode, listed by its folder in opencode.json alone.
// `ci/scripts/package-smoke.ts` runs this against the flake package and the npm pack tarball.
import { describe, expect, test } from "bun:test";
import { reply, send } from "../../core/test/fake-classifier.ts";
import { binary, startOpenCode } from "./opencode.ts";
import { startTui } from "./tui-terminal.ts";

const installed = process.env.MODELMATCH_TEST_PACKAGE;
const alias = { providerID: "claude-agent", id: "auto" };

// The numbers are those of the spec's Acceptance scenarios.
describe.skipIf(!binary || !installed)("the installed package in the real OpenCode", () => {
  const start = () => startOpenCode({ installed: installed ?? "" });

  test("1. a prompt on the Router alias is answered by the Band's Candidate", async () => {
    const opencode = await start();
    await opencode.models();
    const session = await opencode.session(alias);
    const answered = await opencode.prompt(session, "Fix the typo in the README");
    expect(opencode.classifier.requests).toMatchObject([
      {
        method: "POST",
        path: "/v1/systemone",
        headers: { authorization: "Bearer test-classifier-key" },
        body: { state: "Fix the typo in the README" },
      },
    ]);
    expect(answered).toMatchObject([{ model: "claude-haiku-4-5", effort: "low" }]);
  }, 60_000);

  test("2. an invalid Classifier answer falls back to the Backing model", async () => {
    const opencode = await start();
    await opencode.models();
    opencode.classifier.respond = send(reply({ choice: "o9" }));
    const answered = await opencode.prompt(await opencode.session(alias), "Fix the typo");
    expect(answered).toMatchObject([{ model: "claude-sonnet-5", effort: "medium" }]);
    expect(opencode.log()).toContain("ClassifierInvalidAnswer");
  }, 60_000);

  // With no list in cli.json, the TUI has the plugin only from the server's list.
  test("loads its TUI plugin with the server plugin", async () => {
    const opencode = await start();
    await opencode.models();
    const sessionID = await opencode.session(alias);
    const tui = await startTui(opencode, sessionID, null);
    await opencode.prompt(sessionID, "Fix the typo");
    await tui.shows("claude-agent/claude-haiku-4-5 (low)");
  }, 90_000);

  // What the Home Manager module wires: the server file in the plugins directory, and the package
  // folder in cli.json. A server plugin that was loaded twice would ask the Classifier twice.
  test("loads once as a linked file, with its TUI plugin from the folder", async () => {
    const folder = installed ?? "";
    const opencode = await startOpenCode({ linked: folder });
    await opencode.models();
    const sessionID = await opencode.session(alias);
    const tui = await startTui(opencode, sessionID, folder);
    const answered = await opencode.prompt(sessionID, "Fix the typo");
    if (answered.length === 0)
      console.log(JSON.stringify(await opencode.messages(sessionID)), opencode.log());
    expect(answered).toMatchObject([{ model: "claude-haiku-4-5", effort: "low" }]);
    await tui.shows("claude-agent/claude-haiku-4-5 (low)");
    expect(opencode.classifier.requests).toHaveLength(1);
    const plugins: { id: string }[] = await opencode.api("/api/plugin");
    expect(plugins.filter(({ id }) => id.startsWith("model-match"))).toEqual([
      expect.objectContaining({ id: "model-match" }),
    ]);
  }, 90_000);

  // The server plugin is a single file here, so only cli.json names the package.
  test("loads its TUI plugin from the folder in cli.json", async () => {
    const opencode = await startOpenCode({ config: "{" });
    await opencode.models();
    const tui = await startTui(opencode, undefined, installed ?? "");
    await tui.shows("Model Match is off");
  }, 90_000);
});
