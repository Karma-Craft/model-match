import { expect, onTestFinished, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPlugin } from "../build.ts";

test("the bundle leaves Effect to OpenCode, and has everything else in it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "model-match-build-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const text = await (await buildPlugin(dir)).text();
  const imports = new Bun.Transpiler({ loader: "js" }).scanImports(text).map(({ path }) => path);
  const others = imports.filter((path) => !isBuiltin(path));
  expect(new Set(others)).toEqual(new Set(["effect"]));
});
