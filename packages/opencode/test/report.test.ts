import { describe, expect, test } from "bun:test";
import { compactionMark, completedRequests, failedRequest } from "../src/report.ts";

const failed = (error: { type: string; message: string; status?: number }) =>
  failedRequest({ sessionID: "ses_1", model: { id: "claude-sonnet-5" }, error }, "claude");

describe("a failed request from OpenCode", () => {
  test("carries its status and message", () => {
    expect(failed({ type: "provider.auth", message: "expired", status: 401 })).toEqual({
      type: "request.failed",
      sessionID: "ses_1",
      backend: "claude",
      model: "claude-sonnet-5",
      status: 401,
      message: "expired",
    });
  });

  test.each([
    "ECONNREFUSED: connect failed",
    "ConnectionRefused: Unable to connect. Is the computer able to access the url?",
  ])("says when the connection was refused: %s", (message) => {
    expect(failed({ type: "provider.transport", message }).connection).toBe("refused");
  });

  test.each([
    { type: "provider.transport", message: "ECONNRESET: socket closed" },
    { type: "provider.internal", message: "upstream said ECONNREFUSED", status: 500 },
    { type: "provider.invalid-request", message: "ECONNREFUSED" },
  ])("is no refused connection otherwise: %j", (error) => {
    expect(failed(error).connection).toBeUndefined();
  });
});

describe("whether a failed request was a compaction", () => {
  const compaction = (
    error: { status?: number; body?: string },
    lastKind?: "primary" | "compaction",
  ) =>
    failedRequest(
      {
        sessionID: "ses_1",
        model: { id: "claude-sonnet-5" },
        error: {
          type: "provider.auth",
          message: "expired",
          ...(error.status === undefined ? {} : { status: error.status }),
          ...(error.body === undefined ? {} : { response: { body: error.body } }),
        },
      },
      "claude",
      lastKind,
    ).compaction;

  test("is told by the mark on the response, whatever was requested since", () => {
    expect(compaction({ status: 401, body: `${compactionMark}{}` }, "primary")).toBe(true);
  });

  test("is no compaction for an HTTP error without the mark", () => {
    expect(compaction({ status: 401, body: "{}" }, "compaction")).toBeUndefined();
  });

  test.each([{}, { status: 200, body: "{}" }])(
    "goes by the last request without a failed response: %j",
    (error) => {
      expect(compaction(error, "compaction")).toBe(true);
      expect(compaction(error, "primary")).toBeUndefined();
    },
  );
});

describe("a successful request from OpenCode", () => {
  const model = { providerID: "mlx", id: "qwen" };
  const served = ({ providerID, id }: { providerID: string; id: string }) =>
    providerID === "mlx" ? { backend: "mlx", model: id } : undefined;
  const started = (assistantMessageID: string, of = model) =>
    ({
      type: "session.step.started",
      data: { sessionID: "ses_1", assistantMessageID, model: of },
    }) as const;
  const ended = (assistantMessageID: string, finish = "stop") =>
    ({ type: "session.step.ended", data: { assistantMessageID, finish } }) as const;

  test("is a step that ended, with the model that it started with", () => {
    const completed = completedRequests(served);
    expect(completed(started("msg_1"))).toBeUndefined();
    expect(completed(ended("msg_1", "tool-calls"))).toEqual({
      type: "request.completed",
      sessionID: "ses_1",
      backend: "mlx",
      model: "qwen",
    });
    expect(completed(ended("msg_1"))).toBeUndefined();
  });

  test("is not a step that failed, or one of no Backend", () => {
    const completed = completedRequests(served);
    completed(started("msg_1"));
    completed({ type: "session.step.failed", data: { assistantMessageID: "msg_1" } });
    completed(started("msg_2"));
    completed(started("msg_3", { providerID: "openai", id: "gpt" }));
    expect(completed(ended("msg_1"))).toBeUndefined();
    expect(completed(ended("msg_2", "error"))).toBeUndefined();
    expect(completed(ended("msg_3"))).toBeUndefined();
  });
});
