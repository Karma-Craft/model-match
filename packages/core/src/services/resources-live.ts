import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { cpus, loadavg } from "node:os";
import { Effect, Layer } from "effect";
import { Resources, type Snapshot } from "../ports/resources.ts";
import { liveReaders, type ResourceReader, type System } from "./resource-readers.ts";

/** The operating system, as Node shows it. No call of it needs root. */
export const nodeSystem: System = {
  platform: process.platform,
  readFile: (path) => readFile(path, "utf8"),
  readDir: (path) => readdir(path),
  run: (file, args) =>
    new Promise((resolve, reject) => {
      execFile(file, [...args], { timeout: 2000 }, (error, stdout) =>
        error ? reject(error) : resolve(stdout),
      );
    }),
  cores: () => cpus().length,
  loadAverage: () => loadavg()[0] ?? 0,
};

/** The Resources port over these readers. Each reading is kept for 1.5 s. */
export const resourcesFrom = (readers: readonly ResourceReader[], system: System) =>
  Layer.effect(
    Resources,
    Effect.gen(function* () {
      const cached = yield* Effect.forEach(readers, (reader) =>
        Effect.cachedWithTTL(
          Effect.tryPromise({ try: () => reader(system), catch: String }).pipe(
            // A reader that fails leaves out only its own Resources.
            Effect.catch((error) =>
              Effect.as(Effect.logWarning(`Cannot read Resources: ${error}`), {}),
            ),
          ),
          "1500 millis",
        ),
      );
      const read = Effect.map(
        Effect.all(cached, { concurrency: "unbounded" }),
        (snapshots): Snapshot => Object.assign({}, ...snapshots),
      );
      return { read };
    }),
  );

/** The Resources of the machine this runs on, for every Agent adapter. */
export const liveResources = resourcesFrom(liveReaders, nodeSystem);
