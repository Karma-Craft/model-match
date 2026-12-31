import { describe, expect, test } from "bun:test";
import { binary, type ModelRef, startOpenCode } from "./opencode.ts";

type OpenCode = Awaited<ReturnType<typeof startOpenCode>>;

const alias = { providerID: "claude-agent", id: "auto" };
const off = { level: "warning", title: "Model Match is off" };

/** What the TUI plugin asks of the server plugin. */
const state = async (opencode: OpenCode, sessionID?: string) => {
  const answer = await opencode.api("/api/rpc/model-match/state", {
    input: sessionID === undefined ? {} : { sessionID },
  });
  return answer as { notices: object[]; route?: ModelRef };
};

const routes = ({ events }: OpenCode) =>
  events.filter(({ type }) => type === "rpc.model-match.route").map(({ data }) => data);

describe.skipIf(!binary)("the channel to the TUI plugin", () => {
  test("says the Route that a first prompt pins, and keeps it", async () => {
    const opencode = await startOpenCode();
    await opencode.models();
    const sessionID = await opencode.session(alias);
    expect(await state(opencode, sessionID)).toEqual({ notices: [] });
    await opencode.prompt(sessionID, "Fix the typo");
    const route = { providerID: "claude-agent", id: "claude-haiku-4-5", variant: "low" };
    expect(routes(opencode)).toEqual([{ sessionID, route }]);
    expect(await state(opencode, sessionID)).toEqual({ notices: [], route });
  }, 60_000);

  test("keeps the Notice of an invalid config", async () => {
    const opencode = await startOpenCode({ config: "{" });
    await opencode.models();
    expect(await state(opencode)).toMatchObject({ notices: [off] });
  }, 60_000);
});
