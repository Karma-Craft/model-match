import type { Band } from "./band.ts";
import type { Deliverable } from "./deliverable.ts";

/** A question the Classifier answers by choosing one of 2 to 8 options. */
export interface Question<Choice> {
  readonly instructions: string;
  /** In the order they are asked. */
  readonly options: readonly { readonly choice: Choice; readonly text: string }[];
}

// The wording of both questions was measured. Change it only together with a new benchmark run.

export const bandQuestion: Question<Band> = {
  instructions: "How difficult is this task for an experienced software engineer?",
  options: [
    {
      choice: "routine",
      text: "Routine: a lookup, a one-line edit, a commit message, or a short mechanical change",
    },
    {
      choice: "ordinary",
      text: "Ordinary: a normal feature, a fix with a clear cause, or reviewing a diff",
    },
    {
      choice: "hard",
      text: "Hard: a subtle or intermittent bug, a broad migration, or open-ended design work",
    },
  ],
};

export const deliverableQuestion: Question<Deliverable> = {
  instructions: "What will this task produce?",
  options: [
    { choice: "change", text: "A change to source code or configuration files" },
    { choice: "answer", text: "A diagnosis, an explanation, or an answer to a question" },
    {
      choice: "document",
      text: "A document written for people to read, such as a README, guide or announcement",
    },
  ],
};
