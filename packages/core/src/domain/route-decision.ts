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
