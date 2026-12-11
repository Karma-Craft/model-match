# Virtual provider prototype (MIT-142)

Throwaway prototype. Not production code. It answers whether an OpenCode provider named
`model-match` with an `auto` model works without a real endpoint, and whether the alias is better
kept inside real providers. Results and the recommendation are in [RESULTS.md](RESULTS.md).

## Layout

- `plugin/model-match.ts`: the prototype plugin. It registers `model-match` with an `auto` model and
  optionally re-pins sessions in a `prompt` hook or a cross-provider `experimental.model.resolve` hook.
  Configured by `MM_*` env vars; every hook call is traced to a JSON-lines file.
- `stub/stub-server.ts`: a Bun stub standing in for OpenAI-compatible endpoints. `/fake/v1` has no
  backend and returns 404. `/backend/v1` checks the bearer key and the upstream model ID, then returns a
  minimal valid chat completion. Every request is logged as one JSON line.
- `scripts/run-scenario.sh`: runs one scenario in a fresh throwaway HOME and XDG tree, starts the stub, starts a
  private `opencode serve`, drives it, and tears down.
- `scripts/drive.ts`: session driver. It runs five sessions (prompt, compaction, shell-only, synthetic,
  generate) and records the stub requests and plugin trace for each step.
- `scripts/run-all.sh`: the full matrix, run in parallel, plus sanitized evidence copied into `evidence/`.
- `evidence/<scenario>/`: `result.json`, `stub.jsonl`, `trace.jsonl`, and for some runs `models.txt`/`cli.out`.

## Running

```sh
MM_WORK=/path/outside/the/repo          # scratch dir; must not be inside the repo
mkdir -p "$MM_WORK" && echo "$(ls -d /nix/store/*-bun-1.4.4/bin/bun | head -1)" > "$MM_WORK/bun-path.txt"
MM_WORK="$MM_WORK" ./scripts/run-all.sh
```

Requirements: OpenCode with `--standalone` and `serve` support (tested with 2.4.4), and a Bun binary.

## Isolation

Each scenario sets `HOME`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME` and `XDG_CACHE_HOME` under
`$MM_WORK/runs/<name>`, and runs OpenCode under `env -i`. `opencode debug paths` confirmed these variables
are honoured. The real `~/.config/opencode` and `~/.local/share/opencode` are never referenced. Stub keys
(`stub-key`) are placeholders, not credentials.
