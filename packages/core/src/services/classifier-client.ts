import { Clock, Effect, Layer } from "effect";
import type { ClassifierConfig } from "../domain/config.ts";
import { cutPrompt } from "../domain/prompt-cut.ts";
import { bandQuestion, deliverableQuestion, type Question } from "../domain/question.ts";
import { Classifier, ClassifierTimeout } from "../ports/classifier.ts";
import { askQuestion } from "./choice-question.ts";
import { classifierKey } from "./classifier-key.ts";
import type { Environment } from "./config-loader.ts";

/** The Classifier as the local service that `config` points at. */
export const classifierClient = (config: ClassifierConfig, env: Environment = process.env) => {
  const { url, model, budgetMs } = config;
  const readKey = classifierKey(config.key, env);
  const timeout = Effect.fail(
    new ClassifierTimeout({ message: `The Classifier took longer than ${budgetMs} ms` }),
  );
  const classify = Effect.fn("Classifier.classify")(function* (promptText: string) {
    // One deadline for both questions: each gets the time that is left.
    const deadline = (yield* Clock.currentTimeMillis) + budgetMs;
    const state = cutPrompt(promptText);
    const ask = Effect.fnUntraced(function* <Choice>(question: Question<Choice>) {
      const left = deadline - (yield* Clock.currentTimeMillis);
      if (left <= 0) return yield* timeout;
      return yield* readKey.pipe(
        Effect.flatMap((key) => askQuestion({ url, model, key }, state, question)),
        Effect.timeoutOrElse({ duration: left, orElse: () => timeout }),
      );
    });
    return { band: yield* ask(bandQuestion), deliverable: ask(deliverableQuestion) };
  });
  return Layer.succeed(Classifier, { classify });
};
