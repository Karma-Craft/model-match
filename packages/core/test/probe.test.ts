import { describe, expect, onTestFinished, test } from "bun:test";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import {
  type Backend,
  httpProbe,
  maskedUrl,
  type LocalServer,
  type Probe,
  probeOf,
} from "../src/index.ts";
import { OutageAgent } from "./outage-agent.ts";
import { backend } from "./pool.ts";

const local = "mlx-agent/qwen";
const cloud = "claude-agent/sonnet";

const claude = backend("claude", { sonnet: { tier: 4 } });

/** A local Backend at the same Tier as `claude`, so that it wins while it is healthy. */
const mlx = (server: Partial<LocalServer>, more: Partial<Backend> = {}): Backend => ({
  ...backend("mlx", { qwen: { tier: 4 } }, "local"),
  server: { api: "openai-compatible", baseURL: "http://127.0.0.1:9/v1", ...server },
  ...more,
});

/** A stub OpenAI-compatible server, which answers each request as `answer` says at the time. */
const stub = () => {
  const requests: { method: string; path: string; authorization: string | null }[] = [];
  const state = { status: 200, hang: false, location: "" };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: ({ method, url, headers }) => {
      const { pathname, search } = new URL(url);
      requests.push({
        method,
        path: pathname + search,
        authorization: headers.get("Authorization"),
      });
      if (state.hang) return new Promise<Response>(() => {});
      const redirect = state.location ? { Location: state.location } : undefined;
      return new Response("{}", { status: state.status, ...(redirect && { headers: redirect }) });
    },
  });
  onTestFinished(() => server.stop(true));
  return { url: `http://127.0.0.1:${server.port}`, requests, state };
};

/** An agent with `claude` and `mlx`, which runs real Probes. */
const probing = (server: Partial<LocalServer>, more: Partial<Backend> = {}) => {
  const agent = new OutageAgent([claude, mlx(server, more)]);
  agent.probe = httpProbe;
  return agent;
};

const started = (agent: OutageAgent, sessionID: string) =>
  Effect.map(agent.prompt(sessionID), () => agent.on(sessionID));

/** Past the time for which a Probe's result stands. */
const stale = TestClock.adjust("5001 millis");

describe("the Probe of a Backend", () => {
  test("is derived from baseURL, unless it is turned off or declared", () => {
    const url = "http://127.0.0.1:8080/v1";
    const declared: Probe = { url: "http://127.0.0.1:8080/health", timeoutMs: 100 };
    const of = (server: Partial<LocalServer>) => probeOf(mlx({ baseURL: url, ...server }));
    expect(of({})).toMatchObject({ value: { url: `${url}/models`, timeoutMs: 2000 } });
    expect(of({ baseURL: `${url}//` })).toMatchObject({ value: { url: `${url}/models` } });
    expect(of({ probe: declared })).toMatchObject({ value: declared });
    expect(of({ probe: false })).toMatchObject({ _tag: "None" });
    expect(probeOf(claude)).toMatchObject({ _tag: "None" });
  });

  test("is a GET of /models without a bearer", async () => {
    const server = stub();
    const agent = probing({ baseURL: `${server.url}/v1` });
    await agent.run(agent.prompt("s"));
    expect(server.requests).toEqual([{ method: "GET", path: "/v1/models", authorization: null }]);
  });

  test.each([
    ["an environment variable", { env: "PROBE_KEY" }],
    ["a file", { file: `${import.meta.dir}/fixtures/probe-bearer.txt` }],
  ])("sends the bearer of %s", async (_name, bearer) => {
    const server = stub();
    const agent = probing({
      probe: { url: `${server.url}/health?deep=1`, timeoutMs: 2000, bearer },
    });
    agent.env = { PROBE_KEY: "test-bearer" };
    await agent.run(agent.prompt("s"));
    expect(server.requests).toEqual([
      { method: "GET", path: "/health?deep=1", authorization: "Bearer test-bearer" },
    ]);
  });

  test.each([
    ["is missing", undefined],
    ["can't go in a header", "secret-one\nsecret-two"],
  ])("is sent without a bearer that %s, and says so", async (_name, value) => {
    const server = stub();
    const agent = probing({
      probe: { url: server.url, timeoutMs: 2000, bearer: { env: "PROBE_KEY" } },
    });
    if (value !== undefined) agent.env = { PROBE_KEY: value };
    await agent.run(agent.prompt("s"));
    expect(server.requests).toMatchObject([{ authorization: null }]);
    expect(agent.logs.join("\n")).toContain("PROBE_KEY");
    expect(agent.logs.join("\n")).not.toContain("secret");
  });

  test("is never logged with its query or its bearer", async () => {
    const server = stub();
    server.state.status = 500;
    const url = `${server.url}/health?token=secret-query`;
    const agent = probing({ probe: { url, timeoutMs: 2000, bearer: { env: "PROBE_KEY" } } });
    agent.env = { PROBE_KEY: "secret-bearer" };
    // An agent whose error quotes the request.
    agent.probe = () => Effect.succeed({ ok: false, error: `${url} refused secret-bearer` });
    await agent.run(agent.prompt("s"));
    const logs = agent.logs.join("\n");
    expect(logs).toContain(`${server.url}/health?***`);
    expect(logs).not.toContain("secret");
    expect(maskedUrl(`${server.url}/a#secret`)).toBe(`${server.url}/a?***`);
    expect(maskedUrl(`${server.url}/a`)).toBe(`${server.url}/a`);
  });
});

describe("a Probe that fails", () => {
  test.each([
    ["a 503", { status: 503, hang: false }],
    // Never `auth` or `quota`: a Probe only checks reachability.
    ["a 401", { status: 401, hang: false }],
    ["a 429", { status: 429, hang: false }],
    ["no reply in time", { status: 200, hang: true }],
  ])("by %s takes the Backend Down as unreachable", async (_name, state) => {
    const server = stub();
    Object.assign(server.state, state);
    const agent = probing({ probe: { url: server.url, timeoutMs: 100 } });
    await agent.run(
      Effect.gen(function* () {
        expect(yield* agent.prompt("s")).toMatchObject({
          _tag: "Diverted",
          cause: "unreachable",
          from: { backend: "mlx" },
        });
      }),
    );
    expect(agent.on("s")).toBe(cloud);
    expect(agent.notices).toMatchObject([{ title: "Model Match Divert" }]);
  });

  test("by nothing listening diverts too", async () => {
    const agent = probing({});
    await agent.run(
      Effect.gen(function* () {
        expect(yield* agent.prompt("s")).toMatchObject({ _tag: "Diverted", cause: "unreachable" });
      }),
    );
  });

  test("keeps the Backend in the pool if its unreachable kind says so", async () => {
    const agent = probing({}, { failureKinds: [{ name: "unreachable", down: "none" }] });
    await agent.run(
      Effect.gen(function* () {
        expect(yield* started(agent, "s")).toBe(local);
      }),
    );
  });

  test("never takes a kind of the Backend's own, even one for a refused connection", async () => {
    const kinds = [
      { name: "gone", match: { connection: ["refused" as const] }, down: "none", failover: false },
    ] as const;
    const agent = probing({}, { failureKinds: kinds });
    await agent.run(
      Effect.gen(function* () {
        expect(yield* agent.prompt("s")).toMatchObject({ cause: "unreachable" });
      }),
    );
  });
});

describe("the Probe schedule", () => {
  test("probes only when routing needs the state, and at most every 5 s", async () => {
    const server = stub();
    const agent = probing({ baseURL: server.url });
    await agent.run(
      Effect.gen(function* () {
        // Time alone leads to no request.
        yield* TestClock.adjust("1 hour");
        expect(server.requests).toEqual([]);
        yield* agent.prompt("first");
        yield* TestClock.adjust("5 seconds");
        yield* agent.prompt("second");
        expect(server.requests).toHaveLength(1);
        yield* stale;
        expect(server.requests).toHaveLength(1);
        yield* agent.prompt("third");
        expect(server.requests).toHaveLength(2);
        // A later turn of a session that never moved needs nothing.
        yield* stale;
        yield* agent.prompt("third");
        expect(server.requests).toHaveLength(2);
      }),
    );
  });

  test("shares one Probe between sessions that start together", async () => {
    const server = stub();
    const agent = probing({ baseURL: server.url });
    await agent.run(
      Effect.all([agent.prompt("a"), agent.prompt("b")], { concurrency: "unbounded" }),
    );
    expect(server.requests).toHaveLength(1);
  });

  test("leaves out a Backend that Admission rejects", async () => {
    const server = stub();
    const needy = backend("mlx", { qwen: { tier: 4, requires: { ram: 30 } } }, "local");
    const agent = new OutageAgent([
      claude,
      { ...needy, server: { api: "openai-compatible", baseURL: server.url } },
    ]);
    agent.probe = httpProbe;
    await agent.run(agent.prompt("s"));
    expect(server.requests).toEqual([]);
  });
});

describe("a passing Probe", () => {
  test.each([
    ["cooldown", { cooldownSeconds: 3600 }],
    ["untilRecovered", "untilRecovered"],
  ] as const)("Recovers an unreachable Down (%s) early", async (_name, down) => {
    const server = stub();
    server.state.status = 503;
    const agent = probing(
      { baseURL: server.url },
      { failureKinds: [{ name: "unreachable", down }] },
    );
    await agent.run(
      Effect.gen(function* () {
        expect(yield* started(agent, "down")).toBe(cloud);
        server.state.status = 200;
        // The failed result still stands.
        expect(yield* started(agent, "cached")).toBe(cloud);
        yield* stale;
        expect(yield* started(agent, "up")).toBe(local);
      }),
    );
  });

  test("Recovers a Backend that a refused request took Down, once it is fresh", async () => {
    const server = stub();
    const agent = probing({ baseURL: server.url });
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        expect(yield* agent.fail("s", { connection: "refused" })).toBe(true);
        expect(agent.on("s")).toBe(cloud);
        // An earlier pass is not applied again.
        expect(yield* started(agent, "soon")).toBe(cloud);
        yield* stale;
        expect(yield* started(agent, "later")).toBe(local);
      }),
    );
  });

  test.each([
    ["auth", { status: 401 }],
    ["quota", { status: 402 }],
  ])("never Recovers %s", async (_kind, failure) => {
    const server = stub();
    const agent = probing({ baseURL: server.url });
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        yield* agent.fail("s", failure);
        yield* stale;
        expect(yield* started(agent, "next")).toBe(cloud);
      }),
    );
    expect(server.requests).toHaveLength(1);
  });

  const onMlx = { backend: "mlx", id: "qwen" };
  const forever = { failureKinds: [{ name: "unreachable", down: "untilRecovered" }] } as const;
  const refused = { connection: "refused" } as const;
  const unauthorized = { status: 401 };

  test.each([
    ["before", [refused, unauthorized]],
    ["after", [unauthorized, refused]],
  ])("leaves the auth Down that began %s an unreachable one", async (_order, failures) => {
    const server = stub();
    const agent = probing({ baseURL: server.url }, forever);
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        for (const failure of failures) yield* agent.fail("nobody", failure, onMlx);
        yield* stale;
        expect(yield* agent.prompt("next")).toMatchObject({ cause: "auth" });
        // The auth Cooldown has its own end.
        yield* TestClock.adjust("600 seconds");
        expect(yield* started(agent, "later")).toBe(local);
      }),
    );
  });

  test.each([
    ["shorter, begun first", {}, [refused, unauthorized]],
    ["shorter, begun last", {}, [unauthorized, refused]],
    ["longer, begun first", forever, [refused, unauthorized]],
    ["longer, begun last", forever, [unauthorized, refused]],
  ])(
    "is still needed after a login fix, for an unreachable Down that is %s",
    async (_name, more, failures) => {
      const server = stub();
      const agent = probing({ baseURL: server.url }, more);
      agent.connections.set("mlx", { id: "old", needsAuth: false });
      await agent.run(
        Effect.gen(function* () {
          yield* agent.prompt("s");
          for (const failure of failures) yield* agent.fail("nobody", failure, onMlx);
          yield* agent.login("mlx", { id: "new", needsAuth: false });
          // The pass of the first prompt still stands.
          expect(yield* agent.prompt("fixed")).toMatchObject({ cause: "unreachable" });
          yield* stale;
          expect(yield* started(agent, "up")).toBe(local);
        }),
      );
    },
  );

  test.each([
    ["a Cooldown", {}],
    ["untilRecovered", forever],
  ])("is old news if a request is refused while it is out (%s)", async (_name, more) => {
    const agent = probing({}, more);
    agent.probe = () => Effect.succeed({ ok: true });
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        yield* agent.fail("s", refused);
        yield* stale;
        agent.probe = () =>
          Effect.gen(function* () {
            yield* TestClock.adjust("1 second");
            yield* agent.fail("nobody", refused, onMlx);
            return { ok: true };
          });
        expect(yield* agent.prompt("next")).toMatchObject({ cause: "unreachable" });
      }),
    );
  });

  test("does not undo a model the user picks while it is out", async () => {
    const agent = probing({});
    agent.probe = () => Effect.succeed({ ok: true });
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        yield* agent.fail("s", refused);
        yield* stale;
        agent.probe = () =>
          Effect.sync(() => {
            agent.pick("s", { providerID: "claude-agent", id: "haiku" });
            return { ok: true };
          });
        yield* agent.prompt("s");
      }),
    );
    expect(agent.on("s")).toBe("claude-agent/haiku");
  });

  test("releases a Divert at the next turn, and not before the server is back", async () => {
    const server = stub();
    server.state.status = 503;
    const agent = probing({ baseURL: server.url });
    await agent.run(
      Effect.gen(function* () {
        expect(yield* started(agent, "s")).toBe(cloud);
        // Past the Cooldown, the server is still asked before the session goes back.
        yield* TestClock.adjust("31 seconds");
        expect(yield* started(agent, "s")).toBe(cloud);
        server.state.status = 200;
        yield* stale;
        expect(yield* started(agent, "s")).toBe(local);
      }),
    );
  });
});

describe("a Failover", () => {
  test.each([
    ["targets a local Backend whose Probe passes", 200, true],
    ["doesn't target a local Backend whose Probe fails", 503, false],
  ])("%s", async (_name, status, moved) => {
    const server = stub();
    // One Tier below, so that the session starts on `claude`.
    const below = mlx({ baseURL: server.url }, backend("mlx", { qwen: { tier: 3 } }, "local"));
    const agent = new OutageAgent([claude, below]);
    agent.probe = httpProbe;
    await agent.run(
      Effect.gen(function* () {
        expect(yield* started(agent, "s")).toBe(cloud);
        server.state.status = status;
        yield* stale;
        expect(yield* agent.fail("s")).toBe(moved);
      }),
    );
    expect(agent.on("s")).toBe(moved ? local : cloud);
    expect(server.requests).toHaveLength(2);
  });
});

describe("httpProbe", () => {
  test("never asks a proxy in the environment", async () => {
    const proxy = stub();
    const names = ["HTTP_PROXY", "http_proxy"] as const;
    const before = names.map((name) => [name, process.env[name]] as const);
    onTestFinished(() => {
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });
    for (const name of names) process.env[name] = proxy.url;
    const request = { url: "http://127.0.0.1:1/v1/models", timeoutMs: 2000, bearer: "secret" };
    expect(await Effect.runPromise(httpProbe(request))).toMatchObject({ ok: false });
    expect(proxy.requests).toEqual([]);
  });

  test("passes on a 2xx only, and follows no redirect", async () => {
    const server = stub();
    const ask = () => Effect.runPromise(httpProbe({ url: server.url, timeoutMs: 2000 }));
    server.state.status = 204;
    expect(await ask()).toEqual({ ok: true, status: 204 });
    server.state.status = 302;
    server.state.location = `${server.url}/moved`;
    expect(await ask()).toEqual({ ok: false, status: 302 });
    expect(server.requests.map(({ path }) => path)).toEqual(["/", "/"]);
  });
});

describe("a local Family with no model in the agent's list", () => {
  test("is reported as not-in-agent-catalog", async () => {
    const agent = new OutageAgent([claude, backend("mlx", { qwen: {} }, "local")]);
    agent.listed = ({ providerID }) => providerID !== "mlx-agent";
    await agent.run(agent.prompt("s"));
    expect(agent.logs.join("\n")).toContain("backends.mlx.families.qwen: not-in-agent-catalog");
  });
});
