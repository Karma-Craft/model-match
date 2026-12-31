import { expect, test } from "bun:test";
import { join } from "node:path";
import { loadJson } from "../../packages/core/test/config-file.ts";

const specPath = "docs/specs/cross-backend-routing.md";
const spec = await Bun.file(join(import.meta.dir, "../..", specPath)).text();

/** The pattern's one group. Text that was moved or reworded must fail, not skip the check. */
const find = (text: string, pattern: RegExp, what: string) => {
  const found = text.match(pattern)?.[1];
  if (found === undefined) throw new Error(`${specPath} no longer has ${what}. Update this test.`);
  return found;
};

const codeDefaults = async () => (await loadJson({ backends: {} })).config.classifier;

const fields = ["url", "model", "budgetMs"] as const;

test.each(fields)(
  "the spec's config section has the code's default classifier.%s",
  async (field) => {
    const section = find(spec, /^ {2}- `classifier` \(optional\): (.*)$/m, "a `classifier` bullet");
    const pattern = new RegExp(`\`${field}\` \\([^()\`]*default \`?([^\`,)]+)`);
    const documented = find(section, pattern, `a default for classifier.${field}`);
    expect(documented).toBe(String((await codeDefaults())[field]));
  },
);

test.each(fields)("the spec's JSON example has the code's default classifier.%s", async (field) => {
  const example = find(spec, /^### JSON example\n+```json\n(.*?)^```$/ms, "a JSON example");
  expect(JSON.parse(example).classifier[field]).toBe((await codeDefaults())[field]);
});
