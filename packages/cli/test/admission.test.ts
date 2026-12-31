import { expect, onTestFinished, test } from "bun:test";
import { join } from "node:path";
import { Admission } from "@model-match/core";
import { Effect } from "effect";
import { backends, resolve } from "../src/commands.ts";
import type { BackendsData, ResolveData } from "../src/envelope.ts";
import { makeHome } from "./modelmatch.ts";

/** Runs a command in this process, with an Admission that rejects the Family `sonnet`. */
const withoutSonnet = async <A, E>(command: (models: string) => Effect.Effect<A, E>) => {
  const { home, modelsFile } = await makeHome();
  const before = process.env.MODELMATCH_CONFIG;
  onTestFinished(() => {
    if (before === undefined) delete process.env.MODELMATCH_CONFIG;
    else process.env.MODELMATCH_CONFIG = before;
  });
  process.env.MODELMATCH_CONFIG = join(home, "config/model-match/config.json");
  return Effect.runPromise(
    command(modelsFile).pipe(
      Effect.provideService(Admission, (candidates) =>
        Effect.succeed(candidates.filter(({ family }) => family.name !== "sonnet")),
      ),
    ),
  );
};

test("resolve shows no Route or Candidate of a Family that Admission rejects", async () => {
  const outcome = await withoutSonnet((models) =>
    resolve({
      models,
      band: "hard",
      deliverable: undefined,
      bias: undefined,
      tier: undefined,
      effort: undefined,
    }),
  );
  const { route, candidates } = outcome.data as ResolveData;
  expect(route?.family).toBeDefined();
  expect(route?.family).not.toBe("sonnet");
  expect(candidates.map(({ family }) => family)).toEqual(["haiku", "qwen"]);
});

test("backends shows no Candidate of a Family that Admission rejects", async () => {
  const outcome = await withoutSonnet((models) => backends({ models }));
  const families = (outcome.data as BackendsData).backends.flatMap((backend) => backend.families);
  const withCandidate = families.filter(({ candidate }) => candidate).map(({ name }) => name);
  expect(withCandidate).toEqual(["haiku", "fable", "qwen"]);
});
