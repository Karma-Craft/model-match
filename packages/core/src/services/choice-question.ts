import * as http from "node:http";
import * as https from "node:https";
import { Clock, Effect, Option, Schema } from "effect";
import type { Question } from "../domain/question.ts";
import {
  type Answer,
  ClassifierInvalidAnswer,
  ClassifierUnavailable,
} from "../ports/classifier.ts";

const maxOptions = 8;
const maxOptionText = 300;
const maxReply = 1024 * 1024;

/**
 * Sends one request, and gives up its connection if it is interrupted. It uses `node:http` because
 * `fetch` follows redirects and obeys proxy settings, and the prompt must stay on this machine.
 */
const post = (url: URL, key: string, body: string) =>
  Effect.callback<string, ClassifierUnavailable>((resume, signal) => {
    const unavailable = (reason: string) =>
      resume(
        Effect.fail(
          new ClassifierUnavailable({ message: `The Classifier at ${url.origin} ${reason}` }),
        ),
      );
    const onError = (error: NodeJS.ErrnoException) =>
      unavailable(`did not reply (${error.code ?? error.name})`);
    const options = {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      // An agent of its own, because the global one can be set to use a proxy.
      agent: false,
      signal,
    } as const;
    const request = url.protocol === "https:" ? https.request : http.request;
    request(url, options, (response) => {
      response.on("error", onError);
      if (response.statusCode !== 200) {
        unavailable(`replied with HTTP ${response.statusCode}`);
        response.destroy();
        return;
      }
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        text += chunk;
        if (text.length > maxReply) {
          unavailable(`sent a reply of more than ${maxReply} characters`);
          response.destroy();
        }
      });
      response.on("end", () => resume(Effect.succeed(text)));
    })
      .on("error", onError)
      .end(body);
  });

const Reply = Schema.Struct({
  model: Schema.String,
  answers: Schema.Struct({
    route: Schema.Struct({
      type: Schema.String,
      choice: Schema.String,
      probabilities: Schema.optionalKey(Schema.Record(Schema.String, Schema.Finite)),
      confidence: Schema.optionalKey(Schema.Finite),
    }),
  }),
});

const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(Reply));

const isShare = (value: number | undefined) => value !== undefined && value >= 0 && value <= 1;

const invalid = (message: string) => Effect.fail(new ClassifierInvalidAnswer({ message }));

/** Checks a reply to a question that was asked with these option ids. */
const readReply = Effect.fnUntraced(function* (
  text: string,
  expectedModel: string,
  ids: readonly string[],
) {
  const reply = decodeReply(text);
  if (Option.isNone(reply)) return yield* invalid("The reply is not JSON of the expected shape");
  const { model, answers } = reply.value;
  if (model !== expectedModel) {
    return yield* invalid(`The reply is from ${model}, not from ${expectedModel}`);
  }
  const { type, choice, probabilities, confidence } = answers.route;
  const index = ids.indexOf(choice);
  if (type !== "choice" || index < 0) {
    return yield* invalid(`The reply does not choose one of ${ids.join(", ")}`);
  }
  if (confidence !== undefined && !isShare(confidence)) {
    return yield* invalid(`The reply's confidence, ${confidence}, is outside 0-1`);
  }
  const reported = confidence === undefined ? { index } : { index, confidence };
  if (probabilities === undefined) return reported;
  const shares = ids.map((id) => probabilities[id]);
  if (Object.keys(probabilities).length !== ids.length || !shares.every(isShare)) {
    return yield* invalid(`The reply does not give each of ${ids.join(", ")} a share in 0-1`);
  }
  return { ...reported, shares: shares as number[] };
});

/** Asks the Classifier one question about a text. */
export const askQuestion = Effect.fnUntraced(function* <Choice>(
  classifier: { readonly url: string; readonly model: string; readonly key: string },
  state: string,
  { instructions, options }: Question<Choice>,
) {
  if (options.length < 2 || options.length > maxOptions) {
    return yield* Effect.die(
      new RangeError(`A question needs 2 to ${maxOptions} options, not ${options.length}`),
    );
  }
  const ids = options.map((_option, index) => `o${index + 1}`);
  // By code point, so that a surrogate pair is never split.
  const texts = options.map(({ text }) => Array.from(text).slice(0, maxOptionText).join(""));
  const criteria = Object.fromEntries(ids.map((id, index) => [id, texts[index]]));
  const body = JSON.stringify({
    model: classifier.model,
    state,
    questions: { route: { type: "choice", instructions, criteria } },
  });
  const started = yield* Clock.currentTimeMillis;
  const text = yield* post(new URL("/v1/systemone", classifier.url), classifier.key, body);
  const ms = (yield* Clock.currentTimeMillis) - started;
  const reported = yield* readReply(text, classifier.model, ids);
  const { choice } = options[reported.index] as { choice: Choice };
  const answer: Answer<Choice> = { choice, ...reported, ms };
  return answer;
});
