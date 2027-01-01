// Checks the two ways to install model-match, each in a folder of its own: the tarball of `npm pack`,
// which publishes nothing, and the flake package. Each is imported, runs `modelmatch schema` and,
// where the shell has an OpenCode, is loaded by it. The flake also runs the remaining OpenCode
// Acceptance scenarios. Each `modelmatch` also runs in a folder that tries to take it over.
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { validateInHostileFolder } from "../../packages/cli/test/hostile.ts";

const project = await mkdtemp(join(tmpdir(), "model-match-package-"));
const installed = join(project, "node_modules/model-match");

const testOpenCode = async (folder: string, cases: string, ...args: string[]) => {
  if (!process.env.MODELMATCH_TEST_OPENCODE) return;
  console.log(`Testing ${cases} in OpenCode with ${folder}`);
  await $`bun test ${args}`.env({ ...process.env, MODELMATCH_TEST_PACKAGE: folder });
};

/**
 * Fails unless the package in the project imports, and the CLI of the package in `folder` prints the
 * schema that it ships. Then the OpenCode tests load the package from `folder`.
 */
const check = async (folder: string, bin: string) => {
  const script = `
    const server = await import("model-match");
    const tui = await import("model-match/tui");
    if (server.default.id !== "model-match") throw new Error("no server plugin");
    if (tui.default.id !== "model-match.tui") throw new Error("no TUI plugin");
  `;
  await $`bun --no-install -e ${script}`.cwd(project);
  const { stdout } = await $`${bin} schema --output json`.cwd(project).quiet();
  const envelope = JSON.parse(stdout.toString());
  const schema = await Bun.file(join(folder, "schema.json")).json();
  if (envelope.status !== "ok" || !Bun.deepEquals(envelope.data.configSchema, schema)) {
    throw new Error(`modelmatch schema does not match schema.json of ${folder}`);
  }
  const home = await mkdtemp(join(project, "home-"));
  const run = await validateInHostileFolder(home, bin);
  if (run.ran.length > 0 || run.exitCode !== 0 || !run.stdout.includes(run.config)) {
    throw new Error(`the current folder changed what ${bin} runs: ${JSON.stringify(run)}`);
  }
  if (!(await Bun.file(join(folder, "presets/claude.json")).exists())) {
    throw new Error(`no presets in ${folder}`);
  }
  await testOpenCode(
    folder,
    "scenarios 1–2 and TUI loading",
    "./packages/opencode/test/installed.test.ts",
  );
};

try {
  await $`bun build.ts`;
  await $`npm pack --pack-destination ${project}`;
  await writeFile(join(project, "package.json"), '{ "private": true }\n');
  const [tarball] = new Bun.Glob("*.tgz").scanSync({ cwd: project, absolute: true });
  if (!tarball) throw new Error("npm pack made no tarball");
  // npm also installs the peers, which OpenCode gives its plugins but a plain import needs.
  await $`npm install --ignore-scripts --no-audit --no-fund ${tarball}`.cwd(project);
  await check(installed, join(project, "node_modules/.bin/modelmatch"));

  const flake = (await $`nix build --no-link --print-out-paths .#default`.text()).trim();
  // The store path has no peers beside it, so a copy of it is what imports.
  await rm(installed, { recursive: true });
  await cp(flake, installed, { recursive: true });
  await check(flake, join(flake, "bin/modelmatch"));
  // The installed test already covers scenarios 1 and 2. Run only the numbered cases from these
  // files so the other OpenCode integration tests don't run twice in each CI job.
  await testOpenCode(
    flake,
    "scenarios 3–9",
    "./packages/opencode/test/acceptance.test.ts",
    "./packages/opencode/test/failover.test.ts",
    "./packages/opencode/test/alias-host.test.ts",
    "./packages/opencode/test/local.test.ts",
    "--test-name-pattern",
    String.raw`\b[3-9]\. `,
  );
} finally {
  // The copy of the store path is read-only.
  await $`chmod -R u+w ${project}`;
  await rm(project, { recursive: true, force: true });
}
