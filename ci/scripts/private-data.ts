// Fails if the tree holds private data: a decision log, its salt, a labels file other than the
// synthetic fixture, or an absolute home-directory path.
import { lstat, readlink } from "node:fs/promises";
import { $ } from "bun";

const fixture = "tools/benchmark_fixtures/labels.jsonl";
// `USER` is the placeholder a redacted path carries, not anyone's home directory.
const homePaths = [
  /(?<![\w.-])(?:(?:\/var)?\/home|(?:\/mnt\/[a-z])?\/Users)\/(?!USER\b)\w/,
  /(?<![\w.-])\/root\/[\w.]/,
  // The same paths with dashes for slashes, as agents name their per-project directories.
  /(?<![\w-])(?:-var|-mnt-[a-z])?-(?:home|Users)-(?!USER\b)\w/,
];

/** A line of a decision log, known by its content so that a renamed log is still caught. */
const isDecision = (line: string) => {
  if (!line.startsWith("{") || !line.includes('"fingerprint"')) return false;
  try {
    const row = JSON.parse(line);
    return typeof row.why === "string" && typeof row.prompt?.fingerprint === "string";
  } catch {
    return false;
  }
};

// Tracked files, and new ones a local run would otherwise miss.
const listed = await $`git ls-files -z --cached --others --exclude-standard`.text();
const problems: string[] = [];

for (const path of listed.split("\0").filter(Boolean)) {
  // Not `Bun.file`, which follows a link and so misses one that dangles here.
  const stats = await lstat(path).catch(() => undefined);
  const link = stats?.isSymbolicLink() ? await readlink(path) : undefined;
  if (link === undefined && !stats?.isFile()) continue;
  // A link is committed as its target's path, so that is its content and another name for it.
  const text = link ?? (await Bun.file(path).text());
  const lines = text.split("\n");
  const names = [path, link ?? path].map((each) => each.slice(each.lastIndexOf("/") + 1));

  // The spec shows an example line, so Markdown is left out.
  const holdsDecisions = !path.endsWith(".md") && lines.some(isDecision);
  if (names.some((name) => name.startsWith("decisions.jsonl")) || holdsDecisions) {
    problems.push(`${path}: a decision log`);
  }
  // A salt is `fingerprint-salt`, or `<log>.salt` beside a moved log: 32 bytes in hex.
  const saltName = (name: string) => name.startsWith("fingerprint-salt") || name.endsWith(".salt");
  if (names.some(saltName) || /^[0-9a-f]{64}\n?$/.test(text)) {
    problems.push(`${path}: a fingerprint salt`);
  }
  const holdsLabels =
    names.some((name) => /label.*\.json/i.test(name)) ||
    (names.some((name) => name.includes(".json")) && /"(difficulty|self_labelled)"\s*:/.test(text));
  if (holdsLabels && path !== fixture) {
    problems.push(`${path}: a labels file other than ${fixture}`);
  }
  // The line only, so that the log does not repeat the path.
  lines.forEach((line, index) => {
    if (homePaths.some((pattern) => pattern.test(line))) {
      problems.push(`${path}:${index + 1}: an absolute home-directory path`);
    }
  });
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
