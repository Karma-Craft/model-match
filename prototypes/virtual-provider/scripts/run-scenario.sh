#!/usr/bin/env bash
# Run one isolated OpenCode scenario against stub endpoints (MIT-142 prototype).
#
#   MM_WORK=<scratch dir outside the repo> ./run-scenario.sh <name> <MM_MODE> <fake|backend> [KEY=VALUE ...]
#
# Everything OpenCode touches lives under $MM_WORK/runs/<name>: HOME, XDG_CONFIG_HOME, XDG_DATA_HOME,
# XDG_STATE_HOME and XDG_CACHE_HOME are all redirected there. The real ~/.config/opencode and
# ~/.local/share/opencode are never referenced. Extra KEY=VALUE args are passed to OpenCode's env
# (e.g. MM_VIRTUAL_KEY=stub-key, MM_VIRTUAL_API_MODEL=stub-model).
set -euo pipefail

: "${MM_WORK:?set MM_WORK to a scratch directory outside the repo}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
NAME="$1"; MODE="$2"; VROUTE="$3"; shift 3
RUN="$MM_WORK/runs/$NAME"
rm -rf "$RUN"
mkdir -p "$RUN/home" "$RUN/xdg-config/opencode/plugins" "$RUN/xdg-data" "$RUN/xdg-state" "$RUN/xdg-cache"
if [[ " $* " != *" MM_ALIAS_IN_BACKEND=1 "* ]]; then
  cp "$HERE/plugin/model-match.ts" "$RUN/xdg-config/opencode/plugins/model-match.ts"
fi  # alias-in-backend runs config-only: no plugin installed

BUN="$(cat "$MM_WORK/bun-path.txt")"
free_port() { python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()'; }
STUB_PORT="$(free_port)"
SERVE_PORT="$(free_port)"
BACKEND_URL="http://127.0.0.1:$STUB_PORT/backend/v1"
VIRTUAL_URL="http://127.0.0.1:$STUB_PORT/$VROUTE/v1"

# Throwaway OpenCode config: a real-looking Backend provider the re-pin can target.
# MM_ALIAS_IN_BACKEND=1 (check-4 alternative) adds an `auto` alias INSIDE that real provider,
# mapped to the real upstream model ID through `modelID`, and the sessions use it.
ALIAS_MODEL=""
SESSION_PROVIDER=model-match; SESSION_MODEL=auto
if [[ " $* " == *" MM_ALIAS_IN_BACKEND=1 "* ]]; then
  ALIAS_MODEL=',
        "auto": {
          "name": "Auto (alias in real provider)",
          "modelID": "stub-model",
          "capabilities": { "input": ["text"], "output": ["text"], "tools": true },
          "limit": { "context": 8192, "output": 1024 }
        }'
  SESSION_PROVIDER=stub-backend; SESSION_MODEL=auto
fi
cat > "$RUN/xdg-config/opencode/opencode.json" <<JSON
{
  "providers": {
    "stub-backend": {
      "name": "Stub Backend",
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "$BACKEND_URL", "apiKey": "stub-key" },
      "models": {
        "stub-model": {
          "name": "Stub Model",
          "capabilities": { "input": ["text"], "output": ["text"], "tools": true },
          "limit": { "context": 8192, "output": 1024 }
        }$ALIAS_MODEL
      }
    }
  }
}
JSON

# Isolated environment for every OpenCode call in this scenario.
EXTRA=()
for kv in "$@"; do EXTRA+=("$kv"); done
# bash 3.2 (macOS /bin/bash) with set -u: expand an array only when it is set.
ocenv() {
  env -i PATH="$PATH" TERM=dumb \
    HOME="$RUN/home" \
    XDG_CONFIG_HOME="$RUN/xdg-config" XDG_DATA_HOME="$RUN/xdg-data" \
    XDG_STATE_HOME="$RUN/xdg-state" XDG_CACHE_HOME="$RUN/xdg-cache" \
    MM_MODE="$MODE" MM_TRACE="$RUN/trace.jsonl" MM_VIRTUAL_URL="$VIRTUAL_URL" \
    MM_BACKEND_PROVIDER=stub-backend MM_BACKEND_MODEL=stub-model \
    ${EXTRA[@]+"${EXTRA[@]}"} "$@"
}

cleanup() {
  [[ -n "${SERVE_PID:-}" ]] && kill "$SERVE_PID" 2>/dev/null || true
  [[ -n "${STUB_PID:-}" ]] && kill "$STUB_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT

STUB_LOG="$RUN/stub.jsonl" STUB_PORT="$STUB_PORT" "$BUN" "$HERE/stub/stub-server.ts" > "$RUN/stub.out" 2>&1 &
STUB_PID=$!
for _ in $(seq 1 50); do grep -q listening "$RUN/stub.out" 2>/dev/null && break; sleep 0.1; done

# Check 1 helper: list models with a private (--standalone) server, no credential.
if [[ "${MM_LIST_MODELS:-0}" == "1" ]]; then
  ocenv opencode models --standalone > "$RUN/models.txt" 2> "$RUN/models.err" || true
fi

ocenv opencode serve --hostname 127.0.0.1 --port "$SERVE_PORT" > "$RUN/serve.log" 2>&1 &
SERVE_PID=$!
for _ in $(seq 1 150); do grep -q 'server password' "$RUN/serve.log" 2>/dev/null && break; sleep 0.1; done
PW="$(grep -o 'server password [^ ]*' "$RUN/serve.log" | awk '{print $3}')"

"$BUN" "$HERE/scripts/drive.ts" "http://127.0.0.1:$SERVE_PORT" "$PW" "$RUN" "$MODE" "$VROUTE" "$SESSION_PROVIDER" "$SESSION_MODEL"

# Check 1 via the CLI: select the virtual model with a private (--standalone) run, no credential.
if [[ "${MM_RUN_CLI:-0}" == "1" ]]; then
  ocenv opencode run --standalone --archived -m model-match/auto "hello from the cli" > "$RUN/cli.out" 2>&1 || echo "cli exit=$?" >> "$RUN/cli.out"
fi
echo "scenario $NAME done -> $RUN/result.json"
