import { Clock, Context, Effect, Layer, Option, Semaphore } from "effect";
import type { Backend } from "../domain/backend.ts";
import {
  classifyFailure,
  type Failover,
  type Failure,
  failureKindsOf,
  type ResolvedFailureKind,
} from "../domain/failure-kind.ts";
import { downUntil, loginFixed, type Outage } from "../domain/health.ts";
import { probeOf } from "../domain/probe.ts";
import { Host } from "../ports/host.ts";
import type { Environment } from "./config-loader.ts";
import { describeProbeFailure, runProbe } from "./run-probe.ts";

/** How long a Probe's result stands before routing asks again. */
const probeFreshMs = 5000;

/** A failed request, classified. */
export interface Classified {
  readonly kind: string;
  readonly failover: Failover;
  /** The outage this failure belongs to. Absent if its kind leaves the Backend in the pool. */
  readonly outage?: Outage;
}

const make = (backends: readonly Backend[], env: Environment) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const kinds = new Map(backends.map((b) => [b.name, failureKindsOf(b.failureKinds)]));
    const outages = new Map<string, Outage>();
    const locks = new Map(backends.map((b) => [b.name, Semaphore.makeUnsafe(1)]));

    const probes = new Map(
      backends.flatMap((backend) =>
        Option.toArray(
          Option.map(probeOf(backend), (probe) => {
            const config = { ...probe, lock: Semaphore.makeUnsafe(1), at: -Infinity };
            return [backend.name, config] as const;
          }),
        ),
      ),
    );

    /** One at a time per Backend, so that no login change is read halfway into a failure. */
    const serialized =
      (backend: string) =>
      <A, E>(effect: Effect.Effect<A, E>) =>
        locks.get(backend)?.withPermit(effect) ?? effect;

    const login = (backend: string) =>
      host
        .activeConnection(backend)
        .pipe(Effect.catch((error) => Effect.as(Effect.logWarning(error.message), undefined)));

    /** The outage of a Down Backend. The end of its Cooldown Recovers it. */
    const outageOf = (backend: string) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const outage = outages.get(backend);
        if (outage && outage.until <= now) outages.delete(backend);
        return Option.fromUndefinedOr(outages.get(backend));
      });

    /**
     * Leaves an outage with what is still Down of it: the Down that ends last, or nothing. Of two
     * that end together, the one it is already Down with came first and stays.
     */
    const settle = (backend: string, outage: Outage, now: number) => {
      const live = [outage.unreachable, outage.other].flatMap((down) =>
        down && down.until > now ? [down] : [],
      );
      const end = Math.max(...live.map(({ until }) => until));
      const tied = live.filter(({ until }) => until === end);
      const last = tied.find(({ kind }) => kind === outage.kind) ?? tied[0];
      if (last) Object.assign(outage, last);
      else outages.delete(backend);
    };

    const takeDown = Effect.fnUntraced(function* (
      backend: string,
      { name, down, failover }: ResolvedFailureKind,
    ) {
      const until = downUntil(down, yield* Clock.currentTimeMillis);
      if (Option.isNone(until)) return { kind: name, failover } satisfies Classified;
      let outage = Option.getOrUndefined(yield* outageOf(backend));
      if (!outage) {
        const connection = yield* login(backend);
        // Another failure may have taken it Down while the login was read.
        outage = outages.get(backend) ?? { kind: name, until: until.value, connection };
        outages.set(backend, outage);
      }
      // Kept apart, so that releasing one of the two leaves what is left of the other.
      if (name === "unreachable") {
        const end = Math.max(until.value, outage.unreachable?.until ?? 0);
        outage.unreachable = { kind: name, until: end };
      } else if (until.value > (outage.other?.until ?? 0)) {
        outage.other = { kind: name, until: until.value };
      }
      settle(backend, outage, yield* Clock.currentTimeMillis);
      return { kind: name, failover, outage } satisfies Classified;
    });

    const failed = Effect.fn("Health.failed")(function* (backend: string, failure: Failure) {
      const declared = kinds.get(backend);
      if (!declared) return Option.none<Classified>();
      return Option.some<Classified>(yield* takeDown(backend, classifyFailure(declared, failure)));
    });

    /**
     * Probes a Backend whose last result is no longer fresh. A failure is an `unreachable` one,
     * whatever the reply, and a pass Recovers it from that kind only, so nothing else is asked.
     */
    const probe = Effect.fnUntraced(function* (backend: string) {
      const config = probes.get(backend);
      if (!config) return;
      const outage = Option.getOrUndefined(yield* outageOf(backend));
      if (outage && outage.kind !== "unreachable") return;
      if ((yield* Clock.currentTimeMillis) - config.at <= probeFreshMs) return;
      // A request that fails while this Probe is out is the newer news.
      const seen = outage?.unreachable;
      const result = yield* runProbe(config, host, env);
      config.at = yield* Clock.currentTimeMillis;
      if (result.ok) {
        if (seen && outage?.unreachable === seen && outages.get(backend) === outage) {
          delete outage.unreachable;
          settle(backend, outage, config.at);
        }
        return;
      }
      yield* Effect.logWarning(
        `The Probe of Backend ${backend} failed: ${describeProbeFailure(result)}`,
      );
      const unreachable = kinds.get(backend)?.find(({ name }) => name === "unreachable");
      if (unreachable) yield* takeDown(backend, unreachable).pipe(serialized(backend));
    });

    /** The agent's login may have changed, which Recovers a Backend if it was fixed. */
    const loginChanged = Effect.fn("Health.loginChanged")(function* (backend: string) {
      const outage = Option.getOrUndefined(yield* outageOf(backend));
      if (!outage) return;
      const after = yield* login(backend);
      if (after === undefined) return;
      const before = outage.connection;
      outage.connection = after;
      // Only a passing Probe or the end of its Cooldown Recovers a server that can't be reached.
      if (outage.other && before && loginFixed(before, after)) {
        delete outage.other;
        settle(backend, outage, yield* Clock.currentTimeMillis);
      }
    });

    return {
      failed: (backend: string, failure: Failure) =>
        failed(backend, failure).pipe(serialized(backend)),
      outageOf,
      /** Probes those of these Backends that have a Probe, when their state is needed. */
      probe: (names: Iterable<string>) =>
        Effect.forEach(
          new Set(names),
          (name) => probes.get(name)?.lock.withPermit(probe(name)) ?? Effect.void,
          { concurrency: "unbounded", discard: true },
        ),
      loginChanged: (backend: string) => loginChanged(backend).pipe(serialized(backend)),
    };
  });

/** Which Backends are Down, from the outcomes of requests, from Probes and from logins. */
export class Health extends Context.Service<Health, Effect.Success<ReturnType<typeof make>>>()(
  "@model-match/core/Health",
) {
  /** `env` holds the variables that a Probe's bearer may be in. */
  static readonly layer = (backends: readonly Backend[], env: Environment = process.env) =>
    Layer.effect(this, make(backends, env));
}
