import { describe, expect, onTestFinished, test } from "bun:test";
import { Host, type ProbeRequest } from "@model-match/core";
import type { Plugin } from "@opencode/plugin";
import { Effect, Option, Stream } from "effect";
import { Alias } from "../src/alias.ts";
import { hostLayer } from "../src/host.ts";

type Connections = Awaited<ReturnType<Plugin.Context["integration"]["get"]>>["data"]["connections"];

const names = {
  providerFor: (backend: string) => `${backend}-agent`,
  variantFor: (_backend: string, effort: string) => effort,
};
const routing = {
  bias: "balanced",
  bands: { routine: 2, ordinary: 4, hard: 5 },
  disabledEfforts: [],
} as const;

/** The members that no session needs yet. The tests in the real OpenCode cover the others. */
const withHost = <A, E>(use: Effect.Effect<A, E, Host>, connections: Connections = []) => {
  const integration = {
    get: async ({ integrationID }: { integrationID: string }) => ({
      data: { connections: integrationID === "claude-agent" ? connections : [] },
    }),
  };
  const ctx = { integration } as unknown as Plugin.Context;
  const alias = new Alias([], routing, names);
  const layer = hostLayer(
    ctx,
    alias,
    names,
    () => Effect.void,
    () => Effect.void,
    Stream.empty,
  );
  return Effect.runPromise(Effect.provide(use, layer));
};

describe("activeConnection", () => {
  const active = (connections: Connections) =>
    withHost(
      Host.use((host) => host.activeConnection("claude")),
      connections,
    ).then(Option.getOrUndefined);
  const credential = { type: "credential", id: "crd_1", label: "Work" } as Connections[number];

  test("is the first connection of the Backend's integration", async () => {
    const other = { type: "env", name: "API_KEY" } as Connections[number];
    expect(await active([credential, other])).toEqual({ id: "crd_1", needsAuth: false });
    expect(await active([other, credential])).toEqual({ id: "API_KEY", needsAuth: false });
  });

  test("says when OpenCode wants a new sign-in", async () => {
    const expired = { ...credential, status: { status: "needs_auth" } } as Connections[number];
    expect(await active([expired])).toEqual({ id: "crd_1", needsAuth: true });
  });

  test("is none without a login", async () => {
    expect(await active([])).toBeUndefined();
  });
});

describe("probe", () => {
  const probe = (request: ProbeRequest) => withHost(Host.use((host) => host.probe(request)));
  const serve = (respond: (request: Request) => Response | Promise<Response>) => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: respond });
    onTestFinished(() => server.stop(true));
    return `${server.url}`;
  };

  test("passes on a 2xx, and sends the bearer", async () => {
    const url = serve(({ headers }) =>
      headers.get("Authorization") === "Bearer secret"
        ? new Response("[]")
        : new Response("", { status: 401 }),
    );
    expect(await probe({ url, timeoutMs: 2000, bearer: "secret" })).toEqual({
      ok: true,
      status: 200,
    });
    expect(await probe({ url, timeoutMs: 2000 })).toEqual({ ok: false, status: 401 });
  });

  test("fails without a status when there is no reply in time", async () => {
    const result = await probe({ url: serve(() => new Promise(() => {})), timeoutMs: 50 });
    expect(result).toEqual({ ok: false, error: expect.any(String) });
  });

  test("fails without a status when nothing listens", async () => {
    const result = await probe({ url: "http://127.0.0.1:9", timeoutMs: 2000 });
    expect(result).toEqual({ ok: false, error: expect.any(String) });
  });
});
