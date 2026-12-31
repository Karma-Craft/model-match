import { describe, expect, test } from "bun:test";
import { compactionMark, failedRequest } from "../src/report.ts";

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
