import { describe, expect, onTestFinished, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DecisionReport, RouteDecision } from "@model-match/core";
import { Effect, Logger } from "effect";
import { decisionLog, decisionLogFiles, fingerprintSalt } from "../src/decision-log.ts";

const temporary = async () => {
  const dir = await mkdtemp(join(tmpdir(), "model-match-log-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

const route = (id: string) => ({
  backend: "claude",
  family: "haiku",
  providerID: "claude-agent",
  id,
  variant: "low",
});

const routed: DecisionReport = {
  decision: RouteDecision.Routed({ chosen: route("claude-haiku-4-5") }),
  questions: [
    { question: "difficulty", index: 0, shares: [0.8, 0.1, 0.1], confidence: 0.8, ms: 7 },
  ],
  ms: 9,
};

const text = "Fix the typo 🔥";

/** Writes one line, and answers with the warnings. */
const write = async (
  env: Record<string, string>,
  report: DecisionReport = routed,
  promptText = false,
) => {
  const warnings: string[] = [];
  const capture = Logger.make(({ message }) => warnings.push(String(message)));
  const record = decisionLog({ classifier: "d3", promptText }, env);
  await Effect.runPromise(
    record("ses_test", text)(report).pipe(Effect.provide(Logger.layer([capture]))),
  );
  return warnings;
};

const lines = async (path: string) =>
  (await readFile(path, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));

const mode = async (path: string) => (await stat(path)).mode & 0o777;

test("the log is under the state directory, unless it is moved", () => {
  expect(decisionLogFiles({ XDG_STATE_HOME: "/state" })).toEqual({
    log: "/state/model-match/decisions.jsonl",
    salt: "/state/model-match/fingerprint-salt",
  });
  // A relative directory counts as unset.
  expect(decisionLogFiles({ XDG_STATE_HOME: "state", HOME: "/h" }).log).toBe(
    "/h/.local/state/model-match/decisions.jsonl",
  );
  expect(decisionLogFiles({ MODELMATCH_DECISION_LOG: "/a/log", XDG_STATE_HOME: "/state" })).toEqual(
    { log: "/a/log", salt: "/a/log.salt" },
  );
});

describe("a line", () => {
  test("has the fields of schema 2, with a salted fingerprint and no prompt", async () => {
    const state = await temporary();
    expect(await write({ XDG_STATE_HOME: state })).toEqual([]);
    const { log, salt } = decisionLogFiles({ XDG_STATE_HOME: state });
    const saved = await readFile(salt, "utf8");
    expect(saved).toMatch(/^[0-9a-f]{64}$/);
    const digest = createHash("sha256").update(`${saved}\0${text}`).digest("hex").slice(0, 32);
    const [line] = await lines(log);
    expect(line).toEqual({
      schema: 2,
      at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
      sessionID: "ses_test",
      classifier: { name: "d3" },
      prompt: { fingerprint: `sha256:${digest}`, length: text.length },
      questions: [
        { question: "difficulty", index: 0, percentages: [0.8, 0.1, 0.1], confidence: 0.8, ms: 7 },
      ],
      why: "Routed",
      chosen: { providerID: "claude-agent", id: "claude-haiku-4-5", variant: "low" },
      ms: 9,
    });
    expect(await mode(join(state, "model-match"))).toBe(0o700);
    expect(await mode(log)).toBe(0o600);
    expect(await mode(salt)).toBe(0o600);
    expect((await readdir(join(state, "model-match"))).sort()).toEqual([
      "decisions.jsonl",
      "fingerprint-salt",
    ]);
  });

  test("has the prompt only when it is asked for", async () => {
    const env = { MODELMATCH_DECISION_LOG: join(await temporary(), "log") };
    await write(env, routed, true);
    expect((await lines(env.MODELMATCH_DECISION_LOG))[0].prompt.text).toBe(text);
  });

  test("leaves out what does not apply", async () => {
    const env = { MODELMATCH_DECISION_LOG: join(await temporary(), "log") };
    await write(env, {
      decision: RouteDecision.Skipped({ cause: "UserHistory" }),
      questions: [],
      ms: 1,
    });
    await write(env, {
      decision: RouteDecision.Diverted({ chosen: route("b"), from: route("a"), cause: "auth" }),
      questions: [{ question: "difficulty", ms: 3 }],
      ms: 4,
    });
    const [skipped, diverted] = await lines(env.MODELMATCH_DECISION_LOG);
    expect(skipped).toMatchObject({ why: "Skipped", cause: "UserHistory", questions: [] });
    expect(Object.keys(skipped)).not.toContain("chosen");
    expect(diverted).toMatchObject({ why: "Diverted", cause: "auth", from: { id: "a" } });
    expect(diverted.questions).toEqual([{ question: "difficulty", ms: 3 }]);
  });

  test("starts on a new line after a torn one", async () => {
    const env = { MODELMATCH_DECISION_LOG: join(await temporary(), "log") };
    await writeFile(env.MODELMATCH_DECISION_LOG, '{"torn');
    await write(env);
    await write(env);
    const written = (await readFile(env.MODELMATCH_DECISION_LOG, "utf8")).split("\n");
    expect(written).toHaveLength(4);
    expect(written[0]).toBe('{"torn');
    expect(written[3]).toBe("");
  });

  test("that can't be written is only a warning, without the prompt", async () => {
    const env = { MODELMATCH_DECISION_LOG: join(await temporary(), "log") };
    await mkdir(env.MODELMATCH_DECISION_LOG);
    const warnings = await write(env, routed, true);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("The decision log write failed or took over 1 s");
    expect(warnings[0]).not.toContain(text);
  });
});

describe("the salt", () => {
  test("is one for concurrent first starts", async () => {
    const dir = await temporary();
    const path = join(dir, "salt");
    const salts = await Promise.all(Array.from({ length: 20 }, () => fingerprintSalt(path)));
    expect(new Set(salts).size).toBe(1);
    expect(await readdir(dir)).toEqual(["salt"]);
  });

  test("replaces an empty file, and is kept from then on", async () => {
    const path = join(await temporary(), "salt");
    await writeFile(path, "");
    const salt = await fingerprintSalt(path);
    expect(salt).toMatch(/^[0-9a-f]{64}$/);
    expect(await mode(path)).toBe(0o600);
    expect(await fingerprintSalt(path)).toBe(salt);
  });

  test("a concurrent repair keeps the salt another process already used", async () => {
    const dir = await temporary();
    const path = join(dir, "salt");
    await writeFile(path, "");

    const saltFs: { readFile(path: string, encoding: "utf8"): Promise<string> } = fs;
    const realRead = saltFs.readFile;
    const observedEmpty = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const pause = spyOn(saltFs, "readFile").mockImplementationOnce(async (file, encoding) => {
      const empty = await realRead(file, encoding);
      observedEmpty.resolve();
      await resume.promise;
      return empty;
    });
    const slower = fingerprintSalt(path);
    let winner: string;
    try {
      await Promise.race([
        observedEmpty.promise,
        slower.then(() => {
          throw new Error("The repair did not pause after reading the empty salt");
        }),
      ]);
      const faster = Bun.spawnSync([
        process.execPath,
        "-e",
        `import { fingerprintSalt } from ${JSON.stringify(import.meta.resolve("../src/decision-log.ts"))};
         process.stdout.write(await fingerprintSalt(process.argv[1]));`,
        path,
      ]);
      expect(faster.exitCode).toBe(0);
      winner = faster.stdout.toString();
      expect(winner).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      pause.mockRestore();
      resume.resolve();
      await slower;
    }
    expect(await slower).toBe(winner);
    expect(await readFile(path, "utf8")).toBe(winner);
    expect(await readdir(dir)).toEqual(["salt"]);
  });

  test("another start can finish an interrupted repair", async () => {
    const dir = await temporary();
    const path = join(dir, "salt");
    await writeFile(path, "");

    const rename = fs.rename;
    const interrupt = spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === path) throw new Error("interrupted");
      await rename(from, to);
    });
    try {
      await expect(fingerprintSalt(path)).rejects.toThrow("interrupted");
    } finally {
      interrupt.mockRestore();
    }
    expect(await readFile(path, "utf8")).toBe("");
    const recovered = await fingerprintSalt(path);
    expect(recovered).toMatch(/^[0-9a-f]{64}$/);
    expect(await readFile(path, "utf8")).toBe(recovered);
    expect(await readdir(dir)).toEqual(["salt"]);
  });

  test("another process can repair an empty salt after a crash following publish", async () => {
    const dir = await temporary();
    const path = join(dir, "salt");
    await writeFile(path, "");

    const crashed = Bun.spawnSync([
      process.execPath,
      "-e",
      `import { spyOn } from "bun:test";
       import * as fs from "node:fs/promises";
       import { fingerprintSalt } from ${JSON.stringify(import.meta.resolve("../src/decision-log.ts"))};
       const path = process.argv[1];
       const rename = fs.rename;
       spyOn(fs, "rename").mockImplementation(async (from, to) => {
         await rename(from, to);
         if (to === path) process.exit(42);
       });
       await fingerprintSalt(path);`,
      path,
    ]);
    expect(crashed.exitCode).toBe(42);
    const published = await readFile(path, "utf8");
    expect(published).toMatch(/^[0-9a-f]{64}$/);
    expect(await fingerprintSalt(path)).toBe(published);

    await writeFile(path, "");
    const recovered = await fingerprintSalt(path);
    expect(recovered).toMatch(/^[0-9a-f]{64}$/);
    expect(await readFile(path, "utf8")).toBe(recovered);
    expect(await readdir(dir)).toEqual(["salt"]);
  });

  test("late cleanup leaves another process's staged repair intact", async () => {
    const dir = await temporary();
    const path = join(dir, "salt");
    await writeFile(path, "");

    const ready = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const rmdir = fs.rmdir;
    const pause = spyOn(fs, "rmdir").mockImplementationOnce(async (directory) => {
      ready.resolve();
      await resume.promise;
      await rmdir(directory);
    });
    const slower = fingerprintSalt(path);
    let staged: string;
    try {
      await Promise.race([
        ready.promise,
        slower.then(() => {
          throw new Error("The first repair did not pause before cleanup");
        }),
      ]);
      await writeFile(path, "");
      const crashed = Bun.spawnSync([
        process.execPath,
        "-e",
        `import { spyOn } from "bun:test";
         import * as fs from "node:fs/promises";
         import { fingerprintSalt } from ${JSON.stringify(import.meta.resolve("../src/decision-log.ts"))};
         const path = process.argv[1];
         const rename = fs.rename;
         spyOn(fs, "rename").mockImplementation(async (from, to) => {
           if (to === path) {
             const { writeSync } = await import("node:fs");
             writeSync(1, await fs.readFile(from, "utf8"));
             process.exit(42);
           }
           await rename(from, to);
         });
         await fingerprintSalt(path);`,
        path,
      ]);
      expect(crashed.exitCode).toBe(42);
      staged = crashed.stdout.toString();
      expect(staged).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      pause.mockRestore();
      resume.resolve();
      await slower;
    }
    expect(await slower).toBe(staged);
    expect(await readFile(path, "utf8")).toBe(staged);
    expect(await readdir(dir)).toEqual(["salt"]);
  });
});
