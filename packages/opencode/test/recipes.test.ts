import { describe, expect, onTestFinished, test } from "bun:test";
import { join } from "node:path";
import { binary, startOpenCode } from "./opencode.ts";

/** The `providers` that a recipe in docs/ tells the reader to add to opencode.json. */
const providersOf = async (recipe: string) => {
  const text = await Bun.file(
    join(import.meta.dir, "../../../docs/recipes", `${recipe}.md`),
  ).text();
  for (const [, block = ""] of text.matchAll(/^```json\n(.*?)^```$/gms)) {
    const { providers } = JSON.parse(block);
    if (providers) return providers;
  }
  throw new Error(`the ${recipe} recipe declares no provider`);
};

/** An OpenAI-compatible server that records each request and gives a short answer. */
const startStub = () => {
  const requests: { path: string; model: string; authorization: string | null }[] = [];
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({
      id: "stub",
      object: "chat.completion.chunk",
      created: 0,
      model: "stub",
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const { model } = (await request.json()) as { model: string };
      requests.push({
        path: new URL(request.url).pathname,
        model,
        authorization: request.headers.get("authorization"),
      });
      return new Response(
        `${chunk({ role: "assistant", content: "OK" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
        { headers: { "Content-Type": "text/event-stream" } },
      );
    },
  });
  onTestFinished(() => server.stop(true));
  return { url: `http://127.0.0.1:${server.port}/v1`, requests };
};

describe.skipIf(!binary)("a local server recipe in the real OpenCode", () => {
  test.each([
    ["mlx-lm", "mlx", {}, null],
    ["unsloth-studio", "unsloth", { UNSLOTH_API_KEY: "test-key" }, "Bearer test-key"],
  ] as const)(
    "%s lists its model and sends requests to the server",
    async (recipe, providerID, env, authorization) => {
      const stub = startStub();
      const providers = await providersOf(recipe);
      const provider = providers[providerID];
      provider.settings.baseURL = stub.url;
      const opencode = await startOpenCode({ config: null, settings: { providers }, env });
      const id = Object.keys(provider.models)[0] ?? "";
      expect(await opencode.models()).toContainEqual(expect.objectContaining({ providerID, id }));

      await opencode.prompt(await opencode.session({ providerID, id }), "Say OK");
      expect(stub.requests[0]).toEqual({
        path: "/v1/chat/completions",
        model: id,
        authorization,
      });
    },
    60_000,
  );
});
