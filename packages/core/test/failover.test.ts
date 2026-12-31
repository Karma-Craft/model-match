import { describe, expect, test } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { RouteDecision } from "../src/index.ts";
import { backingRoute, claude, other, OutageAgent, twoBackends } from "./outage-agent.ts";
import { backend } from "./pool.ts";

const sonnet = "claude-agent/sonnet#medium";
const big = "other-agent/big#low";

describe("a failed request on the session's Route", () => {
  test("moves the session to another Backend, retries there and shows one Notice", async () => {
    const agent = new OutageAgent();
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        expect(agent.on("s")).toBe(sonnet);
        expect(yield* agent.fail("s")).toBe(true);
      }),
    );
    expect(agent.on("s")).toBe(big);
    expect(agent.notices).toEqual([
      {
        level: "warning",
        title: "Model Match Failover",
        message: "A request to claude failed (auth): moved from claude/sonnet to other/big.",
      },
    ]);
  });

  test("a Notice states a change of Tier", async () => {
    const agent = new OutageAgent([
      backend("claude", { sonnet: { tier: 4 } }),
      backend("other", { mid: { tier: 3 } }),
    ]);
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        yield* agent.fail("s");
      }),
    );
    expect(agent.notices[0]?.message).toContain("to other/mid, Tier 4 → 3.");
  });

  test.each([
    ["rate-limit", { status: 429 }],
    ["other", { status: 418 }],
  ])("is left to the agent for %s", async (_kind, failure) => {
    const agent = new OutageAgent();
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        expect(yield* agent.fail("s", failure)).toBe(false);
      }),
    );
    expect(agent.on("s")).toBe(sonnet);
    expect(agent.notices).toEqual([]);
  });

  test("moves at most once per turn", async () => {
    const agent = new OutageAgent([...twoBackends, backend("third", { large: { tier: 4 } })]);
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        expect(yield* agent.fail("s")).toBe(true);
        expect(yield* agent.fail("s")).toBe(false);
        expect(agent.on("s")).toBe(big);
        // The next turn has its own. claude is still Down, so it is no target.
        yield* agent.prompt("s");
        expect(yield* agent.fail("s")).toBe(true);
      }),
    );
    expect(agent.on("s")).toBe("third-agent/large");
  });

  test("stays on its Route when there is no target", async () => {
    const agent = new OutageAgent([claude]);
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        expect(yield* agent.fail("s")).toBe(false);
      }),
    );
    expect(agent.on("s")).toBe(sonnet);
    expect(agent.notices).toEqual([]);
  });

  test("of another model, such as for a title, moves nothing", async () => {
    const agent = new OutageAgent();
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        expect(yield* agent.fail("s", { status: 401 }, { backend: "claude", id: "haiku" })).toBe(
          false,
        );
      }),
    );
    expect(agent.on("s")).toBe(sonnet);
  });

  test("of a session on a model the user picked moves nothing", async () => {
    const agent = new OutageAgent();
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        agent.pick("s", { providerID: "claude-agent", id: "haiku" });
        expect(yield* agent.fail("s")).toBe(false);
      }),
    );
    expect(agent.on("s")).toBe("claude-agent/haiku");
  });
});

const onSonnet = { backend: "claude", id: "sonnet" };

describe("a failed compaction", () => {
  test("moves nothing, uses up no Failover, and still takes the Backend Down", async () => {
    const agent = new OutageAgent();
    const decision = await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        expect(yield* agent.fail("s", { status: 401 }, onSonnet, true)).toBe(false);
        expect(agent.on("s")).toBe(sonnet);
        expect(agent.notices).toEqual([]);
        expect(yield* agent.fail("s")).toBe(true);
        return yield* agent.prompt("new");
      }),
    );
    expect(decision).toMatchObject({ _tag: "Diverted" });
  });

  test("is not sent again after the turn's Failover", async () => {
    const agent = new OutageAgent();
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        yield* agent.fail("s");
        expect(yield* agent.fail("s", { status: 401 }, onSonnet, true)).toBe(false);
      }),
    );
  });
});

describe("another request in flight when the session moved", () => {
  test("is sent again, without another move", async () => {
    const agent = new OutageAgent([...twoBackends, backend("third", { large: { tier: 4 } })]);
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        yield* agent.fail("s");
        expect(yield* agent.fail("s", { status: 401 }, onSonnet)).toBe(true);
      }),
    );
    expect(agent.on("s")).toBe(big);
    expect(agent.notices).toHaveLength(1);
  });

  test("is sent again at most twice per turn", async () => {
    const agent = new OutageAgent();
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        yield* agent.fail("s");
        const resend = () => agent.fail("s", { connection: "refused" }, onSonnet);
        expect([yield* resend(), yield* resend(), yield* resend()]).toEqual([true, true, false]);
        // The next turn that moves has its own two.
        yield* TestClock.adjust("600 seconds");
        yield* agent.prompt("s");
        yield* agent.fail("s", { status: 401 }, onSonnet);
        expect(yield* resend()).toBe(true);
      }),
    );
  });

  test("is left alone if it is of another model, or the user has picked one", async () => {
    const agent = new OutageAgent();
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        yield* agent.fail("s");
        expect(yield* agent.fail("s", { status: 401 }, { backend: "claude", id: "haiku" })).toBe(
          false,
        );
        agent.pick("s", { providerID: "claude-agent", id: "haiku" });
        expect(yield* agent.fail("s", { status: 401 }, onSonnet)).toBe(false);
      }),
    );
  });
});

test("a model the user picks while the target is chosen stays", async () => {
  const agent = new OutageAgent();
  await agent.run(
    Effect.gen(function* () {
      yield* agent.prompt("s");
      agent.onList = () => agent.pick("s", { providerID: "claude-agent", id: "haiku" });
      expect(yield* agent.fail("s")).toBe(false);
    }),
  );
  expect(agent.on("s")).toBe("claude-agent/haiku");
  expect(agent.notices).toEqual([]);
});

describe("how long a Failover lasts", () => {
  test("a Backend that is Down again after its Cooldown gets no session back", async () => {
    const agent = new OutageAgent();
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        yield* agent.fail("s");
        yield* TestClock.adjust("600 seconds");
        yield* agent.fail("nobody", { status: 401 }, onSonnet);
        yield* agent.prompt("s");
      }),
    );
    expect(agent.on("s")).toBe(big);
  });

  test("a switch back that fails is made on the next prompt", async () => {
    const agent = new OutageAgent();
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        yield* agent.fail("s");
        yield* TestClock.adjust("600 seconds");
        agent.switchFails = true;
        yield* Effect.flip(agent.prompt("s"));
        agent.switchFails = false;
        yield* agent.prompt("s");
      }),
    );
    expect(agent.on("s")).toBe(sonnet);
  });

  test("true: until the failed Backend Recovers at the end of its Cooldown", async () => {
    const agent = new OutageAgent();
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        yield* agent.fail("s");
        yield* TestClock.adjust("599 seconds");
        yield* agent.prompt("s");
        expect(agent.on("s")).toBe(big);
        yield* TestClock.adjust("1 second");
        yield* agent.prompt("s");
      }),
    );
    expect(agent.on("s")).toBe(sonnet);
    expect(agent.notices).toHaveLength(1);
  });

  test("once: for the rest of the turn", async () => {
    const once = {
      ...claude,
      failureKinds: [
        { name: "context", match: { status: [400] }, down: "none", failover: "once" } as const,
      ],
    };
    const agent = new OutageAgent([once, other]);
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        expect(yield* agent.fail("s", { status: 400 })).toBe(true);
        expect(agent.on("s")).toBe(big);
        yield* agent.prompt("s");
      }),
    );
    expect(agent.on("s")).toBe(sonnet);
  });

  test("a model the user picks ends it", async () => {
    const agent = new OutageAgent();
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        yield* agent.fail("s");
        agent.pick("s", { providerID: "claude-agent", id: "haiku" });
        yield* TestClock.adjust("600 seconds");
        yield* agent.prompt("s");
      }),
    );
    expect(agent.on("s")).toBe("claude-agent/haiku");
  });

  test("an Effort picked on the alias applies to the target too", async () => {
    const agent = new OutageAgent();
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        yield* agent.fail("s");
        agent.pick("s", { providerID: "claude-agent", id: "auto", variant: "low" });
        yield* agent.prompt("s");
        expect(agent.on("s")).toBe(big);
        yield* TestClock.adjust("600 seconds");
        yield* agent.prompt("s");
      }),
    );
    expect(agent.on("s")).toBe("claude-agent/sonnet#low");
  });
});

describe("a new session", () => {
  const down = (agent: OutageAgent) =>
    Effect.gen(function* () {
      yield* agent.prompt("first");
      yield* agent.fail("first");
    });

  test("is diverted from a pick on a Down Backend", async () => {
    const agent = new OutageAgent();
    const decision = await agent.run(
      Effect.gen(function* () {
        yield* down(agent);
        return yield* agent.prompt("s");
      }),
    );
    expect(decision).toEqual(
      RouteDecision.Diverted({
        chosen: {
          backend: "other",
          family: "big",
          providerID: "other-agent",
          id: "big",
          variant: "low",
        },
        from: backingRoute,
        cause: "auth",
      }),
    );
    expect(agent.on("s")).toBe(big);
    expect(agent.notices.at(-1)).toMatchObject({
      title: "Model Match Divert",
      message: "Backend claude is Down (auth): moved from claude/sonnet to other/big.",
    });
  });

  test("has had its Failover for the turn, and goes back once the Backend Recovers", async () => {
    const agent = new OutageAgent();
    await agent.run(
      Effect.gen(function* () {
        yield* down(agent);
        yield* agent.prompt("s");
        expect(yield* agent.fail("s")).toBe(false);
        yield* TestClock.adjust("600 seconds");
        yield* agent.prompt("s");
      }),
    );
    expect(agent.on("s")).toBe(sonnet);
  });

  test("with no target takes a Route from the healthy pool", async () => {
    // The healthy Backend is two Tiers from the pick.
    const agent = new OutageAgent([
      backend("claude", { sonnet: { tier: 4 } }),
      backend("other", { small: { tier: 2 } }),
    ]);
    const decision = await agent.run(
      Effect.gen(function* () {
        yield* down(agent);
        return yield* agent.prompt("s");
      }),
    );
    expect(decision).toMatchObject({ _tag: "Routed", chosen: { id: "small" } });
    expect(agent.notices).toEqual([]);
  });

  test("falls back without the Classifier when no Candidate is healthy", async () => {
    const agent = new OutageAgent([claude]);
    const decision = await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("first");
        yield* agent.fail("first");
        agent.classified = 0;
        return yield* agent.prompt("s");
      }),
    );
    expect(decision).toEqual(
      RouteDecision.Fallback({ chosen: backingRoute, cause: "NoCandidates" }),
    );
    expect(agent.classified).toBe(0);
  });
});

describe("Recovery by login", () => {
  const old = { id: "old", needsAuth: false };
  const stale = { id: "old", needsAuth: true };
  const fresh = { id: "new", needsAuth: false };

  /** Whether claude has Recovered after the login changes. */
  const recovers = async (
    changes: readonly ({ id: string; needsAuth: boolean } | undefined)[],
    failure = { status: 401 },
    before: { id: string; needsAuth: boolean } | undefined = old,
  ) => {
    const agent = new OutageAgent();
    if (before) agent.connections.set("claude", before);
    const decision = await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("first");
        yield* agent.fail("first", failure);
        for (const connection of changes) yield* agent.login("claude", connection);
        return yield* agent.prompt("s");
      }),
    );
    return decision?._tag === "Routed";
  };

  test.each([
    ["another credential", [fresh], true],
    ["the same one, signed in again", [stale, old], true],
    ["the same one", [old], false],
    ["a new need to sign in", [stale], false],
    ["a removed credential", [undefined], false],
    ["a removed one and then a new one", [undefined, fresh], true],
  ])("%s", async (_change, changes, expected) => {
    expect(await recovers(changes)).toBe(expected);
  });

  test("a first login Recovers", async () => {
    expect(await recovers([fresh], { status: 401 }, undefined)).toBe(true);
  });

  test("never Recovers an unreachable Backend", async () => {
    expect(await recovers([fresh], { connection: "refused" } as never)).toBe(false);
  });

  test("releases the Failovers that moved away", async () => {
    const agent = new OutageAgent();
    agent.connections.set("claude", old);
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        yield* agent.fail("s");
        yield* agent.login("claude", fresh);
        yield* agent.prompt("s");
      }),
    );
    expect(agent.on("s")).toBe(sonnet);
  });
});

test("a login fixed while a failure is being recorded still Recovers", async () => {
  const agent = new OutageAgent();
  agent.connections.set("claude", { id: "old", needsAuth: false });
  const decision = await agent.run(
    Effect.gen(function* () {
      yield* agent.prompt("first");
      const held = yield* Deferred.make<void>();
      agent.holdLogin = held;
      const failing = yield* Effect.forkChild(agent.fail("first"), { startImmediately: true });
      // Until the failure is reading the login.
      while (agent.holdLogin) yield* Effect.yieldNow;
      yield* agent.changeLogin("claude", { id: "new", needsAuth: false });
      yield* Effect.promise(() => Bun.sleep(10));
      yield* Deferred.succeed(held, undefined);
      yield* Fiber.join(failing);
      // Events are taken in order, so this returns after the login change was.
      yield* agent.fail("nobody", {}, { backend: "undeclared", id: "" });
      return yield* agent.prompt("s");
    }),
  );
  expect(decision).toMatchObject({ _tag: "Routed", chosen: { backend: "claude" } });
});

test("a shorter Down never cuts a longer one short", async () => {
  const agent = new OutageAgent();
  const decision = await agent.run(
    Effect.gen(function* () {
      yield* agent.prompt("first");
      yield* agent.fail("first");
      yield* agent.fail("nobody", { status: 503 }, { backend: "claude", id: "sonnet" });
      yield* TestClock.adjust("60 seconds");
      return yield* agent.prompt("s");
    }),
  );
  expect(decision).toMatchObject({ _tag: "Diverted", cause: "auth" });
});

test.each([
  ["auth", [{ status: 401 }, { connection: "refused" }]],
  ["unreachable", [{ connection: "refused" }, { status: 401 }]],
] as const)(
  "of two Downs that only a Recovery ends, the %s one that came first is the cause",
  async (cause, failures) => {
    const forever = (name: string) => ({ name, down: "untilRecovered" }) as const;
    const failureKinds = [forever("auth"), forever("unreachable")];
    const agent = new OutageAgent([{ ...claude, failureKinds }, other]);
    const decision = await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("first");
        for (const failure of failures) {
          yield* agent.fail("nobody", failure, { backend: "claude", id: "sonnet" });
        }
        return yield* agent.prompt("s");
      }),
    );
    expect(decision).toMatchObject({ _tag: "Diverted", cause });
  },
);
