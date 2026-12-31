import { describe, expect, test } from "bun:test";
import type { ModelRef, Notice } from "@model-match/core";
import type { Plugin } from "@opencode/plugin/tui";
import type { PluginState } from "../src/rpc.ts";
import { followServer, routeText } from "../src/tui.ts";

type Handler = (event: { location?: { directory: string }; data: unknown }) => void;

const location = { directory: "/project" };
const sonnet = { providerID: "claude-agent", id: "claude-sonnet-5", variant: "low" };
const gpt = { providerID: "openai", id: "gpt-6" };

/** A TUI with only what the plugin reads, and a server plugin that says what a test tells it to. */
const fakeTui = (state: (sessionID?: string) => Promise<PluginState>) => {
  const handlers = new Map<string, Set<Handler>>();
  const models = new Map<string, ModelRef>();
  const toasts: object[] = [];
  const asked: (string | undefined)[] = [];
  const context = {
    storage: {
      memory: (_key: string, { initial }: { initial: object }) => [
        initial,
        (mutate: (draft: object) => void) => mutate(initial),
      ],
    },
    client: {
      rpc: () => ({
        state: ({ sessionID }: { sessionID?: string }) => {
          asked.push(sessionID);
          return state(sessionID);
        },
      }),
    },
    data: {
      on: (type: string, handler: Handler) => {
        const of = handlers.get(type) ?? new Set();
        handlers.set(type, of.add(handler));
        return () => of.delete(handler);
      },
      location: { default: () => location },
      session: { get: (id: string) => ({ model: models.get(id), location }) },
    },
    ui: { toast: { show: (toast: object) => toasts.push(toast) } },
  } as unknown as Plugin.Context;
  const emit = (type: string, data: unknown) => {
    for (const handler of handlers.get(type) ?? []) handler({ location, data });
  };
  return {
    context,
    models,
    toasts,
    asked,
    emit,
    notice: (notice: Notice) => emit("rpc.model-match.notice", notice),
    /** A session is switched: OpenCode stores its model, and the server plugin says so. */
    route: (sessionID: string, route: ModelRef) => {
      models.set(sessionID, route);
      emit("rpc.model-match.route", { sessionID, route });
    },
  };
};

const quiet = async () => ({ notices: [] });

/** Each kind that the server plugin emits. */
const kinds: Notice[] = [
  { level: "warning", title: "Model Match Failover", message: "A request to claude failed." },
  { level: "warning", title: "Model Match Divert", message: "Backend claude is Down (auth)." },
  { level: "warning", title: "Model Match is off", message: "config.json: backends is missing" },
  { level: "warning", title: "Model Match has no Alias host", message: "No Backend." },
  { level: "info", title: "Model Match", message: "For your information." },
];

describe("the TUI plugin", () => {
  test.each(kinds)("shows the Notice $title", (notice) => {
    const tui = fakeTui(quiet);
    followServer(tui.context);
    tui.notice(notice);
    expect(tui.toasts).toMatchObject([
      { variant: notice.level, title: notice.title, message: notice.message },
    ]);
  });

  test("shows the session's Route, and each change of it", () => {
    const tui = fakeTui(quiet);
    const server = followServer(tui.context);
    expect(server.routeOf("ses_1")).toBeUndefined();
    tui.route("ses_1", sonnet);
    expect(server.routeOf("ses_1")).toBe("claude-agent/claude-sonnet-5 (low)");
    tui.route("ses_1", gpt);
    expect(server.routeOf("ses_1")).toBe("openai/gpt-6");
    expect(server.routeOf("ses_2")).toBeUndefined();
  });

  test("shows no Route for a model that the user picked", () => {
    const tui = fakeTui(quiet);
    const server = followServer(tui.context);
    tui.route("ses_1", sonnet);
    tui.models.set("ses_1", gpt);
    expect(server.routeOf("ses_1")).toBeUndefined();
  });

  test("asks for what it missed, and shows a Notice that still holds once", async () => {
    const [off] = kinds.slice(2);
    if (!off) throw new Error("no Notice");
    const tui = fakeTui(async (sessionID) => ({
      notices: [off],
      ...(sessionID && { route: sonnet }),
    }));
    tui.models.set("ses_1", sonnet);
    const server = followServer(tui.context);
    await server.sync(location, "ses_1");
    tui.emit("plugin.updated", {});
    await Bun.sleep(0);
    expect(tui.asked).toEqual([undefined, "ses_1", undefined]);
    expect(tui.toasts).toHaveLength(1);
    expect(server.routeOf("ses_1")).toBe("claude-agent/claude-sonnet-5 (low)");
  });

  test("keeps a Route that arrived while it was asking", async () => {
    const answer = Promise.withResolvers<PluginState>();
    const tui = fakeTui((sessionID) => (sessionID ? answer.promise : quiet()));
    const server = followServer(tui.context);
    const synced = server.sync(location, "ses_1");
    tui.route("ses_1", gpt);
    answer.resolve({ notices: [], route: sonnet });
    await synced;
    expect(server.routeOf("ses_1")).toBe("openai/gpt-6");
  });

  test("carries on without a server plugin", async () => {
    const tui = fakeTui(() => Promise.reject(new Error("rpc.unavailable")));
    const server = followServer(tui.context);
    await server.sync(location, "ses_1");
    expect(tui.toasts).toEqual([]);
  });

  test("stops listening when it is disposed", () => {
    const tui = fakeTui(quiet);
    followServer(tui.context).dispose();
    tui.notice({ level: "info", title: "t", message: "m" });
    expect(tui.toasts).toEqual([]);
  });
});

test("a session that was given no variant has the Route without one", () => {
  expect(routeText(gpt, { ...gpt, variant: "default" })).toBe("openai/gpt-6");
});
