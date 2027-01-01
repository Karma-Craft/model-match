import {
  Admission,
  classifierClient,
  Health,
  type HostEvent,
  liveResources,
  type LoadedConfig,
  loadConfig,
  type ModelRef,
  type Notice,
  Resources,
  Router,
  RouterAlias,
  Selection,
  type Snapshot,
} from "@model-match/core";
import type { Plugin } from "@opencode/plugin";
import {
  Cause,
  Deferred,
  Effect,
  Layer,
  Logger,
  ManagedRuntime,
  Option,
  Queue,
  Stream,
} from "effect";
import { Alias } from "./alias.ts";
import { agentNames, aliasHostOrder, OpenCodeConfig } from "./config.ts";
import { decisionLog } from "./decision-log.ts";
import { hostLayer } from "./host.ts";
import {
  compactionMark,
  completedRequests,
  type FailedRequest,
  failedRequest,
  type RequestKind,
} from "./report.ts";
import { pluginID, pluginRpc } from "./rpc.ts";

const adapters = { opencode: OpenCodeConfig };

// `opencode run --format json` and `opencode serve --stdio` write JSON to stdout.
const logger = Logger.layer([Logger.withConsoleError(Logger.formatLogFmt)]);

/** What goes wrong here is logged, and never reaches OpenCode. */
const contain = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.asVoid,
    Effect.catchCause((cause) => Effect.logWarning(Cause.pretty(cause))),
    Effect.annotateLogs("plugin", pluginID),
  );

/**
 * Opens the way to the TUI plugin and OpenCode's other clients. Each Notice is logged too. What
 * still holds is kept, for a client that starts listening later.
 */
export const openChannel = async (ctx: Plugin.Context) => {
  // The least recently switched or asked about is dropped first, at the Router's limit of sessions.
  const routes = new Map<string, ModelRef>();
  const keep = (sessionID: string, route: ModelRef) => {
    routes.delete(sessionID);
    routes.set(sessionID, route);
    const [oldest] = routes.keys();
    if (routes.size > 256 && oldest !== undefined) routes.delete(oldest);
  };
  const standing: (() => Notice | undefined)[] = [];
  const { events } = await ctx.rpc.register(pluginRpc, {
    state: async (input) => {
      const { sessionID } = input as { sessionID?: string };
      const route = sessionID === undefined ? undefined : routes.get(sessionID);
      if (sessionID !== undefined && route) keep(sessionID, route);
      const notices = standing.flatMap((read) => {
        const notice = read();
        return notice ? [{ ...notice }] : [];
      });
      return { notices, ...(route && { route: { ...route } }) };
    },
  });
  const emit = (send: () => Promise<void>) => contain(Effect.tryPromise(send));
  return {
    standing: (read: () => Notice | undefined) => {
      standing.push(read);
    },
    notify: (notice: Notice) =>
      contain(
        Effect.logWarning(`${notice.title}: ${notice.message}`).pipe(
          Effect.andThen(emit(() => events.emit("notice", { ...notice }))),
        ),
      ),
    routed: (sessionID: string, route: ModelRef) =>
      Effect.suspend(() => {
        keep(sessionID, route);
        return emit(() => events.emit("route", { sessionID, route: { ...route } }));
      }),
  };
};

const routerLayer = (
  ctx: Plugin.Context,
  { routing, reserve, backends, classifier }: LoadedConfig<typeof adapters>["config"],
  opencode: OpenCodeConfig,
  alias: Alias,
  { notify, routed }: Awaited<ReturnType<typeof openChannel>>,
  events: Queue.Queue<HostEvent>,
  resources: Layer.Layer<Resources>,
) => {
  const names = agentNames(opencode);
  const routerAlias = Layer.succeed(RouterAlias, {
    read: alias.read,
    backingModel: (choice) => Effect.sync(() => alias.backingModel(choice)),
  });
  return Router.layer.pipe(
    Layer.provide([
      classifierClient(classifier),
      Selection.layer({ routing, backends }, names),
      routerAlias,
      Health.layer(backends),
    ]),
    // After the services that use it, so that the Router and Selection share what is resident.
    Layer.provide(Admission.layer(reserve)),
    Layer.provide(resources),
    Layer.provide(hostLayer(ctx, alias, names, notify, routed, Stream.fromQueue(events))),
    Layer.merge(logger),
  );
};

const noAliasHost: Notice = {
  level: "warning",
  title: "Model Match has no Alias host",
  message: "No Backend is connected with a Backing model, so there is no Model Match to pick.",
};

/**
 * Adds the alias now, and again each time OpenCode has loaded its plugins. Model transforms run in
 * the order they were added, and OpenCode adds the one with the models of opencode.json last. An
 * alias from before it would copy a model without its variants, or one that the user disabled.
 *
 * OpenCode builds its models again when a provider connects or disconnects, which chooses the Alias
 * host again. `gone` is called when that leaves no alias, once until it is back. Before the plugins
 * have loaded, a Backend's provider may just not be there yet. The events of other directories
 * arrive too, and say nothing about this one.
 *
 * `addedAgain` is called each time the alias has been added after OpenCode loaded its plugins.
 */
export const keepAlias = async (
  ctx: Plugin.Context,
  alias: Alias,
  gone: () => Promise<void>,
  addedAgain: () => void = () => {},
) => {
  let added = await ctx.model.transform(alias.add);
  return Effect.tryPromise(async (signal) => {
    let loaded = false;
    let told = false;
    const types = ["plugin.updated", "model.updated"] as const;
    for await (const event of ctx.event.subscribe({ types: [...types], signal })) {
      const { type, location } = event;
      if (location && location.directory !== ctx.location.directory) continue;
      if (type === "plugin.updated") {
        const before = added;
        added = await ctx.model.transform(alias.add);
        await before.dispose();
        loaded = true;
        addedAgain();
      }
      if (!loaded) continue;
      if (!alias.hosted && !told) await gone();
      told = !alias.hosted;
    }
  });
};

/** Reports a failed request, and waits to hear whether it is to be sent again. */
const reportFailure = (events: Queue.Queue<HostEvent>, failed: FailedRequest) =>
  Effect.gen(function* () {
    const answer = yield* Deferred.make<boolean>();
    yield* Queue.offer(events, {
      ...failed,
      answer: (retry) => Effect.asVoid(Deferred.succeed(answer, retry)),
    });
    // OpenCode waits for the hook, so a core that never answers must not stall the session.
    return yield* Deferred.await(answer).pipe(
      Effect.timeoutOption("10 seconds"),
      Effect.map(Option.getOrElse(() => false)),
    );
  });

/**
 * Keeps what tells a failed compaction from a failed request of the agent loop. Answers with what
 * was last requested of a model for a session.
 */
const watchRequests = async (ctx: Plugin.Context, providerIDs: readonly string[]) => {
  const last = new Map<string, RequestKind>();
  const key = (sessionID: string, { providerID, id }: { providerID: string; id: string }) =>
    JSON.stringify([sessionID, providerID, id]);
  await ctx.session.hook("model.request", ({ sessionID, model, kind }) => {
    // The others never reach the retry hook.
    if (kind !== "primary" && kind !== "compaction") return;
    const request = key(sessionID, model);
    last.delete(request);
    last.set(request, kind);
    const [oldest] = last.keys();
    if (last.size > 256 && oldest !== undefined) last.delete(oldest);
  });
  for (const providerID of providerIDs) {
    await ctx.session.hook(
      "http.response",
      async (event) => {
        const { kind, response } = event;
        if (kind !== "compaction" || response.ok) return;
        const headers = new Headers(response.headers);
        headers.delete("content-length");
        const body = compactionMark + (await response.text().catch(() => ""));
        event.response = new Response(body, { status: response.status, headers });
      },
      { providerID },
    );
  }
  return (sessionID: string, model: { providerID: string; id: string }) =>
    last.get(key(sessionID, model));
};

/** Reports each change of a login that OpenCode announces. */
const reportLogins = (
  ctx: Plugin.Context,
  backends: readonly string[],
  providerFor: (backend: string) => string,
  events: Queue.Queue<HostEvent>,
) =>
  Effect.tryPromise(async (signal) => {
    const types = ["credential.switched", "integration.updated"] as const;
    for await (const event of ctx.event.subscribe({ types: [...types], signal })) {
      // An updated integration is not named, so every Backend may be the one.
      const changed =
        event.type === "credential.switched"
          ? backends.filter((backend) => providerFor(backend) === event.data.integrationID)
          : backends;
      for (const backend of changed) {
        Queue.offerUnsafe(events, { type: "connection.changed", backend });
      }
    }
  });

/** Reports each request of the agent loop that succeeded, which shows that its model is loaded. */
const reportCompletions = (
  ctx: Plugin.Context,
  backends: readonly string[],
  providerFor: (backend: string) => string,
  alias: Alias,
  events: Queue.Queue<HostEvent>,
) => {
  const completed = completedRequests((model) => {
    const backend = backends.find((name) => providerFor(name) === model.providerID);
    if (backend === undefined) return;
    // A request on the alias is answered by the model that the alias copies.
    const behind = Option.flatMap(alias.read(model), alias.backingModel);
    return {
      backend,
      model: Option.match(behind, { onNone: () => model.id, onSome: (b) => b.id }),
    };
  });
  return Effect.tryPromise(async (signal) => {
    const types = ["session.step.started", "session.step.ended", "session.step.failed"] as const;
    for await (const event of ctx.event.subscribe({ types: [...types], signal })) {
      const request = completed(event);
      if (request) Queue.offerUnsafe(events, request);
    }
  });
};

const setup = async (ctx: Plugin.Context, resources: Layer.Layer<Resources>) => {
  const channel = await openChannel(ctx);
  const { notify } = channel;
  const loaded = await loadConfig({ adapters }).pipe(
    Effect.tapError(({ message }) => {
      const off: Notice = { level: "warning", title: "Model Match is off", message };
      channel.standing(() => off);
      return notify(off);
    }),
    Effect.tap(({ warnings }) =>
      Effect.forEach(warnings, ({ field, message }) => Effect.logWarning(`${field}: ${message}`)),
    ),
    Effect.option,
    Effect.provide(logger),
    Effect.runPromise,
  );
  if (Option.isNone(loaded)) return;
  const { config } = loaded.value;
  const {
    classifier,
    adapters: { opencode },
  } = config;
  if (!opencode?.enable) return;

  const names = agentNames(opencode);
  const alias = new Alias(aliasHostOrder(opencode, config.backends), config.routing, names);
  const events = Effect.runSync(Queue.unbounded<HostEvent>());
  const runtime = ManagedRuntime.make(
    routerLayer(ctx, config, opencode, alias, channel, events, resources),
  );
  let wasGone = false;
  channel.standing(() => (wasGone && !alias.hosted ? noAliasHost : undefined));
  const gone = () => {
    wasGone = true;
    return runtime.runPromise(notify(noAliasHost));
  };
  // OpenCode runs a request without waiting for the alias to be added again, so the first ones of a
  // project wait here. The limit, counted from now, is for an event that never comes.
  const added = Promise.withResolvers<void>();
  const upToDate = Effect.runPromise(
    Effect.promise(() => added.promise).pipe(Effect.timeoutOption("10 seconds"), Effect.asVoid),
  );
  runtime.runFork(contain(await keepAlias(ctx, alias, gone, added.resolve)));
  const backends = config.backends.map(({ name }) => name);
  runtime.runFork(contain(reportLogins(ctx, backends, names.providerFor, events)));
  runtime.runFork(contain(reportCompletions(ctx, backends, names.providerFor, alias, events)));
  const record = opencode.decisionLog.enable
    ? decisionLog({ classifier: classifier.model, promptText: opencode.decisionLog.promptText })
    : undefined;
  // Only a real user prompt runs this hook, and the prompt waits for it.
  await ctx.session.hook("prompt", async ({ sessionID, prompt }) => {
    await upToDate;
    await runtime.runPromise(
      contain(
        Router.use((router) =>
          router.route(sessionID, prompt.text, record?.(sessionID, prompt.text)),
        ),
      ),
    );
  });
  // Runs before each step of every turn, synthetic ones too, and before its model is resolved.
  await ctx.session.hook("experimental.step", () => upToDate);
  const lastKind = await watchRequests(ctx, backends.map(names.providerFor));
  // Runs for a failed LLM request, before OpenCode decides whether to send it again.
  await ctx.session.hook("retry", async (event) => {
    const backend = backends.find((name) => names.providerFor(name) === event.model.providerID);
    if (backend === undefined) return;
    const failed = failedRequest(event, backend, lastKind(event.sessionID, event.model));
    const retry = await runtime
      .runPromise(Router.use(() => reportFailure(events, failed)))
      .catch(() => false);
    if (retry) event.decision = { retry: true, delay: 0 };
  });
  return () => runtime.dispose();
};

/** Builds an adapter with a caller-supplied Resources reader, or the live machine by default. */
export const createPlugin = (readResources?: () => Promise<Snapshot>) => {
  const resources = readResources
    ? Layer.succeed(Resources, { read: Effect.promise(readResources) })
    : liveResources;
  return { id: pluginID, setup: (ctx) => setup(ctx, resources) } satisfies Plugin.Plugin;
};

export default createPlugin();
