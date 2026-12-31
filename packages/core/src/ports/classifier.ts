import { Context, Data, type Effect } from "effect";
import type { Band } from "../domain/band.ts";
import type { Deliverable } from "../domain/deliverable.ts";

/** No key, no connection, or a reply that is refused before it is read. */
export class ClassifierUnavailable extends Data.TaggedError("ClassifierUnavailable")<{
  readonly message: string;
}> {}

/** The deadline for the whole classification passed. */
export class ClassifierTimeout extends Data.TaggedError("ClassifierTimeout")<{
  readonly message: string;
}> {}

export class ClassifierInvalidAnswer extends Data.TaggedError("ClassifierInvalidAnswer")<{
  readonly message: string;
}> {}

export type ClassifierError = ClassifierUnavailable | ClassifierTimeout | ClassifierInvalidAnswer;

/** The Classifier's answer to one question. What it did not report is absent. */
export interface Answer<Choice> {
  readonly choice: Choice;
  /** The zero-based position of the choice among the options asked. */
  readonly index: number;
  /** The share of each option, in the order they were asked. They need not add up to 1. */
  readonly shares?: readonly number[];
  readonly confidence?: number;
  /** How long the question took, from request to reply. */
  readonly ms: number;
}

/** What the Classifier said about a task. It never names a model. */
export interface Classification {
  readonly band: Answer<Band>;
  /** Asks a second question, in the time the first one left. Run it only if a Route needs it. */
  readonly deliverable: Effect.Effect<Answer<Deliverable>, ClassifierError>;
}

/** The Classifier port: answers questions about a session's first prompt. */
export class Classifier extends Context.Service<
  Classifier,
  {
    readonly classify: (promptText: string) => Effect.Effect<Classification, ClassifierError>;
  }
>()("@model-match/core/Classifier") {}
