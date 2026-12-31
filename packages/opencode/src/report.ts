import type { HostEvent } from "@model-match/core";

/** What this needs of the payload of OpenCode's retry hook. */
interface Retry {
  readonly sessionID: string;
  readonly model: { readonly id: string };
  readonly error: {
    readonly type: string;
    readonly message: string;
    readonly status?: number | undefined;
  };
}

export type FailedRequest = Omit<Extract<HostEvent, { type: "request.failed" }>, "answer">;

/**
 * OpenCode 2.6.7 has no field for a refused connection. It reports a transport failure without a
 * status, and the runtime's error code in the message.
 */
const isRefused = ({ type, status, message }: Retry["error"]) =>
  type === "provider.transport" &&
  status === undefined &&
  /\b(ECONNREFUSED|ConnectionRefused)\b/.test(message);

/** What OpenCode's retry hook says about a failed request of one of the Backends. */
export const failedRequest = (
  { sessionID, model, error }: Retry,
  backend: string,
): FailedRequest => ({
  type: "request.failed",
  sessionID,
  backend,
  model: model.id,
  message: error.message,
  ...(error.status === undefined ? {} : { status: error.status }),
  ...(isRefused(error) ? { connection: "refused" as const } : {}),
});
