import { join } from "node:path";

/**
 * Builds a plugin into one file. OpenCode gives every plugin its own copy of the external modules
 * and refuses to load a plugin's, so they must stay imports.
 */
const build = async (entry: string, outdir: string, naming: string) => {
  const { outputs } = await Bun.build({
    entrypoints: [join(import.meta.dir, entry)],
    external: [
      "effect",
      "effect/*",
      "@opencode/plugin",
      "@opencode/plugin/*",
      "@opentui/*",
      "solid-js",
      "solid-js/*",
    ],
    target: "node",
    format: "esm",
    outdir,
    naming,
  });
  const [bundle] = outputs;
  if (!bundle) throw new Error("the build made no file");
  return bundle;
};

/** The server plugin, a file for OpenCode's `plugins` directory. */
export const buildPlugin = (outdir: string) => build("src/plugin.ts", outdir, "model-match.js");

/** The TUI plugin. OpenCode's TUI loads a directory, and takes the file of this name in it. */
export const buildTui = (outdir: string) => build("src/tui.ts", outdir, "tui.js");
