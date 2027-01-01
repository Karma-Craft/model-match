import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { reply, send } from "../../core/test/fake-classifier.ts";
import { binary, startOpenCode } from "./opencode.ts";

const alias = { providerID: "claude-agent", id: "auto" };
const opus = { providerID: "claude-agent", id: "claude-opus-5" };

// Test titles with an Acceptance case ID also run against the installed flake package.
describe.skipIf(!binary)("the plugin in the real OpenCode", () => {
  test("a prompt on the Router alias is answered by the Band's Candidate", async () => {
    const opencode = await startOpenCode();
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
    expect(answered[0]?.text).toContain("Fix the typo in the README");
  }, 60_000);

  test("an invalid Classifier answer falls back to the Backing model", async () => {
    const opencode = await startOpenCode();
    opencode.classifier.respond = send(reply({ choice: "o9" }));
    const answered = await opencode.prompt(await opencode.session(alias), "Fix the typo");
    expect(opencode.classifier.requests).toHaveLength(1);
    expect(answered).toMatchObject([{ model: "claude-sonnet-5", effort: "medium" }]);
    expect(opencode.log()).toContain("ClassifierInvalidAnswer");
  }, 60_000);

  test("3.bypass: a session on another model is not routed", async () => {
    const opencode = await startOpenCode();
    const answered = await opencode.prompt(await opencode.session(opus), "Fix the typo");
    expect(opencode.classifier.requests).toEqual([]);
    expect(answered).toMatchObject([{ model: "claude-opus-5" }]);
  }, 60_000);

  test("4.user-history: a session with user history is not classified on the alias", async () => {
    const opencode = await startOpenCode();
    const session = await opencode.session(opus);
    await opencode.prompt(session, "An earlier prompt");
    await opencode.pick(session, alias);
    // The alias is a copy of the Backing model, so that is what answers.
    const backing = [{ model: "claude-sonnet-5" }];
    expect(await opencode.synthetic(session, "A background task ended")).toMatchObject(backing);
    expect(await opencode.prompt(session, "A later prompt")).toMatchObject(backing);
    expect(opencode.classifier.requests).toEqual([]);
    const switches = (await opencode.messages(session)).filter((m) => m.type === "model-switched");
    expect(switches).toMatchObject([{ model: alias }]);
  }, 60_000);

  // OpenCode's context for a compacted session no longer holds the earlier prompts.
  test("4.compacted-history: a compacted session still has user history", async () => {
    const opencode = await startOpenCode();
    const session = await opencode.session(opus);
    await opencode.prompt(session, "An earlier prompt");
    await opencode.compact(session);
    expect((await opencode.messages(session)).map(({ type }) => type)).not.toContain("user");
    await opencode.pick(session, alias);
    expect(await opencode.prompt(session, "A later prompt")).toMatchObject([
      { model: "claude-sonnet-5" },
    ]);
    expect(opencode.classifier.requests).toEqual([]);
    const switches = (await opencode.messages(session)).filter((m) => m.type === "model-switched");
    expect(switches.at(-1)?.model).toMatchObject(alias);
  }, 60_000);

  test("5.first-route: the first prompt pins the session to its Route before it is answered", async () => {
    const opencode = await startOpenCode();
    const session = await opencode.session(alias);
    await opencode.prompt(session, "The first prompt");
    const route = { providerID: "claude-agent", id: "claude-haiku-4-5", variant: "low" };
    const messages = await opencode.messages(session);
    expect(messages.map(({ type }) => type)).toEqual([
      "model-switched",
      "user",
      "assistant",
      "idle",
    ]);
    expect(messages[0]?.model).toEqual(route);
    expect(messages[2]?.model).toEqual(route);
    const second = await opencode.prompt(session, "The second prompt");
    expect(second).toMatchObject([{ model: "claude-haiku-4-5", effort: "low" }]);
    expect(opencode.classifier.requests).toHaveLength(1);
  }, 60_000);

  test("7.decision-log: the decision log is written", async () => {
    const opencode = await startOpenCode();
    await opencode.prompt(await opencode.session(alias), "Fix the typo in the README");
    opencode.classifier.respond = send(reply({ choice: "o9" }));
    await opencode.prompt(await opencode.session(alias), "Fix another typo");
    // Its state directory is the test's own.
    const log = await readFile(join(opencode.root, "state/model-match/decisions.jsonl"), "utf8");
    expect(log).not.toContain("typo");
    const [first, second, ...rest] = log
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(rest).toEqual([]);
    expect(first).toMatchObject({
      schema: 2,
      classifier: { name: "vllm-sr/d3.1-nano" },
      prompt: { fingerprint: expect.stringMatching(/^sha256:[0-9a-f]{32}$/) },
      questions: [
        {
          question: "difficulty",
          index: 0,
          percentages: [0.8, 0.1, 0.1],
          confidence: 0.8,
          ms: expect.any(Number),
        },
      ],
      why: "Routed",
      chosen: { providerID: "claude-agent", id: "claude-haiku-4-5", variant: "low" },
    });
    expect(second).toMatchObject({ why: "Fallback", cause: "ClassifierInvalidAnswer" });
  }, 60_000);
});
