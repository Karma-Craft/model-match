import { Context, Data, type Effect } from "effect";
import type { Band } from "../domain/band.ts";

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

/** What the Classifier said about a task. It never names a model. */
export interface Classification {
  readonly band: Band;
}

/** The Classifier port: answers questions about a session's first prompt. */
export class Classifier extends Context.Service<
  Classifier,
  {
    readonly classify: (promptText: string) => Effect.Effect<Classification, ClassifierError>;
  }
>()("@model-match/core/Classifier") {}
