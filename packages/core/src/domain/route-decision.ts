import { Data } from "effect";
import type { Route } from "./model.ts";

/** Why the Classifier gave no answer. Each is the tag of a `ClassifierError`. */
export type ClassifierFailure =
  | "ClassifierUnavailable"
  | "ClassifierTimeout"
  | "ClassifierInvalidAnswer";

/** `NoText`: the first prompt is blank, such as one of only images. */
export type FallbackCause = ClassifierFailure | "NoCandidates" | "NoText";

export type SkipCause = "UserHistory" | "NoFallbackModel";

/**
 * What the core decided for a session. The tags and causes are the decision log's `why` and
 * `cause`. For `Diverted` and `FailedOver`, `cause` is a Failure kind's name as written in config.
 */
export type RouteDecision = Data.TaggedEnum<{
  Routed: { readonly chosen: Route };
  Fallback: { readonly chosen: Route; readonly cause: FallbackCause };
  Diverted: { readonly chosen: Route; readonly from: Route; readonly cause: string };
  FailedOver: { readonly chosen: Route; readonly from: Route; readonly cause: string };
  Skipped: { readonly cause: SkipCause };
}>;

export const RouteDecision = Data.taggedEnum<RouteDecision>();

/** What one question to the Classifier came to. What it did not report is absent. */
export interface QuestionReading {
  readonly question: "difficulty" | "deliverable";
  /** The zero-based position of the option answered. */
  readonly index?: number;
  /** The share of each option, in the order they were asked. */
  readonly shares?: readonly number[];
  readonly confidence?: number;
  /** How long the question took. */
  readonly ms: number;
}

/** A decision, with how it was made. */
export interface DecisionReport {
  readonly decision: RouteDecision;
  /** One for each question asked, in order. */
  readonly questions: readonly QuestionReading[];
  /** How long the whole decision took. */
  readonly ms: number;
}
