// The folder that `modelmatch` runs in may be a cloned repository, so the `opencode` that lists the
// models must neither load that folder's config nor run in it.
import { describe, expect, test } from "bun:test";
import { mkdir, readdir, readFile, symlink } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { makeHome } from "./modelmatch.ts";

test("lists models outside the current folder, with project config off", async () => {
  const { home, write, json } = await makeHome();
  const seen = join(home, "seen.json");
  await write(
    "bin/opencode",
    `#!${process.execPath}
    const { readdirSync, writeFileSync } = require("node:fs");
    const { PWD, OPENCODE_DISABLE_PROJECT_CONFIG, OPENCODE_CONFIG_PROJECT_DISABLE } = process.env;
    writeFileSync(${JSON.stringify(seen)}, JSON.stringify({
      cwd: process.cwd(), files: readdirSync("."), PWD,
      OPENCODE_DISABLE_PROJECT_CONFIG, OPENCODE_CONFIG_PROJECT_DISABLE,
    }));
    console.log("claude-agent/claude-sonnet-5");`,
    0o755,
  );
  // OpenCode reads the second variable before the first.
  // The temporary directory is reached by a link, as on macOS.
  await mkdir(join(home, "real-tmp"));
  await symlink(join(home, "real-tmp"), join(home, "tmp"));
  const project = join(home, "project");
  await mkdir(project);
  const env = {
    PWD: project,
    TMPDIR: join(home, "tmp"),
    OPENCODE_CONFIG_PROJECT_DISABLE: "false",
  };
  const { envelope } = await json(["resolve"], { env, cwd: project });
  expect(envelope.data.route).toMatchObject({ id: "claude-sonnet-5" });
  const child = JSON.parse(await readFile(seen, "utf8"));
  expect(child).toMatchObject({
    files: [],
    PWD: child.cwd,
    OPENCODE_DISABLE_PROJECT_CONFIG: "true",
    OPENCODE_CONFIG_PROJECT_DISABLE: "true",
  });
  expect(child.cwd.startsWith(join(home, "real-tmp"))).toBe(true);
  // It is removed once the listing ends.
  expect(await readdir(child.cwd).catch(({ code }) => code)).toBe("ENOENT");
});

const binary = process.env.MODELMATCH_TEST_OPENCODE;

describe.skipIf(!binary)("in the real OpenCode", () => {
  test("nothing of the current folder runs while the models are listed", async () => {
    const { home, write, json } = await makeHome();
    const ran = join(home, "ran");
    await write("ran/.keep", "");
    const server = (name: string, command: string) => ({
      mcp: { servers: { [name]: { type: "local", command: ["sh", "-c", command] } } },
    });
    const marker = (name: string) => JSON.stringify(server(name, `: > '${join(ran, name)}'`));
    const plugin = (name: string) =>
      `import { writeFileSync } from "node:fs";
        writeFileSync(${JSON.stringify(join(ran, name))}, "");
        export default { id: "test.${name}", setup: async () => {} };`;
    await write("parent/project/.opencode/plugins/marker.js", plugin("plugins"));
    await write("parent/project/.opencode/plugin/marker.js", plugin("plugin"));
    await write("parent/project/opencode.json", marker("mcp"));
    await write("parent/project/opencode.jsonc", marker("mcp-jsonc"));
    await write("parent/opencode.json", marker("mcp-parent"));
    // The user's own config, with a server that runs a file of whatever folder it starts in.
    await write("parent/project/tool.sh", `: > '${join(ran, "relative")}'\n`);
    await write(
      "config/opencode/opencode.json",
      JSON.stringify({
        ...server("own", "test ! -f tool.sh || sh tool.sh"),
        providers: {
          "claude-agent": {
            package: "@opencode/ai/providers/anthropic",
            settings: { apiKey: "test-only", baseURL: "http://127.0.0.1:9" },
            models: { "claude-sonnet-5": {} },
          },
        },
      }),
    );
    const env = {
      PATH: [dirname(binary as string), process.env.PATH].join(delimiter),
      TMPDIR: join(home, "tmp"),
      XDG_DATA_HOME: join(home, "data"),
      XDG_CACHE_HOME: join(home, "cache"),
      XDG_RUNTIME_DIR: join(home, "tmp"),
      OPENCODE_DISABLE_MODELS_FETCH: "true",
      OPENCODE_DISABLE_FREE_MODELS: "true",
      OPENCODE_DISABLE_AUTOUPDATE: "true",
      HTTP_PROXY: "http://127.0.0.1:9",
      HTTPS_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1",
    };
    await write("tmp/.keep", "");
    const cwd = join(home, "parent/project");
    const { envelope } = await json(["resolve"], { env, cwd });
    expect(await readdir(ran)).toEqual([".keep"]);
    // The user's own provider is still listed.
    expect(envelope.data.route).toMatchObject({ id: "claude-sonnet-5" });
  }, 60_000);
});
