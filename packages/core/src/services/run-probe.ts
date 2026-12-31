import { readFile } from "node:fs/promises";
import { validateHeaderValue } from "node:http";
import { Effect } from "effect";
import type { Probe } from "../domain/backend.ts";
import { maskedUrl } from "../domain/probe.ts";
import type { SecretRef } from "../domain/secret-ref.ts";
import type { Host } from "../ports/host.ts";
import type { Environment } from "./config-loader.ts";

/** What one Probe found, as it may be shown: no bearer, and the URL masked. */
export interface ProbeReport {
  readonly url: string;
  readonly ok: boolean;
  readonly status?: number;
  /** Why there was no reply. Set on a failed Probe without a status. */
  readonly error?: string;
}

/**
 * The bearer of a Probe, read each time so that a new one is used. None if it can't be read or
 * sent, which is logged by its source alone.
 */
const bearerOf = (ref: SecretRef, env: Environment) => {
  const source = "env" in ref ? `the environment variable ${ref.env}` : ref.file;
  return Effect.tryPromise(async () => {
    const value = "env" in ref ? (env[ref.env] ?? "") : await readFile(ref.file, "utf8");
    const bearer = value.trim();
    if (bearer === "") throw new Error("empty");
    validateHeaderValue("Authorization", `Bearer ${bearer}`);
    return bearer;
  }).pipe(
    Effect.catch(() =>
      Effect.as(
        Effect.logWarning(`Probing without a bearer: none can be sent from ${source}`),
        undefined,
      ),
    ),
  );
};

/** Runs one Probe through the agent. An agent's error may quote the request, so it is masked. */
export const runProbe = Effect.fnUntraced(function* (
  probe: Probe,
  host: Pick<(typeof Host)["Service"], "probe">,
  env: Environment,
) {
  const { url, timeoutMs } = probe;
  const bearer = probe.bearer && (yield* bearerOf(probe.bearer, env));
  const { ok, status, error } = yield* host.probe({
    url,
    timeoutMs,
    ...(bearer ? { bearer } : {}),
  });
  const shown = maskedUrl(url);
  const said = (error ?? "no reply").replaceAll(url, shown);
  return {
    url: shown,
    ok,
    ...(status === undefined ? {} : { status }),
    ...(ok || status !== undefined
      ? {}
      : { error: bearer ? said.replaceAll(bearer, "***") : said }),
  } satisfies ProbeReport;
});

/** A failed Probe in a few words, for a log or an error message. */
export const describeProbeFailure = ({ url, status, error }: ProbeReport): string =>
  `GET ${url}: ${status === undefined ? (error ?? "no reply") : `status ${status}`}`;
