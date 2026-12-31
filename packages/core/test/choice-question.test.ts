import { describe, expect, onTestFinished, test } from "bun:test";
import http from "node:http";
import type { NetConnectOpts } from "node:net";
import { Effect } from "effect";
// Not exported by the core: only its two fixed questions are, through the Classifier port.
import { askQuestion } from "../src/services/choice-question.ts";
import { model, reply, send, startClassifier } from "./fake-classifier.ts";

const question = (count: number, text = "An option") => ({
  instructions: "Which one?",
  options: Array.from({ length: count }, (_, choice) => ({ choice, text })),
});

const criteria = (body: unknown) =>
  (body as { questions: { route: { criteria: Record<string, string> } } }).questions.route.criteria;

describe("a question", () => {
  test.each([0, 1, 9])("with %i options is a defect, and is not sent", async (count) => {
    const classifier = await startClassifier();
    const asked = askQuestion({ url: classifier.url, model, key: "k" }, "task", question(count));
    // A defect is thrown even though the typed failures are all handled.
    const handled = asked.pipe(Effect.catch(() => Effect.succeed("a runtime failure")));
    await expect(Effect.runPromise(handled)).rejects.toBeInstanceOf(RangeError);
    expect(classifier.requests).toEqual([]);
  });

  test.each([2, 8])("can have %i options", async (count) => {
    const classifier = await startClassifier(send(reply({ choice: `o${count}` })));
    const answer = await Effect.runPromise(
      askQuestion({ url: classifier.url, model, key: "k" }, "task", question(count)),
    );
    expect(answer.choice).toBe(count - 1);
    expect(Object.keys(criteria(classifier.requests[0]?.body))).toEqual(
      ["o1", "o2", "o3", "o4", "o5", "o6", "o7", "o8"].slice(0, count),
    );
  });

  test.each([
    ["300 characters is sent whole", "a".repeat(300), "a".repeat(300)],
    ["301 characters loses the last", `${"a".repeat(300)}b`, "a".repeat(300)],
    ["an emoji at the cut keeps it whole", `${"a".repeat(299)}🔥b`, `${"a".repeat(299)}🔥`],
  ])("an option text of %s", async (_name, text, sent) => {
    const classifier = await startClassifier();
    await Effect.runPromise(
      askQuestion({ url: classifier.url, model, key: "k" }, "task", question(2, text)),
    );
    expect(criteria(classifier.requests[0]?.body)).toEqual({ o1: sent, o2: sent });
  });
});

// A proxy set up on Node's global agent must not see the prompt or the key.
test("a question is sent past a global agent that proxies", async () => {
  const classifier = await startClassifier();
  const proxy = await startClassifier();
  const proxying = new http.Agent();
  const connect = proxying.createConnection.bind(proxying);
  proxying.createConnection = (options, callback) =>
    connect({ ...options, port: Number(new URL(proxy.url).port) } as NetConnectOpts, callback);
  const previous = http.globalAgent;
  http.globalAgent = proxying;
  onTestFinished(() => {
    http.globalAgent = previous;
    proxying.destroy();
  });

  await Effect.runPromise(
    askQuestion({ url: classifier.url, model, key: "k" }, "task", question(2)),
  );
  expect(proxy.requests).toEqual([]);
  expect(classifier.requests).toHaveLength(1);
});
