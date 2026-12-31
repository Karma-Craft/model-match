import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { resolveCandidates } from "../../packages/core/src/index.ts";
import { loadJson } from "../../packages/core/test/config-file.ts";

const root = join(import.meta.dir, "../..");
const read = (path: string) => Bun.file(join(root, path)).text();
const jsonBlocks = async (path: string) =>
  [...(await read(path)).matchAll(/^ *```json\n(.*?)^ *```$/gms)].map(([, block = ""]) => block);

const presets = readdirSync(join(root, "presets"))
  .filter((file) => file.endsWith(".json"))
  .map((file) => basename(file, ".json"));
const preset = async (name: string) => JSON.parse(await read(`presets/${name}.json`));

/** The Candidates of one Backend, by Family, when its provider lists these model IDs. */
const newest = async (name: string, backend: unknown, ids: readonly string[]) => {
  const { config, warnings } = await loadJson({ backends: { [name]: backend } });
  expect(warnings).toEqual([]);
  const models = ids.map((id) => ({ providerID: name, id, variants: [] }));
  const { candidates } = resolveCandidates(config.backends, { models, providerFor: () => name });
  return Object.fromEntries(candidates.map(({ family, id }) => [family.name, id]));
};

/** Real model IDs, with the dated ones that a `\d+` version would rank first. */
const dated = [
  "claude-haiku-4-5",
  "claude-haiku-4-5-20251001",
  "claude-sonnet-4-20250514",
  "claude-sonnet-4-5",
  "claude-sonnet-4-5-20250929",
  "claude-opus-4-20250514",
  "claude-opus-4-1",
  "claude-opus-4-1-20250805",
  "claude-fable-5",
  "claude-fable-5-1",
];
const latest = {
  haiku: "claude-haiku-4-5",
  sonnet: "claude-sonnet-4-5",
  opus: "claude-opus-4-1",
  fable: "claude-fable-5-1",
};

test("there are Presets to check", () => {
  expect(presets).toEqual(expect.arrayContaining(["claude", "mlx"]));
});

test.each(presets)("presets/%s.json is a valid Backend with every Family enabled", async (name) => {
  const { config, warnings } = await loadJson({ backends: { [name]: await preset(name) } });
  expect(warnings).toEqual([]);
  expect(config.backends[0]?.families.filter(({ enable }) => !enable)).toEqual([]);
});

describe("the claude Preset", () => {
  test("ignores date stamps when it picks the newest release", async () => {
    expect(await newest("claude", await preset("claude"), dated)).toEqual(latest);
  });

  test("takes a dated ID when it is the newest, or the only one", async () => {
    const ids = ["claude-haiku-4-5-20251001", "claude-sonnet-4-5", "claude-sonnet-5-20260101"];
    expect(await newest("claude", await preset("claude"), ids)).toEqual({
      haiku: "claude-haiku-4-5-20251001",
      sonnet: "claude-sonnet-5-20260101",
    });
  });

  test("holds the Families of the spec's JSON example", async () => {
    const spec = await read("docs/specs/cross-backend-routing.md");
    const example = spec.match(/^### JSON example\n+```json\n(.*?)^```$/ms)?.[1];
    if (!example) throw new Error("the spec no longer has a JSON example");
    const { families } = JSON.parse(example).backends.claude;
    delete families.opus.enable;
    expect((await preset("claude")).families).toEqual(families);
  });
});

test.each(["README.md", "packages/opencode/README.md"])(
  "the example config of %s ignores date stamps",
  async (path) => {
    const [first] = await jsonBlocks(path);
    const claude = JSON.parse(first ?? "").backends.claude;
    const { fable, ...documented } = latest;
    const found = await newest("claude", claude, dated);
    expect(found).toEqual(
      Object.fromEntries(
        Object.entries(documented).filter(([family]) => family in claude.families),
      ),
    );
  },
);

test("the mlx Preset takes the 4-bit release over a larger quantization", async () => {
  for (const id of [
    "mlx-community/Qwen4-35B-A3B-4bit",
    "mlx-community/Qwen4-35B-A3B-4bit-text",
    "lmstudio-community/Qwen4-35B-A3B-MLX-4bit",
    "unsloth/Qwen4-35B-A3B-MLX-4bit",
  ]) {
    const ids = [id, id.replace("4bit", "8bit")];
    expect(await newest("mlx", await preset("mlx"), ids)).toEqual({ qwen: id });
  }
});

describe.each([
  ["mlx-lm", "mlx"],
  ["unsloth-studio", "unsloth"],
])("the %s recipe", (recipe, name) => {
  test("declares a model that its Backend matches", async () => {
    const blocks = (await jsonBlocks(`docs/recipes/${recipe}.md`)).map((block) =>
      JSON.parse(block),
    );
    const provider = blocks.find((block) => block.providers)?.providers[name];
    const own = blocks.find((block) => block.backends)?.backends[name];
    // A recipe without a Backend of its own sends the reader to the Preset.
    const found = await newest(name, own ?? (await preset(name)), Object.keys(provider.models));
    expect(Object.values(found)).toEqual(Object.keys(provider.models));
  });
});

test("each Preset for a server OpenCode doesn't discover links to its recipe", async () => {
  expect(await read("presets/README.md")).toMatch(
    /\[`mlx\.json`\]\(mlx\.json\).*\/blob\/main\/docs\/recipes\/mlx-lm\.md\)/,
  );
});
