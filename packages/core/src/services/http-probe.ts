import * as http from "node:http";
import * as https from "node:https";
import { Effect } from "effect";
import type { ProbeRequest, ProbeResult } from "../ports/host.ts";

/**
 * Runs one Probe, for an Agent adapter's `Host.probe`. It uses `node:http` with its own agents, as
 * `fetch` obeys a proxy in the environment, which would be sent the bearer.
 */
export const httpProbe = ({ url, timeoutMs, bearer }: ProbeRequest): Effect.Effect<ProbeResult> =>
  Effect.tryPromise({
    try: (interrupted) =>
      new Promise<ProbeResult>((resolve, reject) => {
        const target = new URL(url);
        const transport = target.protocol === "https:" ? https : http;
        const late = AbortSignal.timeout(timeoutMs);
        const options = {
          agent: new transport.Agent(),
          headers: bearer === undefined ? {} : { Authorization: `Bearer ${bearer}` },
          signal: AbortSignal.any([interrupted, late]),
        };
        const sent = transport.request(target, options, (response) => {
          const status = response.statusCode ?? 0;
          resolve({ ok: status >= 200 && status < 300, status });
          response.destroy();
        });
        sent.on("error", (error) =>
          reject(late.aborted ? new Error(`no reply within ${timeoutMs} ms`) : error),
        );
        sent.end();
      }),
    catch: (error) => (error instanceof Error ? error.message : String(error)),
  }).pipe(Effect.catch((error) => Effect.succeed({ ok: false, error })));
