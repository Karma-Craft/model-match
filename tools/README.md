# Classifier tools

Tools to measure a Classifier and to check how routed sessions went. They are Python (standard library only) and run on Linux and macOS.

| Tool | What it does |
| --- | --- |
| `build_sample.py` | Picks the prompts to label from a collection of your own prompts. |
| `label_prompts.py` | Labels them by hand, one at a time, as [`labelling-rubric.md`](labelling-rubric.md) defines. |
| `benchmark_runner.py` | Scores a Classifier against the labels. |
| `outcome_join.py` | Joins a decision log to OpenCode's session database, read-only. |

**Real prompts, labels and decision logs never go in this repository.** Keep prompts and labels under `$XDG_DATA_HOME/model-match/` (default `~/.local/share/model-match/`). The only labelled data here is the synthetic `benchmark_fixtures/labels.jsonl`. `ci/scripts/private-data.ts` fails CI on the usual leaks.

These were copied from the first consumer's tree at commit `5ff71437e92ccaadb3cfde788cf9f6e93aec0b69`. Carry over later changes there until that copy is deleted.

## Run the benchmark against a running Classifier

Run this by hand. CI never runs it. Start your Classifier first: model-match does not start it. A `d3=` run without a key stops before it sends anything.

```sh
export DECISION_API_KEY=...   # or pass --api-key-file FILE
python3 tools/benchmark_runner.py \
  --labels "${XDG_DATA_HOME:-$HOME/.local/share}/model-match/labels/labels.jsonl" \
  --questions tools/router-questions.json \
  --classifier d3=http://127.0.0.1:18791 \
  [--model vllm-sr/d3.1-nano] [--seed 0] [--frozen-only] [--format text|json]
```

`--classifier` takes `d3=URL` (loopback only), `fake-position` (always option 1) or `fake-random` (seeded). The runner asks the spec's [Questions](../docs/specs/cross-backend-routing.md#questions) over the [Wire protocol](../docs/specs/cross-backend-routing.md#wire-protocol), with the [Prompt cut](../docs/specs/cross-backend-routing.md#prompt-cut). It uses no proxy, follows no redirect and never prints a prompt.

## Label a set

```sh
data="${XDG_DATA_HOME:-$HOME/.local/share}/model-match"
python3 tools/build_sample.py --prompts "$data/prompts/prompts.clean.jsonl" --out "$data/labels/sample.jsonl" \
  [--count 100] [--seed 0] [--source collected] [--router-cases FILE]
python3 tools/label_prompts.py --sample "$data/labels/sample.jsonl" --out "$data/labels/labels.jsonl"
python3 tools/label_prompts.py --out "$data/labels/labels.jsonl" --status --sample "$data/labels/sample.jsonl"
python3 tools/label_prompts.py --out "$data/labels/labels.jsonl" --validate
python3 tools/label_prompts.py --out "$data/labels/labels.jsonl" --freeze
```

The labelling tool shows no Classifier's answer, model name or Effort, so the labels stay blind. Each answer is flushed to disk before the next prompt, and rerunning the same command resumes. Keys: `1`-`3` answer, `s` skip, `b` undo the last label of this run, `?` rubric, `q` quit.

**It never deletes a saved label**, apart from your own `b`. The only repairs are at the end of a file left by a run killed mid-write: a partial last line is dropped, and a whole record without its newline gets one. Any other damage stops the tool with the line number and leaves the file as it was. One session at a time holds a file (`LABELS.jsonl.lock` stays behind on purpose). Label files are created with mode 0600.

### File formats

A **labelled set** is JSONL with exactly these fields per line:

| Field | Type | Values |
| --- | --- | --- |
| `id` | string | unique within the file |
| `prompt` | string | a first prompt or later message, with secrets, emails and home paths already removed |
| `difficulty` | string | `routine`, `ordinary` or `hard` |
| `deliverable` | bool | `true` for a document written for people |
| `position` | string | `first` or `later` |
| `source` | string | where the prompt came from; no paths |
| `self_labelled` | bool | `true` for labels written earlier, not blind |
| `frozen` | bool | `true` in the frozen evaluation set; never tune wording against these |

A **sample** is the same without `frozen`, and without `difficulty` and `deliverable` unless the record is already labelled (both or neither). Labelled records are copied to the output unasked.

The **collection** that `build_sample.py` reads is JSONL with `text`, `position` and `project` (a directory; only its leaf is kept). The sampler drops prompts that cannot be labelled on their own (over 4,000 characters, shell escapes and slash commands, mostly redacted text, bare continuations, stubs), spreads the draw over projects and kinds of work, and keeps at least 60% `first` prompts. The same collection and `--seed` give one draw order, so a larger `--count` keeps every earlier record and id.

The **question file** is `router-questions.json`: per question an `id`, the label `field` it scores, `ordinal`, `instructions` and 2-8 `options` of `value` and `description`.

## Report

- **exact**: share of records answered as labelled. Errors count as wrong.
- **within one**, **penalty**, **under-routed** (Band only): a weaker level than labelled costs twice the gap, a stronger one the gap, and an error counts as the weakest level.
- **stability**: share with the same answer after the options are reordered. Below 0.9 is `UNSTABLE`.
- **calibration**: accuracy per confidence bin and the expected error, when replies carry `confidence`.
- **speed** and **environment**: median and p95 of the two-question decision, with the load average and a warning when the machine was busy.

Everything but speed and environment is the same for the same input, Classifier and `--seed`.

## Outcome join

```sh
python3 tools/outcome_join.py [--log PATH] [--db PATH]... [--since ISO] [--json] [--no-copy]
python3 tools/outcome_join.py --backward [--db PATH]...
```

It opens the database read-only and, by default, queries a temporary snapshot. Its signals mean something went wrong in a session, not that the model choice was wrong.

Its default `--log` is the plugin's [decision log](../README.md#decision-log): `$XDG_STATE_HOME/model-match/decisions.jsonl`, or `MODELMATCH_DECISION_LOG`. It reads both schema 2 and the schema 1 log of the in-tree router that model-match replaces, whose Failure kinds it renames. Name that older log with `--log`. `--backward` still reads only switches of the in-tree router's `claude-agent` alias, to a Haiku, Sonnet or Opus.

## Tests

```sh
python3 -B -m unittest discover -s tools
```

`nix flake check` runs them (the `tools` check). The prompt cut is tested against `packages/core/test/fixtures/prompt-cut.json`, which the core's client passes too.
