import type { ModelRef, Notice } from "@model-match/core";
import type { Plugin } from "@opencode/plugin/tui";
import { createElement, insert, insertNode, setProp } from "@opentui/solid";
import { createEffect, createMemo } from "solid-js";
import { type PluginState, pluginID, pluginRpc } from "./rpc.ts";

type LocationRef = Parameters<Plugin.Context["data"]["location"]["sync"]>[0];

/** A warning stays long enough to be read: it says what was moved, and why. */
const duration = { info: 5000, warning: 10_000 };

// A session that was given no variant may say `default`.
const variantOf = ({ variant }: ModelRef) => (variant === "default" ? undefined : variant);

/**
 * The Route as the sidebar shows it, or none. A session that now runs on another model has one the
 * user picked, which is no Route.
 */
export const routeText = (route: ModelRef | undefined, model: ModelRef | undefined) => {
  if (!route || !model) return;
  if (route.providerID !== model.providerID || route.id !== model.id) return;
  if (variantOf(route) !== variantOf(model)) return;
  const variant = variantOf(route);
  return `${route.providerID}/${route.id}${variant === undefined ? "" : ` (${variant})`}`;
};

/** Shows each Notice of the server plugin, and keeps the Route of each session. */
export const followServer = (context: Plugin.Context) => {
  // In memory, so that a reload of the plugin keeps what it has heard.
  const [store, update] = context.storage.memory("state", {
    initial: {
      routes: {} as Record<string, ModelRef | undefined>,
      shown: {} as Record<string, boolean | undefined>,
    },
  });
  const rpc = context.client.rpc(pluginRpc);

  const keyOf = (location: LocationRef, { title, message }: Notice) =>
    JSON.stringify([location?.directory, title, message]);
  const show = (location: LocationRef, notice: Notice) => {
    const { level, title, message } = notice;
    update((draft) => {
      draft.shown[keyOf(location, notice)] = true;
    });
    context.ui.toast.show({ variant: level, title, message, duration: duration[level] });
  };

  /**
   * Asks for what was said while this wasn't listening. Each Notice that still holds is shown once.
   * The server plugin may not be there, or not be loaded yet, so a failure is left alone.
   */
  const sync = async (location: LocationRef, sessionID?: string) => {
    const before = sessionID === undefined ? undefined : store.routes[sessionID];
    const state = (await rpc
      .state(sessionID === undefined ? {} : { sessionID }, location && { location })
      .catch(() => undefined)) as PluginState | undefined;
    if (!state) return;
    for (const notice of state.notices) {
      if (!store.shown[keyOf(location, notice)]) show(location, notice);
    }
    // A Route that arrived meanwhile is newer than the answer.
    if (sessionID !== undefined && store.routes[sessionID] === before) {
      update((draft) => {
        draft.routes[sessionID] = state.route;
      });
    }
  };

  const again = () => void sync(context.data.location.default());
  const stop = [
    context.data.on(`rpc.${pluginID}.notice`, ({ location, data }) =>
      show(location, data as unknown as Notice),
    ),
    context.data.on(`rpc.${pluginID}.route`, ({ data }) => {
      const { sessionID, route } = data as { sessionID: string; route: ModelRef };
      update((draft) => {
        draft.routes[sessionID] = route;
      });
    }),
    context.data.on("plugin.updated", again),
    context.data.on("server.connected", again),
  ];
  again();

  return {
    sync,
    /** Reactive in a Solid computation. */
    routeOf: (sessionID: string) =>
      routeText(store.routes[sessionID], context.data.session.get(sessionID)?.model),
    dispose: () => {
      for (const unsubscribe of stop) unsubscribe();
    },
  };
};

const text = (content: () => string, color: () => unknown) => {
  const element = createElement("text");
  createEffect(() => setProp(element, "fg", color()));
  insert(element, content);
  return element;
};

/** The sidebar block of one session. Without JSX, so that it builds as plain TypeScript. */
const routeBlock = (
  context: Plugin.Context,
  server: ReturnType<typeof followServer>,
  input: { readonly sessionID: string },
) => {
  // Asks again once the session is known, as only then is its directory.
  const directory = createMemo(() => context.data.session.get(input.sessionID)?.location.directory);
  createEffect(() => {
    const { sessionID } = input;
    directory();
    void server.sync(context.data.session.get(sessionID)?.location, sessionID);
  });
  const route = createMemo(() => server.routeOf(input.sessionID));
  const block = createElement("box");
  const title = text(
    () => "Model Match",
    () => context.theme.text.base,
  );
  const line = text(
    () => route() ?? "",
    () => context.theme.text.muted,
  );
  insertNode(block, title);
  insertNode(block, line);
  const shown = createMemo(() => route() !== undefined);
  createEffect(() => setProp(block, "visible", shown()));
  return block;
};

export default {
  id: `${pluginID}.tui`,
  setup(context) {
    const server = followServer(context);
    const unclaim = context.ui.slot({
      append: "sidebar.content",
      render: (input) => routeBlock(context, server, input),
    });
    return () => {
      unclaim();
      server.dispose();
    };
  },
} satisfies Plugin.Definition;
