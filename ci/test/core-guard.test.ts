import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

const root = join(import.meta.dir, "../..");

// A copy of the repo's lint and type-check config, so that a test can add a bad file to the core.
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "core-guard-"));
  for (const config of ["biome.json", "tsconfig.base.json", "packages/core/tsconfig.json"]) {
    await cp(join(root, config), join(dir, config));
  }
  await symlink(join(root, "node_modules"), join(dir, "node_modules"));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const lint = async (path: string, source: string) => {
  await Bun.write(join(dir, path), source);
  const result = await $`biome lint --vcs-enabled=false ${path}`.cwd(dir).quiet().nothrow();
  return { exitCode: result.exitCode, output: `${result.stdout}${result.stderr}` };
};

const typecheckCore = async (source: string) => {
  await Bun.write(join(dir, "packages/core/src/example.ts"), source);
  const result = await $`tsc --project packages/core`.cwd(dir).quiet().nothrow();
  return { exitCode: result.exitCode, output: `${result.stdout}${result.stderr}` };
};

describe("lint in packages/core/src", () => {
  const corePath = "packages/core/src/example.ts";

  test.each([
    ["the Bun global", 'export const file = Bun.file("x");\n', "noRestrictedGlobals"],
    ["a bun: import", 'export { Database } from "bun:sqlite";\n', "noRestrictedImports"],
    ["a dynamic bun: import", 'export const db = import("bun:sqlite");\n', "noRestrictedImports"],
    ["a bun import", 'export { file } from "bun";\n', "noRestrictedImports"],
  ])("rejects %s", async (_name, source, rule) => {
    const { exitCode, output } = await lint(corePath, source);
    expect(output).toContain(rule);
    expect(exitCode).not.toBe(0);
  });

  test.each([
    ["an agent's plugin package", 'export type { Plugin } from "@opencode-ai/plugin";\n'],
    ["an agent's SDK", 'export { query } from "@anthropic-ai/claude-agent-sdk";\n'],
    ["an agent named without a scope", 'export const agent = import("opencode-ai");\n'],
    ["an Agent adapter by name", 'export { pluginID } from "@model-match/opencode";\n'],
    ["the OpenCode adapter by path", 'export * from "../../opencode/src/index.ts";\n'],
    ["the CLI by path", 'export * from "../../cli/src/index.ts";\n'],
  ])("rejects %s", async (_name, source) => {
    const { exitCode, output } = await lint(corePath, source);
    expect(output).toContain("The Router core imports no agent package.");
    expect(exitCode).not.toBe(0);
  });

  test.each([
    ["Node", 'export { readFile } from "node:fs/promises";\n'],
    ["Effect", 'export { Effect } from "effect";\n'],
    ["an Effect submodule", 'export { TestClock } from "effect/testing";\n'],
    ["a sibling file", 'export * from "./tier.ts";\n'],
    ["a file in another core directory", 'export * from "../domain/tier.ts";\n'],
  ])("accepts imports from %s", async (_name, source) => {
    expect(await lint(corePath, source)).toMatchObject({ exitCode: 0 });
  });

  test("leaves Bun allowed outside the core", async () => {
    const { exitCode } = await lint("ci/scripts/x.ts", 'export const file = Bun.file("x");\n');
    expect(exitCode).toBe(0);
  });
});

describe("the packages/core type check", () => {
  test("rejects the Bun global", async () => {
    const { exitCode, output } = await typecheckCore('export const file = Bun.file("x");\n');
    expect(output).toContain("'Bun'");
    expect(exitCode).not.toBe(0);
  });

  test("accepts Node APIs", async () => {
    const source = 'export { readFile } from "node:fs/promises";\n';
    expect(await typecheckCore(source)).toEqual({ exitCode: 0, output: "" });
  });
});
