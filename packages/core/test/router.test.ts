import { describe, expect, test } from "bun:test";
import {
  bandPool,
  type ClassifierError,
  ClassifierInvalidAnswer,
  ClassifierTimeout,
  ClassifierUnavailable,
  type Deliverable,
  HostError,
  RouteDecision,
  type Router,
  resolveCandidates,
} from "../src/index.ts";
import { Deferred, Effect, Fiber } from "effect";
import {
  Agent,
  alias,
  candidate,
  fable,
  family,
  haiku,
  ownModel,
  routine,
  sonnet,
} from "./agent.ts";
import { backend, catalog } from "./pool.ts";

describe("a first prompt on the Router alias", () => {
  test("is classified, and pins the session to the selected Route", async () => {
    const agent = new Agent();
    agent.pick("s", alias);
    expect(await agent.run(agent.prompt("s", "fix the typo"))).toEqual(
      RouteDecision.Routed({ chosen: haiku }),
    );
    expect(agent.classified).toEqual(["fix the typo"]);
    expect(agent.model("s")).toEqual({
      providerID: "claude-agent",
      id: "claude-haiku-4-5",
      variant: "low",
    });
  });
});

describe("a session on another model", () => {
  test.each([
    ["a model the user picked", ownModel],
    ["no model", undefined],
  ])("is left alone: %s", async (_name, model) => {
    const agent = new Agent();
    agent.pick("s", model);
    expect(await agent.run(agent.prompt("s"))).toBeUndefined();
    expect(agent.classified).toEqual([]);
    expect(agent.model("s")).toEqual(model);
  });
});

describe("when the Classifier fails", () => {
  test.each([
    ["ClassifierUnavailable", new ClassifierUnavailable({ message: "no key" })],
    ["ClassifierTimeout", new ClassifierTimeout({ message: "5000 ms passed" })],
    ["ClassifierInvalidAnswer", new ClassifierInvalidAnswer({ message: "not JSON" })],
  ] as const)("%s is the cause of a Fallback to the Backing model", async (cause, error) => {
    const agent = new Agent();
    agent.pick("s", alias);
    agent.classify = Effect.fail(error);
    expect(await agent.run(agent.prompt("s"))).toEqual(
      RouteDecision.Fallback({ chosen: sonnet, cause }),
    );
    expect(agent.model("s")).toEqual({
      providerID: "claude-agent",
      id: "claude-sonnet-5",
      variant: "medium",
    });
  });

  test("the log says why", async () => {
    const agent = new Agent();
    agent.pick("s", alias);
    agent.classify = Effect.fail(new ClassifierUnavailable({ message: "There is no key in KEY" }));
    await agent.run(agent.prompt("s"));
    expect(agent.logs).toEqual([expect.stringContaining("There is no key in KEY")]);
    expect(agent.logs[0]).toContain("ClassifierUnavailable");
  });

  test("the session is left on the alias if there is no Backing model", async () => {
    const agent = new Agent();
    agent.pick("s", alias);
    agent.classify = Effect.fail(new ClassifierTimeout({ message: "5000 ms passed" }));
    agent.backing = undefined;
    expect(await agent.run(agent.prompt("s"))).toEqual(
      RouteDecision.Skipped({ cause: "NoFallbackModel" }),
    );
    expect(agent.model("s")).toEqual(alias);
  });
});

test.each([
  ["empty", ""],
  ["only whitespace", " \n\t"],
])("a first prompt with %s text pins the Backing model, and nothing is asked", async (_n, text) => {
  const agent = new Agent();
  agent.pick("s", alias);
  const decisions = await agent.run(
    Effect.all([agent.prompt("s", text), agent.prompt("s", "fix the typo")]),
  );
  expect(decisions).toEqual([
    RouteDecision.Fallback({ chosen: sonnet, cause: "NoText" }),
    undefined,
  ]);
  expect(agent.classified).toEqual([]);
  expect(agent.model("s")).toMatchObject({ id: sonnet.id });
});

test("with no Candidate, the Classifier is not asked and the session falls back", async () => {
  const agent = new Agent();
  agent.pick("s", alias);
  agent.pool = [];
  expect(await agent.run(agent.prompt("s"))).toEqual(
    RouteDecision.Fallback({ chosen: sonnet, cause: "NoCandidates" }),
  );
  expect(agent.classified).toEqual([]);
});

test("a Backend whose Families are all left out gives no Candidate to route to", async () => {
  const claude = backend("claude", {
    opus: { enable: false },
    fable: { prose: true },
    haiku: { match: "gpt" },
  });
  const listed = catalog({ claude: ["opus", "fable", "haiku"] });
  const agent = new Agent();
  agent.pick("s", alias);
  agent.pool = bandPool(resolveCandidates([claude], listed)).candidates;
  expect(await agent.run(agent.prompt("s"))).toEqual(
    RouteDecision.Fallback({ chosen: sonnet, cause: "NoCandidates" }),
  );
});

describe("with one Candidate", () => {
  const prompt = async (model: typeof alias, efforts: typeof family.efforts) => {
    const agent = new Agent();
    agent.pick("s", model);
    agent.pool = [{ ...candidate, family: { ...family, efforts } }];
    const decision = await agent.run(agent.prompt("s"));
    return { decision, asked: agent.classified.length };
  };
  const routed = RouteDecision.Routed({ chosen: haiku });

  test.each([
    ["the user chose an Effort", { ...alias, variant: "max" }, ["low", "high"]],
    ["its Family has no Effort but none", alias, ["none"]],
  ] as const)("nothing is asked when %s", async (_name, model, efforts) => {
    expect(await prompt(model, efforts)).toEqual({ decision: routed, asked: 0 });
  });

  test("the Classifier is asked when the Effort is still open", async () => {
    expect(await prompt(alias, ["none", "low"])).toEqual({ decision: routed, asked: 1 });
  });
});

describe("with a Prose Family Candidate", () => {
  const writer = {
    ...candidate,
    family: { ...family, name: "fable", prose: true },
    id: fable.id,
  };

  const prompt = async (deliverable: Deliverable | ClassifierError, documentRoute = fable) => {
    const agent = new Agent();
    agent.pick("s", alias);
    agent.prose = [writer];
    agent.documentRoute = documentRoute;
    let asked = 0;
    agent.classify = Effect.succeed({
      ...routine,
      deliverable: Effect.suspend(() => {
        asked += 1;
        return typeof deliverable === "string"
          ? Effect.succeed({ choice: deliverable, index: 0, ms: 1 })
          : Effect.fail(deliverable);
      }),
    });
    return { agent, decision: await agent.run(agent.prompt("s")), asked };
  };

  test.each([
    ["document", fable],
    ["change", haiku],
    ["answer", haiku],
  ] as const)("a %s is routed to %o", async (deliverable, chosen) => {
    const { decision, asked } = await prompt(deliverable);
    expect(decision).toEqual(RouteDecision.Routed({ chosen }));
    expect(asked).toBe(1);
  });

  test("a failed Deliverable question keeps the Band's pick, and the log says why", async () => {
    const { agent, decision } = await prompt(new ClassifierTimeout({ message: "5000 ms passed" }));
    expect(decision).toEqual(RouteDecision.Routed({ chosen: haiku }));
    expect(agent.logs).toEqual([expect.stringContaining("ClassifierTimeout")]);
  });

  test("the Deliverable is not asked when both picks are the same model", async () => {
    const same = { ...haiku, family: "fable" };
    const { decision, asked } = await prompt("document", same);
    expect(decision).toEqual(RouteDecision.Routed({ chosen: haiku }));
    expect(asked).toBe(0);
  });

  test.each([
    ["provider", { ...haiku, providerID: "other-agent" }],
    ["variant", { ...haiku, variant: "medium" }],
  ])("the Deliverable is asked when the picks differ only in %s", async (_name, other) => {
    const { decision, asked } = await prompt("document", other);
    expect(decision).toEqual(RouteDecision.Routed({ chosen: other }));
    expect(asked).toBe(1);
  });

  test("one Band Candidate with a settled Effort is still asked about", async () => {
    const agent = new Agent();
    agent.pick("s", { ...alias, variant: "max" });
    agent.pool = [candidate];
    agent.prose = [writer];
    agent.classify = Effect.succeed({
      ...routine,
      deliverable: Effect.succeed({ choice: "document" as const, index: 2, ms: 1 }),
    });
    expect(await agent.run(agent.prompt("s"))).toEqual(RouteDecision.Routed({ chosen: fable }));
    expect(agent.classified).toHaveLength(1);
  });

  test("with no Candidate for Band routing, nothing is asked", async () => {
    const agent = new Agent();
    agent.pick("s", alias);
    agent.pool = [];
    agent.prose = [writer];
    expect(await agent.run(agent.prompt("s"))).toEqual(
      RouteDecision.Fallback({ chosen: sonnet, cause: "NoCandidates" }),
    );
    expect(agent.classified).toEqual([]);
  });
});

describe("a session that already had user prompts", () => {
  test("is not classified when it is switched to the alias, and stays there", async () => {
    const agent = new Agent();
    agent.pick("s", ownModel);
    const decisions = await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s");
        agent.pick("s", alias);
        return [yield* agent.prompt("s"), yield* agent.prompt("s")];
      }),
    );
    // One decision for the session, not one for each later prompt.
    expect(decisions).toEqual([RouteDecision.Skipped({ cause: "UserHistory" }), undefined]);
    expect(agent.classified).toEqual([]);
    expect(agent.model("s")).toEqual(alias);
  });
});

describe("a pinned session", () => {
  test("keeps its Route for later prompts", async () => {
    const agent = new Agent();
    agent.pick("s", alias);
    const later = await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s", "first");
        return yield* agent.prompt("s", "second");
      }),
    );
    expect(later).toBeUndefined();
    expect(agent.classified).toEqual(["first"]);
    expect(agent.switches).toHaveLength(1);
  });

  test("gets its Route back when the alias is picked again", async () => {
    const agent = new Agent();
    agent.pick("s", alias);
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s", "first");
        agent.pick("s", alias);
        yield* agent.prompt("s", "second");
      }),
    );
    expect(agent.classified).toEqual(["first"]);
    expect(agent.model("s")).toMatchObject({ id: haiku.id });
  });

  test("takes an Effort chosen when the alias is picked again, and then keeps it", async () => {
    const agent = new Agent();
    agent.pick("s", alias);
    const route = () => agent.model("s");
    const seen = await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s", "first");
        agent.pick("s", { ...alias, variant: "max" });
        yield* agent.prompt("s", "second");
        const chosen = route();
        agent.pick("s", alias);
        yield* agent.prompt("s", "third");
        return [chosen, route()];
      }),
    );
    const raised = { providerID: haiku.providerID, id: haiku.id, variant: "max" };
    expect(seen).toEqual([raised, raised]);
    expect(agent.classified).toEqual(["first"]);
  });

  test("is left alone once the user picks another model", async () => {
    const agent = new Agent();
    agent.pick("s", alias);
    await agent.run(
      Effect.gen(function* () {
        yield* agent.prompt("s", "first");
        agent.pick("s", ownModel);
        yield* agent.prompt("s", "second");
      }),
    );
    expect(agent.classified).toEqual(["first"]);
    expect(agent.model("s")).toEqual(ownModel);
  });
});

describe("an Effort chosen on the alias", () => {
  test("is part of the selection", async () => {
    const agent = new Agent();
    agent.pick("s", { ...alias, variant: "max" });
    await agent.run(agent.prompt("s"));
    expect(agent.selections).toEqual([{ band: "routine", explicitEffort: "max" }]);
  });

  test("is kept by a Fallback", async () => {
    const agent = new Agent();
    agent.pick("s", { ...alias, variant: "max" });
    agent.classify = Effect.fail(new ClassifierTimeout({ message: "5000 ms passed" }));
    await agent.run(agent.prompt("s"));
    expect(agent.model("s")).toMatchObject({ id: sonnet.id, variant: "max" });
  });
});

describe("session decisions", () => {
  // Every session gets its decision in order, s1 first. `used` is prompted again before the last one gets one.
  const kept = async (count: number, used?: string) => {
    const agent = new Agent();
    const sessions = Array.from({ length: count }, (_, index) => `s${index + 1}`);
    const last = sessions.at(-1) as string;
    const repick = (sessionID: string) => {
      agent.pick(sessionID, alias);
      return agent.prompt(sessionID);
    };
    return agent.run(
      Effect.gen(function* () {
        for (const session of sessions.slice(0, -1)) yield* repick(session);
        if (used) yield* agent.prompt(used);
        yield* repick(last);
        // A dropped decision shows as a new decision when the session is put back on the alias.
        return { s2: yield* repick("s2"), s1: yield* repick("s1") };
      }),
    );
  };
  const dropped = RouteDecision.Skipped({ cause: "UserHistory" });

  test("256 sessions are all kept", async () => {
    expect(await kept(256)).toEqual({ s1: undefined, s2: undefined });
  });

  test("the 257th drops the least recently used", async () => {
    expect(await kept(257)).toEqual({ s1: dropped, s2: undefined });
  });

  test("a prompt on the pinned Route counts as a use", async () => {
    expect(await kept(257, "s1")).toEqual({ s1: undefined, s2: dropped });
  });
});

describe("while a session is being classified", () => {
  // Starts a first prompt, runs `meanwhile` once the Classifier has been asked, then lets it answer.
  const during = <A>(agent: Agent, meanwhile: () => Effect.Effect<A, HostError, Router>) =>
    agent.run(
      Effect.gen(function* () {
        const asked = yield* Deferred.make<void>();
        const answer = yield* Deferred.make<void>();
        agent.classify = Deferred.succeed(asked, undefined).pipe(
          Effect.andThen(Deferred.await(answer)),
          Effect.as(routine),
        );
        const first = yield* Effect.forkChild(agent.prompt("s", "first"));
        yield* Deferred.await(asked);
        const other = yield* Effect.forkChild(meanwhile());
        yield* Effect.yieldNow;
        yield* Deferred.succeed(answer, undefined);
        return { first: yield* Fiber.join(first), other: yield* Fiber.join(other) };
      }),
    );

  test("a second prompt waits for the same Route", async () => {
    const agent = new Agent();
    agent.pick("s", alias);
    expect(await during(agent, () => agent.prompt("s", "second"))).toEqual({
      first: RouteDecision.Routed({ chosen: haiku }),
      other: undefined,
    });
    expect(agent.classified).toEqual(["first"]);
  });

  test("a model the user picks wins", async () => {
    const agent = new Agent();
    agent.pick("s", alias);
    await during(agent, () => Effect.sync(() => agent.pick("s", ownModel)));
    expect(agent.model("s")).toEqual(ownModel);
  });
});

test("a failed switch is reported, and the next prompt moves the session to its Route", async () => {
  const agent = new Agent();
  agent.pick("s", alias);
  await agent.run(
    Effect.gen(function* () {
      agent.switchFails = true;
      expect(yield* Effect.flip(agent.prompt("s", "first"))).toBeInstanceOf(HostError);
      agent.switchFails = false;
      yield* agent.prompt("s", "second");
    }),
  );
  expect(agent.classified).toEqual(["first"]);
  expect(agent.model("s")).toMatchObject({ id: haiku.id });
});
