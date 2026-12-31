import {
  classifierClient,
  type LoadedConfig,
  loadConfig,
  type Notice,
  Router,
  RouterAlias,
  Selection,
} from "@model-match/core";
import type { Plugin } from "@opencode/plugin";
import { Cause, Effect, Layer, Logger, ManagedRuntime, Option } from "effect";
import { Alias } from "./alias.ts";
import { agentNames, aliasHostOrder, OpenCodeConfig } from "./config.ts";
import { hostLayer } from "./host.ts";
import { pluginID } from "./index.ts";
import { noticeRpc } from "./notice.ts";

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

/** Opens the way for Notices to OpenCode's clients. Each one is logged too. */
const openNotices = async (ctx: Plugin.Context) => {
  const { events } = await ctx.rpc.register(noticeRpc, {});
  return (notice: Notice) =>
    contain(
      Effect.logWarning(`${notice.title}: ${notice.message}`).pipe(
        Effect.andThen(Effect.tryPromise(() => events.emit("notice", { ...notice }))),
      ),
    );
};

const routerLayer = (
  ctx: Plugin.Context,
  { routing, backends, classifier }: LoadedConfig<typeof adapters>["config"],
  opencode: OpenCodeConfig,
  alias: Alias,
  notify: (notice: Notice) => Effect.Effect<void>,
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
    ]),
    Layer.provide(hostLayer(ctx, alias, names, notify)),
    Layer.merge(logger),
  );
};

/**
 * Adds the alias now, and again each time OpenCode has loaded its plugins. Model transforms run in
 * the order they were added, and OpenCode adds the one with the models of opencode.json last. An
 * alias from before it would copy a model without its variants, or one that the user disabled.
 */
const keepAlias = async (ctx: Plugin.Context, alias: Alias) => {
  let added = await ctx.model.transform(alias.add);
  return Effect.tryPromise(async (signal) => {
    for await (const _loaded of ctx.event.subscribe({ types: ["plugin.updated"], signal })) {
      const before = added;
      added = await ctx.model.transform(alias.add);
      await before.dispose();
    }
  });
};

const setup = async (ctx: Plugin.Context) => {
  const notify = await openNotices(ctx);
  const loaded = await loadConfig({ adapters }).pipe(
    Effect.tapError(({ message }) =>
      notify({ level: "warning", title: "Model Router is off", message }),
    ),
    Effect.tap(({ warnings }) =>
      Effect.forEach(warnings, ({ field, message }) => Effect.logWarning(`${field}: ${message}`)),
    ),
    Effect.option,
    Effect.provide(logger),
    Effect.runPromise,
  );
  if (Option.isNone(loaded)) return;
  const { config } = loaded.value;
  const { opencode } = config.adapters;
  if (!opencode?.enable) return;

  const alias = new Alias(
    aliasHostOrder(opencode, config.backends),
    config.routing,
    agentNames(opencode),
  );
  const runtime = ManagedRuntime.make(routerLayer(ctx, config, opencode, alias, notify));
  runtime.runFork(contain(await keepAlias(ctx, alias)));
  // Only a real user prompt runs this hook, and the prompt waits for it.
  await ctx.session.hook("prompt", ({ sessionID, prompt }) => {
    // A prompt of only images has no text to classify.
    if (prompt.text.trim() === "") return;
    return runtime.runPromise(
      contain(Router.use((router) => router.route(sessionID, prompt.text))),
    );
  });
  return () => runtime.dispose();
};

export default { id: pluginID, setup } satisfies Plugin.Plugin;
