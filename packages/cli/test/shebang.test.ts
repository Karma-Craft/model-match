import { expect, test } from "bun:test";
import { join } from "node:path";
import { validateInHostileFolder } from "./hostile.ts";
import { makeHome } from "./modelmatch.ts";

// From a checkout. `ci/scripts/package-smoke.ts` does the same with the installed packages.
test("nothing in the current folder changes what `modelmatch` runs", async () => {
  const { home } = await makeHome(null);
  const main = join(import.meta.dir, "../src/main.ts");
  const run = await validateInHostileFolder(home, main);
  expect(run.ran).toEqual([]);
  expect(run).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(run.stdout)).toMatchObject({ status: "ok", data: { path: run.config } });
});
