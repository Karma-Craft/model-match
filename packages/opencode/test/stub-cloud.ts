import { onTestFinished } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** One LLM request, as the cloud provider received it. */
export interface CloudRequest {
  readonly model: string;
  readonly effort?: string;
  /** The whole request as JSON, to look for a prompt in. */
  readonly text: string;
}

const event = (type: string, data: object) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

/** OpenCode rejects a compaction summary that does not follow the template it asked for. */
const reply = (request: string) =>
  request.includes("<template>\\n## Objective") ? "## Objective\n- Test" : "OK";

/** The Anthropic Messages stream of a short answer. */
const answer = (model: string, text: string) =>
  [
    event("message_start", {
      message: {
        id: "msg_stub",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 5, output_tokens: 0 },
      },
    }),
    event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
    event("content_block_delta", { index: 0, delta: { type: "text_delta", text } }),
    event("content_block_stop", { index: 0 }),
    event("message_delta", {
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    }),
    event("message_stop", {}),
  ].join("");

const refusal = JSON.stringify({
  type: "error",
  error: { type: "authentication_error", message: "OAuth token has expired" },
});

/** A cloud provider on a free loopback port, stopped when the test that asked for it ends. */
export const startCloud = async () => {
  const requests: CloudRequest[] = [];
  /** The models whose requests are refused, each with the HTTP status to refuse it with. */
  const rejected = new Map<string, number>();
  /** The refused models whose connection drops halfway through the error body. */
  const truncated = new Set<string>();
  const server = createServer((incoming, response) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const text = `${Buffer.concat(chunks)}`;
      const { model, output_config } = JSON.parse(text);
      requests.push({ model, text, ...(output_config && { effort: output_config.effort }) });
      const status = rejected.get(model);
      if (status !== undefined) {
        response.writeHead(status, { "Content-Type": "application/json" });
        if (!truncated.has(model)) response.end(refusal);
        else response.write(refusal.slice(0, 10), () => response.destroy());
        return;
      }
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end(answer(model, reply(text)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/v1`, requests, rejected, truncated };
};
