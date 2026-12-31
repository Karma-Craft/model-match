import {
  type AgentNames,
  Host,
  HostError,
  type HostEvent,
  type ModelRef,
  modelRef,
  type Notice,
  type ProbeRequest,
} from "@model-match/core";
import type { Plugin } from "@opencode/plugin";
import { Effect, Layer, Option, type Stream } from "effect";
import { type Alias, listedModel } from "./alias.ts";

type Context = Plugin.Context;
type SwitchModel = Parameters<Context["session"]["switchModel"]>[0];
type SessionID = SwitchModel["sessionID"];
type IntegrationID = Parameters<Context["integration"]["get"]>[0]["integrationID"];

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const ask = <A>(operation: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) => new HostError({ operation, message: messageOf(error) }),
  });

const probe = ({ url, timeoutMs, bearer }: ProbeRequest) =>
  Effect.tryPromise({
    try: async (signal) => {
      const headers = bearer === undefined ? {} : { Authorization: `Bearer ${bearer}` };
      const { ok, status, body } = await fetch(url, {
        headers,
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      });
      await body?.cancel();
      return { ok, status };
    },
    catch: messageOf,
  }).pipe(Effect.catch((error) => Effect.succeed({ ok: false, error })));

/** The Host port, on OpenCode's plugin API. */
export const hostLayer = (
  ctx: Context,
  alias: Alias,
  { providerFor }: AgentNames,
  notify: (notice: Notice) => Effect.Effect<void>,
  report: Stream.Stream<HostEvent>,
) => {
  const agentModel = (agentID: string) =>
    ask("agent.get", () => ctx.agent.get({ agentID })).pipe(Effect.map(({ data }) => data.model));

  const effectiveModel = Effect.fnUntraced(function* (sessionID: string) {
    const { model, agent } = yield* ask("session.get", () =>
      ctx.session.get({ sessionID: sessionID as SessionID }),
    );
    // A session that was given no variant says `default`.
    if (model) {
      const { variant, ...named } = modelRef(model);
      return Option.some<ModelRef>(variant === "default" ? named : modelRef(model));
    }
    const ofAgent = agent && (yield* agentModel(agent));
    if (ofAgent) return Option.some(modelRef(ofAgent));
    const { data } = yield* ask("model.default", () => ctx.model.default());
    return data
      ? Option.some<ModelRef>({ providerID: data.providerID, id: data.id })
      : Option.none();
  });

  return Layer.succeed(Host, {
    // The alias is not a model to route to, and a broad `match` would pick it.
    listModels: ask("model.list", () => ctx.model.list()).pipe(
      Effect.map(({ data }) =>
        data.map(listedModel).filter((model) => Option.isNone(alias.read(modelRef(model)))),
      ),
    ),
    effectiveModel,
    // OpenCode runs the prompt hook before it adds the prompt to the session. The context starts at
    // the last completed compaction, so that one stands for the prompts it summarized.
    hasUserHistory: (sessionID) =>
      ask("session.context", () => ctx.session.context({ sessionID: sessionID as SessionID })).pipe(
        Effect.map((messages) =>
          messages.some(
            (message) =>
              message.type === "user" ||
              (message.type === "compaction" && message.status === "completed"),
          ),
        ),
      ),
    switchModel: (sessionID, ref) =>
      ask("session.switchModel", () =>
        ctx.session.switchModel({ sessionID, model: ref } as SwitchModel),
      ).pipe(Effect.asVoid),
    notify,
    // An integration has the ID of its provider. OpenCode 2.6.7 lists the active connection first.
    activeConnection: (backend) =>
      ask("integration.get", () =>
        ctx.integration.get({ integrationID: providerFor(backend) as IntegrationID }),
      ).pipe(
        Effect.map(({ data }) =>
          Option.map(Option.fromUndefinedOr(data?.connections[0]), (connection) => ({
            id: connection.type === "credential" ? connection.id : connection.name,
            needsAuth: connection.status?.status === "needs_auth",
          })),
        ),
      ),
    probe,
    report,
  });
};
