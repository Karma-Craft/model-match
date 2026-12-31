// Fails if the tree holds private data: a decision log, its salt, a labels file outside the
// synthetic fixtures, or an absolute home-directory path.
import { $ } from "bun";

const fixtures = "tools/benchmark_fixtures/";
// `USER` is the placeholder a redacted path carries, not anyone's home directory.
const homePath = /(?<![\w.-])\/(home|Users)\/(?!USER\b)\w[\w.-]*/;

// Tracked files, and new ones a local run would otherwise miss.
const listed = await $`git ls-files -z --cached --others --exclude-standard`.text();
const problems: string[] = [];

for (const path of listed.split("\0").filter(Boolean)) {
  const file = Bun.file(path);
  if (!(await file.exists())) continue;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const text = await file.text();

  if (name.startsWith("decisions.jsonl")) problems.push(`${path}: a decision log`);
  if (name.startsWith("fingerprint-salt")) problems.push(`${path}: a fingerprint salt`);
  const holdsLabels =
    /label.*\.jsonl/i.test(name) || /"(difficulty|self_labelled)"\s*:.*\}$/m.test(text);
  if (name.includes(".jsonl") && holdsLabels && !path.startsWith(fixtures)) {
    problems.push(`${path}: a labels file outside ${fixtures}`);
  }
  // The line only, so that the log does not repeat the path.
  text.split("\n").forEach((line, index) => {
    if (homePath.test(line)) problems.push(`${path}:${index + 1}: an absolute home-directory path`);
  });
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
