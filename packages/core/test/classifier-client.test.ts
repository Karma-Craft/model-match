import { describe, expect, onTestFinished, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { inspect } from "node:util";
import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import {
  type Classification,
  Classifier,
  type ClassifierConfig,
  classifierClient,
} from "../src/index.ts";
import { makeHome, write } from "./config-file.ts";
import { type ClassifierRequest, model, reply, send, startClassifier } from "./fake-classifier.ts";

const env = { CLASSIFIER_KEY: "test-key", EMPTY_KEY: " ", BROKEN_KEY: "one\ntwo" };

const client = (url: string, config: Partial<ClassifierConfig> = {}) =>
  classifierClient({ url, model, key: { env: "CLASSIFIER_KEY" }, budgetMs: 5000, ...config }, env);

/** Asks both questions. */
const askBoth = (prompt: string) =>
  Effect.gen(function* () {
    const classification: Classification = yield* Classifier.use((it) => it.classify(prompt));
    return { band: classification.band, deliverable: yield* classification.deliverable };
  });

describe("the questions", () => {
  test("are sent one per request, as the spec words them", async () => {
    const classifier = await startClassifier();
    await Effect.runPromise(askBoth("fix the typo").pipe(Effect.provide(client(classifier.url))));
    expect(classifier.requests.map(({ body }) => body)).toEqual([
      {
        model: "vllm-sr/d3.1-nano",
        state: "fix the typo",
        questions: {
          route: {
            type: "choice",
            instructions: "How difficult is this task for an experienced software engineer?",
            criteria: {
              o1: "Routine: a lookup, a one-line edit, a commit message, or a short mechanical change",
              o2: "Ordinary: a normal feature, a fix with a clear cause, or reviewing a diff",
              o3: "Hard: a subtle or intermittent bug, a broad migration, or open-ended design work",
            },
          },
        },
      },
      {
        model: "vllm-sr/d3.1-nano",
        state: "fix the typo",
        questions: {
          route: {
            type: "choice",
            instructions: "What will this task produce?",
            criteria: {
              o1: "A change to source code or configuration files",
              o2: "A diagnosis, an explanation, or an answer to a question",
              o3: "A document written for people to read, such as a README, guide or announcement",
            },
          },
        },
      },
    ]);
    for (const { method, path, headers } of classifier.requests) {
      expect([method, path]).toEqual(["POST", "/v1/systemone"]);
      expect(headers["content-type"]).toBe("application/json");
      expect(headers.authorization).toBe("Bearer test-key");
    }
  });

  test("the Deliverable is asked only when it is wanted", async () => {
    const classifier = await startClassifier();
    await Effect.runPromise(
      Classifier.use((it) => it.classify("fix the typo")).pipe(
        Effect.provide(client(classifier.url)),
      ),
    );
    expect(classifier.requests).toHaveLength(1);
  });

  test("both get the same cut of a long prompt", async () => {
    const classifier = await startClassifier();
    const prompt = `${"a".repeat(600)}x${"b".repeat(400)}`;
    await Effect.runPromise(askBoth(prompt).pipe(Effect.provide(client(classifier.url))));
    const cut = `${"a".repeat(600)}\n…\n${"b".repeat(400)}`;
    expect(classifier.requests.map(({ body }) => (body as { state: string }).state)).toEqual([
      cut,
      cut,
    ]);
  });
});

describe("the answers", () => {
  test.each([
    ["o1", "routine", "change"],
    ["o2", "ordinary", "answer"],
    ["o3", "hard", "document"],
  ] as const)("%s is the Band %s and the Deliverable %s", async (choice, band, deliverable) => {
    const classifier = await startClassifier(send(reply({ choice })));
    const answers = await Effect.runPromise(
      askBoth("fix the typo").pipe(Effect.provide(client(classifier.url))),
    );
    expect(answers.band.choice).toBe(band);
    expect(answers.deliverable.choice).toBe(deliverable);
  });
});

/** The failure of the Band question. */
const failure = (url: string, config: Partial<ClassifierConfig> = {}) =>
  Classifier.use((it) => it.classify("fix the typo")).pipe(
    Effect.flip,
    Effect.provide(client(url, config)),
    Effect.runPromise,
  );

describe("the key", () => {
  const sentKeys = (requests: readonly ClassifierRequest[]) =>
    requests.map(({ headers }) => headers.authorization);

  test("is read from a file and trimmed", async () => {
    const classifier = await startClassifier();
    const file = await write(join(await makeHome(), "key"), " file-key\n");
    await Effect.runPromise(
      askBoth("fix the typo").pipe(Effect.provide(client(classifier.url, { key: { file } }))),
    );
    expect(sentKeys(classifier.requests)).toEqual(["Bearer file-key", "Bearer file-key"]);
  });

  test("is read once", async () => {
    const classifier = await startClassifier();
    const file = await write(join(await makeHome(), "key"), "first");
    await Effect.gen(function* () {
      yield* askBoth("fix the typo");
      yield* Effect.promise(() => rm(file));
      yield* askBoth("fix the bug");
    }).pipe(Effect.provide(client(classifier.url, { key: { file } })), Effect.runPromise);
    expect(sentKeys(classifier.requests)).toEqual(Array(4).fill("Bearer first"));
  });

  test("is looked for again while it is missing", async () => {
    const classifier = await startClassifier();
    const file = join(await makeHome(), "key");
    await Effect.gen(function* () {
      yield* Effect.flip(askBoth("fix the typo"));
      yield* Effect.promise(() => write(file, "late"));
      yield* askBoth("fix the bug");
    }).pipe(Effect.provide(client(classifier.url, { key: { file } })), Effect.runPromise);
    expect(sentKeys(classifier.requests)).toEqual(["Bearer late", "Bearer late"]);
  });

  test("makes the Classifier unavailable if it is missing or empty", async () => {
    const classifier = await startClassifier();
    const home = await makeHome();
    const empty = await write(join(home, "empty"), " \n");
    const missing = join(home, "missing");
    for (const [key, source] of [
      [{ file: missing }, missing],
      [{ file: empty }, empty],
      [{ file: home }, home],
      [{ env: "UNSET_KEY" }, "UNSET_KEY"],
      [{ env: "EMPTY_KEY" }, "EMPTY_KEY"],
    ] as const) {
      const error = await failure(classifier.url, { key });
      expect(error._tag).toBe("ClassifierUnavailable");
      expect(error.message).toContain(source);
    }
    expect(classifier.requests).toEqual([]);
  });

  test("is never in an error, even if it can't be sent", async () => {
    const classifier = await startClassifier();
    const error = await failure(classifier.url, { key: { env: "BROKEN_KEY" } });
    expect(error._tag).toBe("ClassifierUnavailable");
    expect(error.message).toContain("BROKEN_KEY");
    expect(`${inspect(error, { depth: null })}${error.stack}`).not.toContain("two");
    expect(classifier.requests).toEqual([]);
  });
});

describe("a reply's shares and confidence", () => {
  const answered = async (route: object) => {
    const classifier = await startClassifier(send(reply(route)));
    const { band } = await Effect.runPromise(
      askBoth("fix the typo").pipe(Effect.provide(client(classifier.url))),
    );
    const { ms, ...reported } = band;
    expect(ms).toBeGreaterThanOrEqual(0);
    return reported;
  };

  test("are returned, the shares in the order the options were asked", async () => {
    const probabilities = { o3: 0.11, o1: 0.08, o2: 0.81 };
    expect(await answered({ choice: "o2", probabilities, confidence: 0.7 })).toStrictEqual({
      choice: "ordinary",
      index: 1,
      shares: [0.08, 0.81, 0.11],
      confidence: 0.7,
    });
  });

  test("are absent if they are not reported", async () => {
    // toStrictEqual tells an absent key from one that holds undefined.
    expect(await answered({ choice: "o1" })).toStrictEqual({ choice: "routine", index: 0 });
    expect(await answered({ choice: "o1", confidence: 0 })).toStrictEqual({
      choice: "routine",
      index: 0,
      confidence: 0,
    });
    const probabilities = { o1: 1, o2: 0, o3: 0 };
    expect(await answered({ choice: "o1", probabilities })).toStrictEqual({
      choice: "routine",
      index: 0,
      shares: [1, 0, 0],
    });
  });

  test("need not add up to 1, and unknown fields are ignored", async () => {
    const probabilities = { o1: 0.9, o2: 0.9, o3: 0.9 };
    expect(await answered({ choice: "o3", probabilities, note: null })).toStrictEqual({
      choice: "hard",
      index: 2,
      shares: [0.9, 0.9, 0.9],
    });
  });
});

describe("an invalid answer", () => {
  const route = (fields: string) =>
    `{"model":"${model}","answers":{"route":{"type":"choice","choice":"o1",${fields}}}}`;

  test.each([
    ["not JSON", "o1"],
    ["empty", ""],
    ["not an object", "null"],
    ["without a model", '{"answers":{"route":{"type":"choice","choice":"o1"}}}'],
    ["without answers", `{"model":"${model}"}`],
    ["without the route answer", `{"model":"${model}","answers":{}}`],
    ["without a type", `{"model":"${model}","answers":{"route":{"choice":"o1"}}}`],
    ["without a choice", reply({})],
    ["of another type", reply({ type: "text", choice: "o1" })],
    ["with a choice that was not asked", reply({ choice: "o4" })],
    ["with an option's text as the choice", reply({ choice: "routine" })],
    ["with a confidence that is not finite", route('"confidence":1e999')],
    ["with a confidence that is null", route('"confidence":null')],
    ["with a confidence that is not a number", route('"confidence":"0.5"')],
    ["with a confidence above 1", route('"confidence":1.01')],
    ["with a confidence below 0", route('"confidence":-0.01')],
    ["with null shares", route('"probabilities":null')],
    ["with no shares", route('"probabilities":{}')],
    ["with a share missing", route('"probabilities":{"o1":0.5,"o2":0.5}')],
    ["with another option's share", route('"probabilities":{"o1":0,"o2":0,"o3":0,"o4":1}')],
    ["with another key among the shares", route('"probabilities":{"o1":0,"o2":0,"o4":1}')],
    ["with a __proto__ share", route('"probabilities":{"o1":0,"o2":0,"o3":0,"__proto__":1}')],
    ["with a share that is not finite", route('"probabilities":{"o1":1e999,"o2":0,"o3":0}')],
    ["with a share that is not a number", route('"probabilities":{"o1":"1","o2":0,"o3":0}')],
    ["with a share above 1", route('"probabilities":{"o1":1.01,"o2":0,"o3":0}')],
    ["with a share below 0", route('"probabilities":{"o1":-0.01,"o2":0,"o3":0}')],
  ])("is a reply %s", async (_name, body) => {
    const classifier = await startClassifier(send(body));
    expect((await failure(classifier.url))._tag).toBe("ClassifierInvalidAnswer");
  });

  test("is a reply from another model, which is checked before the answer", async () => {
    const answer = { type: "text", choice: "o9", confidence: 2 };
    const classifier = await startClassifier(
      send(JSON.stringify({ model: "other/model", answers: { route: answer } })),
    );
    const error = await failure(classifier.url);
    expect(error._tag).toBe("ClassifierInvalidAnswer");
    expect(error.message).toContain("other/model");
  });
});

describe("the Classifier is unavailable", () => {
  test.each([201, 204, 302, 400, 401, 500, 503])("if the status is %i", async (status) => {
    const classifier = await startClassifier(send(reply({ choice: "o1" }), status));
    const error = await failure(classifier.url);
    expect(error._tag).toBe("ClassifierUnavailable");
    expect(error.message).toContain(String(status));
  });

  test("if it redirects, and the prompt is not sent on", async () => {
    const other = await startClassifier();
    const classifier = await startClassifier((response) => {
      response.writeHead(307, { Location: `${other.url}/v1/systemone` }).end();
    });
    expect((await failure(classifier.url))._tag).toBe("ClassifierUnavailable");
    expect(other.requests).toEqual([]);
  });

  test("if the connection is refused", async () => {
    // Port 1 is privileged, and nothing listens there.
    const error = await failure("http://127.0.0.1:1");
    expect(error._tag).toBe("ClassifierUnavailable");
    expect(error.message).toContain("ECONNREFUSED");
  });

  test("if it speaks no TLS at an https origin", async () => {
    const { url } = await startClassifier();
    const error = await failure(url.replace("http:", "https:"));
    expect(error._tag).toBe("ClassifierUnavailable");
  });

  test("if the connection breaks before the reply", async () => {
    const classifier = await startClassifier((response) => response.destroy());
    expect((await failure(classifier.url))._tag).toBe("ClassifierUnavailable");
  });

  test("if the connection breaks inside the reply", async () => {
    const classifier = await startClassifier((response) => {
      response.writeHead(200, { "Content-Length": "1000" });
      response.write('{"model":', () => response.destroy());
    });
    expect((await failure(classifier.url))._tag).toBe("ClassifierUnavailable");
  });

  // Pads a valid reply with spaces, which JSON allows.
  const padded = (characters: number) => reply({ choice: "o1" }).padEnd(characters, " ");

  test("if the reply is over 1 MiB", async () => {
    const classifier = await startClassifier(send(padded(1_048_577)));
    expect((await failure(classifier.url))._tag).toBe("ClassifierUnavailable");
  });

  test("but not if the reply is exactly 1 MiB", async () => {
    const classifier = await startClassifier(send(padded(1_048_576)));
    const { band } = await Effect.runPromise(
      askBoth("fix the typo").pipe(Effect.provide(client(classifier.url))),
    );
    expect(band.choice).toBe("routine");
  });

  test("and a proxy in the environment is never asked", async () => {
    const proxy = await startClassifier();
    const names = ["HTTP_PROXY", "http_proxy"] as const;
    const before = names.map((name) => [name, process.env[name]] as const);
    onTestFinished(() => {
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });
    for (const name of names) process.env[name] = proxy.url;
    expect((await failure("http://127.0.0.1:1"))._tag).toBe("ClassifierUnavailable");
    expect(proxy.requests).toEqual([]);
  });
});

describe("the deadline", () => {
  /** A Classifier that answers only when it is told to. */
  const startSlow = async () => {
    const asked: ((body?: string) => void)[] = [];
    const waiting: (() => void)[] = [];
    let closed = 0;
    const classifier = await startClassifier((response) => {
      response.on("close", () => {
        closed += 1;
        for (const wake of waiting.splice(0)) wake();
      });
      asked.push(() => response.end(reply({ choice: "o1" })));
      for (const wake of waiting.splice(0)) wake();
    });
    const until = async (done: () => boolean) => {
      while (!done()) await new Promise<void>((resolve) => waiting.push(resolve));
    };
    return {
      url: classifier.url,
      requests: classifier.requests,
      /** Waits for the nth question. */
      question: (count: number) => Effect.promise(() => until(() => asked.length >= count)),
      answer: (count: number) => Effect.sync(() => asked[count - 1]?.()),
      closed: (count: number) => Effect.promise(() => until(() => closed >= count)),
    };
  };

  /** Runs a test on a clock that moves only when the test moves it. */
  const run = <A, E>(url: string, effect: Effect.Effect<A, E, Classifier>) =>
    Effect.runPromise(effect.pipe(Effect.provide(Layer.mergeAll(client(url), TestClock.layer()))));

  const classify = Classifier.use((it) => it.classify("fix the typo"));

  test("ends the Band question after budgetMs, and drops the request", async () => {
    const classifier = await startSlow();
    const error = await run(
      classifier.url,
      Effect.gen(function* () {
        const band = yield* Effect.forkChild(Effect.flip(classify));
        yield* classifier.question(1);
        yield* TestClock.adjust(4999);
        expect(band.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust(1);
        const error = yield* Fiber.join(band);
        yield* classifier.closed(1);
        return error;
      }),
    );
    expect(error._tag).toBe("ClassifierTimeout");
    expect(error.message).toContain("5000");
  });

  test("leaves the Deliverable question the time that is left", async () => {
    const classifier = await startSlow();
    await run(
      classifier.url,
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(classify);
        yield* classifier.question(1);
        yield* TestClock.adjust(3000);
        yield* classifier.answer(1);
        const { band, deliverable } = yield* Fiber.join(first);
        expect(band.ms).toBe(3000);

        const second = yield* Effect.forkChild(Effect.flip(deliverable));
        yield* classifier.question(2);
        yield* TestClock.adjust(1999);
        expect(second.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust(1);
        expect((yield* Fiber.join(second))._tag).toBe("ClassifierTimeout");
      }),
    );
  });

  test("measures each question's own round trip", async () => {
    const classifier = await startSlow();
    await run(
      classifier.url,
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(classify);
        yield* classifier.question(1);
        yield* TestClock.adjust(1200);
        yield* classifier.answer(1);
        const { deliverable } = yield* Fiber.join(first);
        const second = yield* Effect.forkChild(deliverable);
        yield* classifier.question(2);
        yield* TestClock.adjust(800);
        yield* classifier.answer(2);
        expect(yield* Fiber.join(second)).toEqual({ choice: "change", index: 0, ms: 800 });
      }),
    );
  });

  test("asks nothing once it has passed", async () => {
    const classifier = await startSlow();
    await run(
      classifier.url,
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(classify);
        yield* classifier.question(1);
        yield* classifier.answer(1);
        const { deliverable } = yield* Fiber.join(first);
        yield* TestClock.adjust(5000);
        expect((yield* Effect.flip(deliverable))._tag).toBe("ClassifierTimeout");
      }),
    );
    expect(classifier.requests).toHaveLength(1);
  });

  test("covers a reply that starts but does not end", async () => {
    const classifier = await startClassifier((response) => response.write("{"));
    const error = await failure(classifier.url, { budgetMs: 50 });
    expect(error._tag).toBe("ClassifierTimeout");
  });
});
