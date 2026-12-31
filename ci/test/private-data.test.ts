import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { $ } from "bun";

const script = join(import.meta.dir, "../scripts/private-data.ts");
const fixture = "tools/benchmark_fixtures/labels.jsonl";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "private-data-"));
  await $`git init --quiet`.cwd(dir);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const check = async (path: string, content: string) => {
  await Bun.write(join(dir, path), content);
  return run();
};

const run = async () => {
  const result = await $`bun ${script}`.cwd(dir).quiet().nothrow();
  return { exitCode: result.exitCode, output: `${result.stderr}` };
};

// Planted text is built here, so that the check does not flag this file.
const path = (...parts: string[]) => ["", ...parts].join("/");
const dashed = (...parts: string[]) => ["", ...parts].join("-");
const label = { id: "x", prompt: "p", difficulty: "hard", self_labelled: true };
const decision = JSON.stringify({
  sessionID: "ses_x",
  prompt: { fingerprint: `sha256:${"0".repeat(32)}`, length: 1 },
  why: "Routed",
});

describe("private-data.ts fails on", () => {
  test.each([
    ["a JSON list of labels", "cases.json", JSON.stringify([label]), "a labels file"],
    ["pretty-printed labels", "cases.json", JSON.stringify([label], null, 2), "a labels file"],
    ["a labels file by name", "my-labels.json", "[]", "a labels file"],
    [
      "another file beside the fixture",
      "tools/benchmark_fixtures/real.jsonl",
      JSON.stringify(label),
      "a labels file",
    ],
    ["a decision log by name", "decisions.jsonl", "", "a decision log"],
    ["a renamed decision log", "old.txt", `torn\n${decision}\n`, "a decision log"],
    ["a moved log's salt", "log.jsonl.salt", "x", "a fingerprint salt"],
    ["a renamed salt", "key", `${"ab".repeat(32)}\n`, "a fingerprint salt"],
  ])("%s", async (_, file, content, problem) => {
    const { exitCode, output } = await check(file, content);
    expect(exitCode).toBe(1);
    expect(output).toContain(`${file}: ${problem}`);
  });

  test.each([
    path("home", "someone", "x"),
    path("Users", "someone", "x"),
    path("root", "x"),
    path("root", ".config"),
    path("var", "home", "someone"),
    path("mnt", "c", "Users", "someone"),
    `file://${path("home", "someone")}`,
    `dir/${dashed("home", "someone", "project")}`,
    dashed("Users", "someone", "project"),
  ])("the home path %s", async (planted) => {
    const { exitCode, output } = await check("note.txt", `ok\nat ${planted} here\n`);
    expect(exitCode).toBe(1);
    expect(output.trim()).toBe("note.txt:2: an absolute home-directory path");
  });

  test.each([
    ["into a home directory", path("home", "someone", "x"), "an absolute home-directory path"],
    ["to a decision log", "../state/decisions.jsonl", "a decision log"],
  ])("a dangling link %s", async (_, target, problem) => {
    await symlink(target, join(dir, "link"));
    const { exitCode, output } = await run();
    expect(exitCode).toBe(1);
    expect(output).toContain(problem);
  });
});

test("private-data.ts passes the fixture, placeholders and look-alikes", async () => {
  await mkdir(join(dir, dirname(fixture)), { recursive: true });
  await Bun.write(join(dir, fixture), `${JSON.stringify(label)}\n`);
  await Bun.write(join(dir, "spec.md"), `\`\`\`json\n${decision}\n\`\`\`\n`);
  const lookAlikes = [
    path("home", "USER", "x"),
    dashed("home", "USER", "x"),
    `https://example.com${path("root", "x")}`,
    `.${path("home", "x")}`,
    "--no-home-manager",
  ];
  expect(await check("note.txt", lookAlikes.join("\n"))).toEqual({ exitCode: 0, output: "" });
});
