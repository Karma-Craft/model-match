import { Clock, Context, Effect, Layer, Option, Semaphore } from "effect";
import type { Backend } from "../domain/backend.ts";
import {
  classifyFailure,
  type Failover,
  type Failure,
  failureKindsOf,
} from "../domain/failure-kind.ts";
import { downUntil, loginFixed, type Outage } from "../domain/health.ts";
import { Host } from "../ports/host.ts";

/** A failed request, classified. */
export interface Classified {
  readonly kind: string;
  readonly failover: Failover;
  /** The outage this failure belongs to. Absent if its kind leaves the Backend in the pool. */
  readonly outage?: Outage;
}

const make = (backends: readonly Backend[]) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const kinds = new Map(backends.map((b) => [b.name, failureKindsOf(b.failureKinds)]));
    const outages = new Map<string, Outage>();
    const locks = new Map(backends.map((b) => [b.name, Semaphore.makeUnsafe(1)]));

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

    const failed = Effect.fn("Health.failed")(function* (backend: string, failure: Failure) {
      const declared = kinds.get(backend);
      if (!declared) return Option.none<Classified>();
      const { name, down, failover } = classifyFailure(declared, failure);
      const until = downUntil(down, yield* Clock.currentTimeMillis);
      if (Option.isNone(until)) return Option.some<Classified>({ kind: name, failover });
      let outage = Option.getOrUndefined(yield* outageOf(backend));
      if (!outage) {
        const connection = yield* login(backend);
        // Another failure may have taken it Down while the login was read.
        outage = outages.get(backend) ?? { kind: name, until: until.value, connection };
        outages.set(backend, outage);
      }
      // The Down that ends last wins, so that a short one never cuts an auth or quota Down short.
      if (until.value > outage.until) Object.assign(outage, { kind: name, until: until.value });
      return Option.some<Classified>({ kind: name, failover, outage });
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
      if (outage.kind !== "unreachable" && before && loginFixed(before, after)) {
        outages.delete(backend);
      }
    });

    return {
      failed: (backend: string, failure: Failure) =>
        failed(backend, failure).pipe(serialized(backend)),
      outageOf,
      loginChanged: (backend: string) => loginChanged(backend).pipe(serialized(backend)),
    };
  });

/** Which Backends are Down, from the outcomes of requests and from logins. */
export class Health extends Context.Service<Health, Effect.Success<ReturnType<typeof make>>>()(
  "@model-match/core/Health",
) {
  static readonly layer = (backends: readonly Backend[]) => Layer.effect(this, make(backends));
}
