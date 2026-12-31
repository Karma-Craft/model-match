import { Context, Data, type Effect, type Option, type Stream } from "effect";
import type { ListedModel, ModelRef } from "../domain/model.ts";

/** The agent could not answer or carry out a request. */
export class HostError extends Data.TaggedError("HostError")<{
  readonly operation: string;
  readonly message: string;
}> {}

/** A warning shown to the user. */
export interface Notice {
  readonly level: "info" | "warning";
  readonly title: string;
  readonly message: string;
}

/** A Backend's active login. */
export interface Connection {
  /** Names the active credential or environment variable, never its value. */
  readonly id: string;
  /** The agent wants a new sign-in. */
  readonly needsAuth: boolean;
}

export interface ProbeRequest {
  readonly url: string;
  readonly timeoutMs: number;
  readonly bearer?: string;
}

export interface ProbeResult {
  readonly ok: boolean;
  readonly status?: number;
  readonly error?: string;
}

/** What the agent reports about its requests and logins. */
export type HostEvent =
  | {
      readonly type: "request.failed";
      readonly sessionID: string;
      readonly backend: string;
      readonly model: string;
      /** The HTTP status, if there was a response. */
      readonly status?: number;
      readonly message?: string;
      /** Set when the TCP connection was refused, so there is no status. */
      readonly connection?: "refused";
      /** Set for a request that summarizes the history, which never moves a session. */
      readonly compaction?: true;
      /**
       * Set by an agent that holds the failed request: the core calls it once, with whether to send
       * the request again now, on the model the session was just switched to.
       */
      readonly answer?: (retry: boolean) => Effect.Effect<void>;
    }
  | {
      readonly type: "request.completed";
      readonly sessionID: string;
      readonly backend: string;
      readonly model: string;
    }
  /** The agent's login for a Backend may have changed. */
  | { readonly type: "connection.changed"; readonly backend: string };

/** The Host port: the agent capabilities the core needs. Each Agent adapter implements it. */
export class Host extends Context.Service<
  Host,
  {
    readonly listModels: Effect.Effect<readonly ListedModel[], HostError>;
    /** The model the session would run on now: its stored model, its agent's, or the default. */
    readonly effectiveModel: (
      sessionID: string,
    ) => Effect.Effect<Option.Option<ModelRef>, HostError>;
    /** Whether the session had a real user prompt before the current one. */
    readonly hasUserHistory: (sessionID: string) => Effect.Effect<boolean, HostError>;
    /** Pins the session to a model, across the agent's providers if needed. */
    readonly switchModel: (sessionID: string, ref: ModelRef) => Effect.Effect<void, HostError>;
    readonly notify: (notice: Notice) => Effect.Effect<void>;
    readonly activeConnection: (
      backend: string,
    ) => Effect.Effect<Option.Option<Connection>, HostError>;
    /** Runs one Probe. A failed Probe is a result, not an error. */
    readonly probe: (request: ProbeRequest) => Effect.Effect<ProbeResult>;
    readonly report: Stream.Stream<HostEvent>;
  }
>()("@model-match/core/Host") {}
