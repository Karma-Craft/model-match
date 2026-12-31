import { describe, expect, test } from "bun:test";
import { failedRequest } from "../src/report.ts";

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
