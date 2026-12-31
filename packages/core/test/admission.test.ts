import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { OutageAgent } from "./outage-agent.ts";
import { backend } from "./pool.ts";

const gib = (available: number) => ({ available, total: 64, unit: "GiB" });

const claude = backend("claude", { sonnet: { tier: 4 } });
const mlx = backend("mlx", { qwen: { tier: 4, requires: { ram: 30 } } }, "local");

const local = "mlx-agent/qwen";
const cloud = "claude-agent/sonnet";

/** A cloud Family, and a local one at the same Tier, which wins while it is admitted. */
const agentWith = (free: number, reserve = 8) => {
  const agent = new OutageAgent([claude, mlx]);
  agent.resources = { ram: gib(free) };
  agent.reserve = { ram: reserve };
  return agent;
};

/** A new session's first prompt, and the model it is on. */
const started = (agent: OutageAgent, sessionID: string) =>
  Effect.map(agent.prompt(sessionID), () => agent.on(sessionID));

describe("a first prompt", () => {
  test("picks a local Family only while free memory less the Reserve covers it", async () => {
    const agent = agentWith(38);
    await agent.run(
      Effect.gen(function* () {
        expect(yield* started(agent, "fits")).toBe(local);
        agent.resources = { ram: gib(37) };
        expect(yield* started(agent, "does not")).toBe(cloud);
      }),
    );
  });

  test("leaves a running session on its Route when free memory drops", async () => {
    const agent = agentWith(64);
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        agent.resources = { ram: gib(0) };
        yield* agent.prompt("s");
      }),
    );
    expect(agent.on("s")).toBe(local);
  });
});

describe("a Divert", () => {
  // `claude` is picked for its Tier, and the local Family one Tier below is where it diverts to.
  const smaller = backend("mlx", { qwen: { tier: 3, requires: { ram: 30 } } }, "local");
  const tiny = backend("tiny", { haiku: { tier: 1 } });

  test.each([
    ["targets a local Family that Admission lets through", 64, local, "Diverted"],
    ["doesn't target a Family that Admission rejects", 0, "tiny-agent/haiku", "Routed"],
  ])("%s", async (_name, free, model, decision) => {
    const agent = new OutageAgent([claude, smaller, tiny]);
    agent.resources = { ram: gib(64) };
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("first");
        yield* agent.fail("first");
        agent.resources = { ram: gib(free) };
        expect(yield* agent.prompt("s")).toMatchObject({ _tag: decision });
      }),
    );
    expect(agent.on("s")).toBe(model);
  });
});

describe("a Failover", () => {
  test("doesn't target a Family that Admission rejects", async () => {
    const agent = agentWith(0);
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        expect(yield* agent.fail("s")).toBe(false);
      }),
    );
    expect(agent.on("s")).toBe(cloud);
  });

  test("targets a local Family that Admission lets through by then", async () => {
    const agent = agentWith(0);
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        expect(agent.on("s")).toBe(cloud);
        agent.resources = { ram: gib(64) };
        expect(yield* agent.fail("s")).toBe(true);
      }),
    );
    expect(agent.on("s")).toBe(local);
  });
});

describe("a resident Family", () => {
  /** The local Family served a request, and its model now fills the memory. */
  const served = (agent: OutageAgent, backendName = "mlx", model = "qwen") =>
    Effect.gen(function* () {
      yield* agent.complete("s", backendName, model);
      agent.resources = { ram: gib(2) };
    });

  test("is admitted without the check for 10 minutes after its last request", async () => {
    const agent = agentWith(64);
    await agent.run(
      Effect.gen(function* () {
        yield* served(agent);
        yield* TestClock.adjust("9 minutes");
        expect(yield* started(agent, "within")).toBe(local);
        // Another request counts the 10 minutes anew.
        yield* agent.complete("within", "mlx", "qwen");
        yield* TestClock.adjust("599 seconds");
        expect(yield* started(agent, "still")).toBe(local);
        yield* TestClock.adjust("1 second");
        expect(yield* started(agent, "after")).toBe(cloud);
      }),
    );
  });

  test.each([
    ["another model", "mlx", "other"],
    ["another Backend", "claude", "qwen"],
  ])("is not one whose request was of %s", async (_name, backendName, model) => {
    const agent = agentWith(64);
    await agent.run(
      Effect.gen(function* () {
        yield* served(agent, backendName, model);
        expect(yield* started(agent, "s")).toBe(cloud);
      }),
    );
  });

  test("lets no other Family skip the check", async () => {
    // Declared first, `big` would win if it were admitted too.
    const two = backend(
      "mlx",
      { big: { tier: 4, requires: { ram: 30 } }, qwen: { tier: 4, requires: { ram: 30 } } },
      "local",
    );
    const agent = new OutageAgent([claude, two]);
    agent.resources = { ram: gib(2) };
    await agent.run(
      Effect.gen(function* () {
        yield* agent.complete("s", "mlx", "qwen");
        yield* agent.prompt("s");
      }),
    );
    expect(agent.on("s")).toBe(local);
  });

  test("leaves nothing to read from the machine when no other Family requires it", async () => {
    const agent = agentWith(2);
    await agent.run(
      Effect.gen(function* () {
        yield* agent.complete("s", "mlx", "qwen");
        yield* agent.prompt("s");
      }),
    );
    expect(agent.on("s")).toBe(local);
    expect(agent.reads).toBe(0);
  });
});
