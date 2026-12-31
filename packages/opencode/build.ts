import { join } from "node:path";

/**
 * Builds the server plugin into one file. OpenCode gives every plugin its own copy of these
 * modules and refuses to load a plugin's, so they must stay imports.
 */
export const buildPlugin = async (outdir: string) => {
  const { outputs } = await Bun.build({
    entrypoints: [join(import.meta.dir, "src/plugin.ts")],
    external: ["effect", "effect/*", "@opencode/plugin", "@opencode/plugin/*"],
    target: "node",
    format: "esm",
    outdir,
    naming: "model-match.js",
  });
  const [bundle] = outputs;
  if (!bundle) throw new Error("the build made no file");
  return bundle;
};
