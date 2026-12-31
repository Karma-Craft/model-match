import type { HostEvent } from "@model-match/core";

/** What this needs of the payload of OpenCode's retry hook. */
interface Retry {
  readonly sessionID: string;
  readonly model: { readonly id: string };
  readonly error: {
    readonly type: string;
    readonly message: string;
    readonly status?: number | undefined;
    readonly response?: { readonly body: string } | undefined;
  };
}

export type FailedRequest = Omit<Extract<HostEvent, { type: "request.failed" }>, "answer">;

/** The kinds of request whose failure OpenCode 2.6.7 asks the retry hook about. */
export type RequestKind = "primary" | "compaction";

/**
 * Put in front of the body of a failed compaction's response, which is all that says so in the
 * retry hook. It is whitespace, so that neither a JSON parser nor OpenCode's error message sees it.
 */
export const compactionMark = "\t\r \t\r\r\t \n";

/**
 * A failed response carries the mark, or is no compaction's. A failure without one, such as a
 * refused connection, is told only by what was last requested, which may be wrong while a
 * background compaction overlaps a turn.
 */
const isCompaction = ({ status, response }: Retry["error"], lastKind?: RequestKind) => {
  if (response?.body.startsWith(compactionMark)) return true;
  return (status === undefined || status < 400) && lastKind === "compaction";
};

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
  lastKind?: RequestKind,
): FailedRequest => ({
  type: "request.failed",
  sessionID,
  backend,
  model: model.id,
  message: error.message,
  ...(isCompaction(error, lastKind) ? { compaction: true as const } : {}),
  ...(error.status === undefined ? {} : { status: error.status }),
  ...(isRefused(error) ? { connection: "refused" as const } : {}),
});
