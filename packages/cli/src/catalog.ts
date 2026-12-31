import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import type { ListedModel } from "@model-match/core";

/** Reads a listing of one `providerID/modelID` per line, leaving out the Router alias. */
export const parseModels = (listing: string): ListedModel[] =>
  listing.split("\n").flatMap((line) => {
    const [, providerID, id] = /^([^/\s]+)\/(\S+)$/.exec(line.trim()) ?? [];
    return providerID && id && id !== "auto" ? [{ providerID, id, variants: [] }] : [];
  });

/** The listing in a file of `--models`, or on stdin for `-`. */
export const readModels = async (path: string): Promise<ListedModel[]> =>
  parseModels(path === "-" ? await text(process.stdin) : await readFile(path, "utf8"));

/** What OpenCode lists. It only reads: no model is asked for anything. */
export const listModels = (): Promise<ListedModel[]> =>
  new Promise((resolve, reject) => {
    const child = execFile(
      "opencode",
      ["models"],
      { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(parseModels(stdout))),
    );
    child.stdin?.end();
  });
