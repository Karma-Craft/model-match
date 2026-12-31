import { Context, Effect } from "effect";
import type { Candidate } from "../domain/model.ts";

/**
 * Admission: the one place that decides whether a Family may be a Candidate right now. Selection,
 * Divert and Failover all pick from what it lets through. By default it lets every Candidate
 * through, until a Resources reader replaces it.
 */
export const Admission = Context.Reference<
  (candidates: readonly Candidate[]) => Effect.Effect<readonly Candidate[]>
>("@model-match/core/Admission", {
  defaultValue: () => Effect.succeed,
});
