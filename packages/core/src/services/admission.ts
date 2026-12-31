import { Clock, Context, Duration, Effect, Layer, Option } from "effect";
import { shortfall } from "../domain/admission.ts";
import type { Rejection, Resolution } from "../domain/candidates.ts";
import type { Candidate } from "../domain/model.ts";
import { Resources, type Snapshot } from "../ports/resources.ts";

/** How long after its last completed request a model counts as loaded. */
const residency = Duration.toMillis("10 minutes");

const make = (reserve: Readonly<Record<string, number>>) =>
  Effect.gen(function* () {
    const resources = yield* Resources;
    /** When each model last served a request, by Backend and model ID. */
    const served = new Map<string, number>();
    const key = (backend: string, model: string) => JSON.stringify([backend, model]);

    const admit = Effect.fn("Admission.admit")(function* (candidates: readonly Candidate[]) {
      const now = yield* Clock.currentTimeMillis;
      const resident = ({ backend, id }: Candidate) =>
        now - (served.get(key(backend.name, id)) ?? -Infinity) < residency;
      const checked = new Set(
        candidates.filter(
          (candidate) =>
            Object.keys(candidate.family.requires ?? {}).length > 0 && !resident(candidate),
        ),
      );
      // The machine is only read when there is something to check against it.
      const snapshot: Snapshot = checked.size > 0 ? yield* resources.read : {};
      const admitted: Candidate[] = [];
      const rejected: Rejection[] = [];
      for (const candidate of candidates) {
        const { backend, family } = candidate;
        const missing = checked.has(candidate)
          ? shortfall(family.requires ?? {}, snapshot, reserve)
          : Option.none();
        if (Option.isNone(missing)) admitted.push(candidate);
        else rejected.push({ backend: backend.name, family: family.name, ...missing.value });
      }
      return { candidates: admitted, rejected } satisfies Resolution;
    });

    return {
      admit,
      /** A request of this model succeeded, so it is loaded. */
      completed: (backend: string, model: string) =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          served.set(key(backend, model), now);
        }),
    };
  });

/**
 * Admission: the one place that decides whether a Family may be a Candidate right now. Selection,
 * Divert and Failover all pick from what it lets through.
 */
export class Admission extends Context.Service<
  Admission,
  Effect.Success<ReturnType<typeof make>>
>()("@model-match/core/Admission") {
  /** With what each Resource keeps free for the rest of the machine. */
  static readonly layer = (reserve: Readonly<Record<string, number>>) =>
    Layer.effect(this, make(reserve));
}
