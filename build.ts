// Builds the `model-match` package where it stands: `dist/` and `schema.json`, which package.json
// exports. npm pack and the flake package both take what this writes.
import { chmod, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { adapters } from "./packages/cli/src/commands.ts";
import { configJsonSchema } from "./packages/core/src/index.ts";
import { buildPlugin, buildTui } from "./packages/opencode/build.ts";

const dist = join(import.meta.dir, "dist");
await rm(dist, { recursive: true, force: true });
await buildPlugin(dist);
await buildTui(dist);

// The CLI is its own process, so it carries its Effect with it.
await Bun.build({
  entrypoints: [join(import.meta.dir, "packages/cli/src/main.ts")],
  target: "bun",
  format: "esm",
  outdir: dist,
  naming: "modelmatch.js",
});
await chmod(join(dist, "modelmatch.js"), 0o755);

const schema = JSON.stringify(configJsonSchema(adapters), null, 2);
await writeFile(join(import.meta.dir, "schema.json"), `${schema}\n`);
