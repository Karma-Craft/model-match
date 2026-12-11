// Scenario driver for the virtual-provider prototype (MIT-142). Run with Bun.
//   bun drive.ts <serverURL> <serverPassword> <runDir> <MM_MODE> <virtualRoute>
// Drives a private OpenCode server through the session API. For each step it records the
// stub-endpoint requests and plugin trace entries that the step produced, then writes result.json.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const [base, pw, RUN, MODE, VROUTE, SESSION_PROVIDER = "model-match", SESSION_MODEL = "auto"] = Bun.argv.slice(2)
const auth = "Basic " + btoa(`opencode:${pw}`)

type Json = Record<string, any>
async function api(method: string, path: string, body?: unknown): Promise<{ status: number; body: Json | string }> {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: auth, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let parsed: Json | string = text
  try {
    parsed = JSON.parse(text)
  } catch {
    /* keep text */
  }
  return { status: res.status, body: parsed }
}

const readLines = (file: string): Json[] =>
  existsSync(file)
    ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : []

const STUB = join(RUN, "stub.jsonl")
const TRACE = join(RUN, "trace.jsonl")

const results: Json[] = []

// No title on purpose: a session without one triggers title generation on its first turn.
async function newSession(_label: string) {
  const r = await api("POST", "/api/session", {
    model: { id: SESSION_MODEL, providerID: SESSION_PROVIDER },
  })
  const id = (r.body as Json).data?.id ?? (r.body as Json).id
  if (!id) throw new Error(`session create failed: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`)
  return id as string
}

async function sessionModel(id: string) {
  const r = await api("GET", `/api/session/${id}`)
  return (r.body as Json).data?.model ?? null
}

async function step(label: string, sessionID: string, kind: string, run: () => Promise<{ status: number; body: Json | string }>) {
  const stubBefore = readLines(STUB).length
  const traceBefore = readLines(TRACE).length
  const before = await sessionModel(sessionID)
  const action = await run()
  // Wait until the agent is idle, then give admitted work a moment to dispatch.
  const waited = await api("POST", `/api/experimental/session/${sessionID}/wait`, {})
  await new Promise((r) => setTimeout(r, 1500))
  const after = await sessionModel(sessionID)
  const messages = await api("GET", `/api/session/${sessionID}/message?limit=50&order=asc`)
  const inbox = await api("GET", `/api/session/${sessionID}/inbox`)
  const stubReqs = readLines(STUB).slice(stubBefore)
  const traceEvs = readLines(TRACE).slice(traceBefore)
  const rec = {
    step: label,
    requestKind: kind,
    sessionModelBefore: before,
    sessionModelAfter: after,
    actionStatus: action.status,
    actionBody: JSON.stringify(action.body).slice(0, 400),
    waitStatus: waited.status,
    stubRequests: stubReqs,
    traceEvents: traceEvs,
    inboxLeft: JSON.stringify((inbox.body as Json).data ?? inbox.body).slice(0, 300),
    messages: JSON.stringify((messages.body as Json).data ?? messages.body).slice(0, 2500),
  }
  results.push(rec)
  console.log(
    `[${label}] action=${action.status} stub=${stubReqs.map((r) => `${r.route}:${r.guess}:${r.model}:${r.status}`).join(", ") || "none"} trace=${traceEvs.map((e) => e.hook + (e.action ? `(${e.action})` : "")).join(", ") || "none"} model=${JSON.stringify(after)}`,
  )
  return rec
}

// 1. Normal prompt on an un-pinned session: title + primary request expected.
{
  const id = await newSession("prompt")
  await step("prompt", id, "primary(+title)", () => api("POST", `/api/session/${id}/prompt`, { text: "hello" }))
}
// 2. Compaction on a never-pinned session. Compaction needs a real turn of history; shell output
//    alone is rejected ("Nothing to compact yet"), so a prompt turn comes first.
{
  const id = await newSession("compact")
  await step("prompt-for-history", id, "primary(+title)", () => api("POST", `/api/session/${id}/prompt`, { text: "hello again" }))
  await step("compact", id, "compaction", () => api("POST", `/api/session/${id}/compact`, {}))
}
// 2b. Shell output alone, then compaction (control: is shell history enough?).
{
  const id = await newSession("compact-shell-only")
  await step("shell-only-history", id, "shell", () => api("POST", `/api/session/${id}/shell`, { command: "echo hi" }))
  await step("compact-after-shell", id, "compaction", () => api("POST", `/api/session/${id}/compact`, {}))
}
// 3. Shell-driven request on its own.
{
  const id = await newSession("shell")
  await step("shell", id, "shell", () => api("POST", `/api/session/${id}/shell`, { command: "echo shell-only" }))
}
// 4. Synthetic message on a never-pinned session (starts the agent loop).
{
  const id = await newSession("synthetic")
  await step("synthetic", id, "synthetic(primary)", () =>
    api("POST", `/api/session/${id}/synthetic`, { text: "Deployment completed" }),
  )
}
// 5. Transient generate on a never-pinned session.
{
  const id = await newSession("generate")
  await step("generate", id, "generate", () => api("POST", `/api/session/${id}/generate`, { prompt: "Say ok" }))
}

writeFileSync(
  join(RUN, "result.json"),
  JSON.stringify({ mode: MODE, virtualRoute: VROUTE, sessionModel: `${SESSION_PROVIDER}/${SESSION_MODEL}`, steps: results }, null, 2),
)
