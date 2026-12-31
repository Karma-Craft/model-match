import { readFile } from "node:fs/promises";
import { validateHeaderValue } from "node:http";
import { Effect } from "effect";
import type { SecretRef } from "../domain/secret-ref.ts";
import { ClassifierUnavailable } from "../ports/classifier.ts";
import type { Environment } from "./config-loader.ts";

/**
 * Reads the key once, on the first question. A key that is missing is looked for again, because the
 * Classifier's service may create it later. Errors name the key's source, and never quote the key.
 */
export const classifierKey = (ref: SecretRef, env: Environment) => {
  const source = "env" in ref ? `the environment variable ${ref.env}` : ref.file;
  const read = async (signal: AbortSignal) =>
    ("env" in ref
      ? (env[ref.env] ?? "")
      : await readFile(ref.file, { encoding: "utf8", signal })
    ).trim();
  let known: string | undefined;
  return Effect.gen(function* () {
    if (known !== undefined) return known;
    const key = yield* Effect.tryPromise({
      try: read,
      catch: () =>
        new ClassifierUnavailable({ message: `Cannot read a Classifier key from ${source}` }),
    });
    if (key === "") {
      return yield* new ClassifierUnavailable({
        message: `There is no Classifier key in ${source}`,
      });
    }
    yield* Effect.try({
      try: () => validateHeaderValue("Authorization", key),
      catch: () =>
        new ClassifierUnavailable({
          message: `The Classifier key in ${source} has a character that a header can't hold`,
        }),
    });
    known = key;
    return key;
  });
};
