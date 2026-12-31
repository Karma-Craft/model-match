import { describe, expect, test } from "bun:test";
import { cutPrompt } from "../src/index.ts";
import fixture from "./fixtures/prompt-cut.json" with { type: "json" };

type Runs = readonly (readonly [text: string, times: number])[];

const expand = (runs: unknown) =>
  (runs as Runs).map(([text, times]) => text.repeat(times)).join("");

describe("the prompt cut", () => {
  test.each(fixture.cases.map((example) => [example.name, example] as const))(
    "%s",
    (_name, { codePoints, input, expected }) => {
      const prompt = expand(input);
      // The fixture says how long its prompt is, so a wrong expansion can't pass.
      expect([...prompt]).toHaveLength(codePoints);
      expect(cutPrompt(prompt)).toBe(expand(expected));
    },
  );
});
