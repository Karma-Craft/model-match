import { expect, test } from "bun:test";
import { Effect, Option } from "effect";
import { ClassifierTimeout, type DecisionReport, RouteDecision, Router } from "../src/index.ts";
import { Agent, alias, candidate, fable, haiku } from "./agent.ts";

/** Runs one first prompt, and answers with what was reported and how many switches it came after. */
const report = async (agent: Agent) => {
  const reports: (DecisionReport & { switchesBefore: number })[] = [];
  agent.pick("s", alias);
  await agent.run(
    Router.use((router) =>
      router.route("s", "fix the typo", (made) =>
        Effect.sync(() => reports.push({ ...made, switchesBefore: agent.switches.length })),
      ),
    ),
  );
  return reports;
};

test("a decision is reported before it is applied, with what the Classifier said", async () => {
  const agent = new Agent();
  agent.classify = Effect.succeed({
    band: { choice: "routine", index: 0, shares: [1, 0, 0], confidence: 0.9, ms: 5 },
    deliverable: Effect.die("not asked"),
  });
  const reports = await report(agent);
  expect(reports).toEqual([
    {
      decision: RouteDecision.Routed({ chosen: haiku }),
      questions: [{ question: "difficulty", index: 0, shares: [1, 0, 0], confidence: 0.9, ms: 5 }],
      ms: expect.any(Number),
      switchesBefore: 0,
    },
  ]);
  expect(agent.switches).toHaveLength(1);
});

test("both questions are reported in order, a failed one with only its time", async () => {
  const agent = new Agent();
  agent.prose = [{ ...candidate, id: fable.id }];
  agent.classify = Effect.succeed({
    band: { choice: "routine", index: 0, ms: 5 },
    deliverable: Effect.fail(new ClassifierTimeout({ message: "late" })),
  });
  const [made] = await report(agent);
  expect(made?.questions).toEqual([
    { question: "difficulty", index: 0, ms: 5 },
    { question: "deliverable", ms: expect.any(Number) },
  ]);
});

test("a decision that asked nothing has no questions", async () => {
  const agent = new Agent();
  agent.pool = [];
  const [made] = await report(agent);
  expect(made?.questions).toEqual([]);
});

test("a report that fails does not change the Route", async () => {
  const agent = new Agent();
  agent.pick("s", alias);
  const decision = await agent.run(
    Router.use((router) => router.route("s", "fix the typo", () => Effect.die("disk full"))),
  );
  expect(Option.getOrUndefined(decision)).toEqual(RouteDecision.Routed({ chosen: haiku }));
  expect(agent.switches).toHaveLength(1);
});
