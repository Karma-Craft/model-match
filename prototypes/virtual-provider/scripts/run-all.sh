#!/usr/bin/env bash
# Run the full MIT-142 scenario matrix in parallel (each scenario is isolated), then copy
# sanitized evidence into ../evidence/. Requires MM_WORK (scratch dir outside the repo) and
# bun-path.txt inside it (the path of a Bun binary, used to run the stub and the driver).
set -euo pipefail
: "${MM_WORK:?set MM_WORK to a scratch directory outside the repo}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
EV="$HERE/evidence"
mkdir -p "$MM_WORK/logs"
cd "$HERE"

S=./scripts/run-scenario.sh
MM_LIST_MODELS=1 MM_RUN_CLI=1 $S norepin-fake norepin fake >"$MM_WORK/logs/norepin-fake.out" 2>&1 &
$S repin-fake repin fake >"$MM_WORK/logs/repin-fake.out" 2>&1 &
$S resolve-cross-fake resolve-cross fake >"$MM_WORK/logs/resolve-cross-fake.out" 2>&1 &
$S backend-nokey norepin backend >"$MM_WORK/logs/backend-nokey.out" 2>&1 &
$S backend-key-autoid norepin backend MM_VIRTUAL_KEY=stub-key >"$MM_WORK/logs/backend-key-autoid.out" 2>&1 &
$S backend-key-realid norepin backend MM_VIRTUAL_KEY=stub-key MM_VIRTUAL_API_MODEL=stub-model >"$MM_WORK/logs/backend-key-realid.out" 2>&1 &
$S alias-in-backend norepin backend MM_ALIAS_IN_BACKEND=1 >"$MM_WORK/logs/alias-in-backend.out" 2>&1 &
wait

# Evidence: only logs and results that contain no server password. Scratch and home paths are redacted.
rm -rf "$EV"
mkdir -p "$EV"
for run in "$MM_WORK"/runs/*/; do
  name="$(basename "$run")"
  mkdir -p "$EV/$name"
  for f in result.json stub.jsonl trace.jsonl models.txt cli.out; do
    [[ -f "$run/$f" ]] || continue
    sed -e "s#$MM_WORK#<scratch>#g" -e "s#$HOME#<home>#g" "$run/$f" > "$EV/$name/$f"
  done
done
echo "evidence written to $EV"
