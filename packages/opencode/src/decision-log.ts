import { createHash, randomBytes } from "node:crypto";
import { link, mkdir, open, readFile, readlink, rename, rm, symlink, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { type DecisionReport, modelRef } from "@model-match/core";
import { Effect } from "effect";

type Environment = Readonly<Record<string, string | undefined>>;

/** Where the log and its salt are. */
export const decisionLogFiles = (env: Environment) => {
  const moved = env.MODELMATCH_DECISION_LOG;
  if (moved) {
    const log = resolve(moved);
    return { log, salt: `${log}.salt` };
  }
  // An empty or relative XDG directory counts as unset.
  const state = env.XDG_STATE_HOME;
  const directory = join(
    state && isAbsolute(state) ? state : join(env.HOME || homedir(), ".local/state"),
    "model-match",
  );
  return { log: join(directory, "decisions.jsonl"), salt: join(directory, "fingerprint-salt") };
};

const hasCode = (error: unknown, code: string) =>
  (error as NodeJS.ErrnoException | undefined)?.code === code;

const readSalt = async (path: string) => {
  try {
    return (await readFile(path, "utf8")).trim();
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
};

/** Writes a complete salt, then publishes it or stages it for an empty-file repair. */
const createSalt = async (path: string, repair?: string) => {
  const temporary = `${path}.${process.pid}.${randomBytes(8).toString("hex")}`;
  let staged = false;
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(randomBytes(32).toString("hex"));
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      if (repair) {
        await symlink(basename(temporary), repair);
        staged = true;
      } else {
        await link(temporary, path);
      }
    } catch (error) {
      // Another process published its candidate first.
      if (!hasCode(error, "EEXIST")) throw error;
    }
  } finally {
    if (!staged) await rm(temporary, { force: true });
  }
};

/** Any contender can finish the staged repair, even if the process that staged it exited. */
const repairSalt = async (path: string) => {
  const repair = `${path}.repair`;
  await createSalt(path, repair);
  try {
    const name = await readlink(repair);
    const prefix = `${basename(path)}.`;
    if (!name.startsWith(prefix) || !/^\d+\.[0-9a-f]{16}$/.test(name.slice(prefix.length))) {
      throw new Error(`Invalid staged salt at ${repair}`);
    }
    const candidate = join(dirname(path), name);
    // Check the salt after reading the pointer. A paused contender can only move the
    // uniquely named candidate it saw, never a later one staged after a successful repair.
    if ((await readSalt(path)) === "") await rename(candidate, path);
    else await unlink(candidate);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return;
    throw error;
  }
  // Only the process that consumed this candidate can remove its pointer.
  await rm(repair, { force: true });
};

/** The salt of the fingerprints, made on first use. */
export const fingerprintSalt = async (path: string) => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const salt = await readSalt(path);
    if (salt) return salt;
    if (salt === "") await repairSalt(path);
    else await createSalt(path);
  }
  throw new Error(`Cannot make a salt at ${path}`);
};

const fingerprint = (salt: string, text: string) =>
  `sha256:${createHash("sha256").update(`${salt}\0${text}`, "utf8").digest("hex").slice(0, 32)}`;

/** Appends one line in one write, on a new line if a crash cut the last one short. */
const append = async (path: string, line: string) => {
  const file = await open(path, "a+", 0o600);
  try {
    const { size } = await file.stat();
    const last = Buffer.alloc(1);
    if (size > 0) await file.read(last, 0, 1, size - 1);
    const data = Buffer.from(`${size > 0 && last[0] !== 0x0a ? "\n" : ""}${line}\n`);
    const { bytesWritten } = await file.write(data);
    if (bytesWritten < data.length) throw new Error(`Only part of a line was written to ${path}`);
  } finally {
    await file.close();
  }
};

/** A line of the log. A field that does not apply is left out. */
const lineOf = (
  { decision, questions, ms }: DecisionReport,
  about: {
    readonly at: string;
    readonly sessionID: string;
    readonly classifier: { readonly name: string };
    readonly prompt: {
      readonly fingerprint: string;
      readonly length: number;
      readonly text?: string;
    };
  },
) =>
  JSON.stringify({
    schema: 2,
    ...about,
    questions: questions.map(({ question, index, shares, confidence, ms }) => ({
      question,
      index,
      percentages: shares,
      confidence,
      ms,
    })),
    why: decision._tag,
    cause: "cause" in decision ? decision.cause : undefined,
    chosen: "chosen" in decision ? modelRef(decision.chosen) : undefined,
    from: "from" in decision ? modelRef(decision.from) : undefined,
    ms,
  });

/**
 * The local record of routing decisions. Answers with what the Router is to tell of the decision
 * for one prompt. A line that can't be written is only a warning.
 */
export const decisionLog = (
  options: { readonly classifier: string; readonly promptText: boolean },
  env: Environment = process.env,
) => {
  const files = decisionLogFiles(env);
  const write = async (sessionID: string, text: string, report: DecisionReport) => {
    const at = new Date().toISOString();
    await mkdir(dirname(files.log), { recursive: true, mode: 0o700 });
    const salt = await fingerprintSalt(files.salt);
    const prompt = {
      fingerprint: fingerprint(salt, text),
      length: text.length,
      ...(options.promptText ? { text } : {}),
    };
    const classifier = { name: options.classifier };
    await append(files.log, lineOf(report, { at, sessionID, classifier, prompt }));
  };
  return (sessionID: string, text: string) => (report: DecisionReport) =>
    Effect.tryPromise({
      try: () => write(sessionID, text, report),
      catch: (error) => (error instanceof Error ? error.message : String(error)),
    }).pipe(
      // A file system that hangs must not hold up the prompt.
      Effect.timeout("1 second"),
      Effect.catch((error) =>
        Effect.logWarning(`The decision log write failed or took over 1 s: ${error}`),
      ),
    );
};
