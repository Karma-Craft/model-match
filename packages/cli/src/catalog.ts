import { type ExecFileException, execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import type { ListedModel } from "@model-match/core";

/** Reads a listing of one `providerID/modelID` per line. */
export const parseModels = (listing: string): ListedModel[] =>
  listing.split("\n").flatMap((line) => {
    const [, providerID, id] = /^([^/\s]+)\/(\S+)$/.exec(line.trim()) ?? [];
    return providerID && id ? [{ providerID, id, variants: [] }] : [];
  });

/** The listing in a file of `--models`, or on stdin for `-`. */
export const readModels = async (path: string): Promise<ListedModel[]> =>
  parseModels(path === "-" ? await text(process.stdin) : await readFile(path, "utf8"));

/** A private server: `opencode models` alone starts the background service and leaves it running. */
const listing = ["models", "--standalone"];
const seconds = 30;

/**
 * Why the listing failed. It quotes none of the child's output or of the error's text, which can
 * hold what the user's config holds.
 */
const failure = ({ code, killed, signal }: ExecFileException) => {
  if (code === "ENOENT") return "not found on the PATH";
  if (typeof code === "string") return `could not run (${code})`;
  if (killed) return `timed out after ${seconds} s`;
  return signal ? `ended by ${signal}` : `exited with code ${code}`;
};

const list = (cwd: string): Promise<ListedModel[]> =>
  new Promise((resolve, reject) => {
    // OpenCode reads the second variable before the first, so an inherited value can't win.
    const env = {
      ...process.env,
      PWD: cwd,
      OPENCODE_DISABLE_PROJECT_CONFIG: "true",
      OPENCODE_CONFIG_PROJECT_DISABLE: "true",
    };
    const child = execFile(
      "opencode",
      listing,
      { cwd, env, timeout: seconds * 1000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        if (!error) return resolve(parseModels(stdout));
        reject(new Error(`\`opencode ${listing.join(" ")}\` failed: ${failure(error)}`));
      },
    );
    child.stdin?.end();
  });

/**
 * What OpenCode lists. It only reads: no model is asked for anything.
 *
 * The current folder may be a cloned repository, so OpenCode runs in an empty one with project
 * config off. Otherwise it would load that folder's plugins and start its MCP servers, and the
 * user's own MCP servers would start in it.
 */
export const listModels = async (): Promise<ListedModel[]> => {
  // The real path, so that `PWD` is what the child sees as its directory.
  const empty = await realpath(await mkdtemp(join(tmpdir(), "model-match-list-")));
  try {
    return await list(empty);
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
};
