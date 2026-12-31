import { type Array as Arr, Context, type Effect } from "effect";
import type { Candidate, Route } from "../domain/model.ts";
import type { SelectionRequest } from "../domain/select.ts";
import type { HostError } from "../ports/host.ts";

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
