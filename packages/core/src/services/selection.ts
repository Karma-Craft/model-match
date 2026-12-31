import { type Array as Arr, Context, type Effect } from "effect";
import type { Band } from "../domain/band.ts";
import type { Effort } from "../domain/effort.ts";
import type { Candidate, Route } from "../domain/model.ts";
import type { HostError } from "../ports/host.ts";

export interface SelectionRequest {
  readonly band: Band;
  /** The Effort the user chose on the Router alias, which replaces the Band's. */
  readonly explicitEffort?: Effort;
}

/** Turns what the Classifier said into a Route. */
export class Selection extends Context.Service<
  Selection,
  {
    /** The Candidates that Band routing may pick from right now. */
    readonly pool: Effect.Effect<readonly Candidate[], HostError>;
    /** Total: a pool with any Candidate always yields a Route. */
    readonly select: (
      pool: Arr.NonEmptyReadonlyArray<Candidate>,
      request: SelectionRequest,
    ) => Route;
  }
>()("@model-match/core/Selection") {}
