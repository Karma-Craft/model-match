// Stub OpenAI-compatible server for the virtual-provider prototype (MIT-142).
// Run with Bun: `bun stub-server.ts` (env: STUB_PORT, STUB_LOG, STUB_BACKEND_MODEL, STUB_BACKEND_KEY).
//
// Two routes on one port, chosen by the baseURL OpenCode is configured with:
//   /fake/v1/*    stands in for the virtual model-match endpoint: there is no real backend
//                 behind it, so every request fails with HTTP 404.
//   /backend/v1/* stands in for the Backing model's real endpoint: it requires the bearer key
//                 and the exact upstream model ID, then returns a minimal valid chat completion.
//
// Every request is appended to STUB_LOG as one JSON line. `guess` is a heuristic label only;
// the plugin trace (MM_TRACE) is the ground truth for request kind.

import { appendFileSync } from "node:fs"

const LOG = process.env.STUB_LOG ?? "stub.log.jsonl"
const BACKEND_MODEL = process.env.STUB_BACKEND_MODEL ?? "stub-model"
const BACKEND_KEY = process.env.STUB_BACKEND_KEY ?? "stub-key"

type Msg = { role?: string; content?: unknown }

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (Array.isArray(content))
    return content.map((p) => (typeof p === "object" && p && "text" in p ? String((p as { text: unknown }).text) : "")).join("\n")
  return ""
}

function guessKind(body: { tools?: unknown[]; messages?: Msg[] }): string {
  const msgs = body.messages ?? []
  const all = msgs.map((m) => textOf(m.content)).join("\n").toLowerCase()
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0
  if (!hasTools && /title/.test(all)) return "title?"
  if (/summar/.test(all) && /compact|checkpoint|detailed summary/.test(all)) return "compaction?"
  if (/shell|\bbash\b/.test(all) && !hasTools) return "shell?"
  return hasTools ? "agent-loop?" : "other"
}

function completion(model: string, text: string, stream: boolean): Response {
  const id = `chatcmpl-stub-${Date.now()}`
  const created = Math.floor(Date.now() / 1000)
  const usage = { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 }
  if (!stream) {
    return Response.json({
      id,
      object: "chat.completion",
      created,
      model,
      choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
      usage,
    })
  }
  const chunk = (delta: object, finish: string | null, extra: object = {}) =>
    `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`
  const body =
    chunk({ role: "assistant", content: text }, null) + chunk({}, "stop", { usage }) + "data: [DONE]\n\n"
  return new Response(body, { headers: { "content-type": "text/event-stream" } })
}

function fail(status: number, message: string, type: string): Response {
  return Response.json({ error: { message, type } }, { status })
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.STUB_PORT ?? 0),
  async fetch(req) {
    const url = new URL(req.url)
    const route = url.pathname.startsWith("/fake/") ? "fake" : url.pathname.startsWith("/backend/") ? "backend" : "unknown"
    let body: { model?: string; stream?: boolean; tools?: unknown[]; messages?: Msg[] } = {}
    try {
      body = (await req.json()) as typeof body
    } catch {
      /* non-JSON request, logged below */
    }
    const auth = req.headers.get("authorization")
    const authState = !auth ? "absent" : auth === `Bearer ${BACKEND_KEY}` ? "valid-stub-key" : "present-but-wrong"
    const rec: Record<string, unknown> = {
      t: new Date().toISOString(),
      route,
      method: req.method,
      path: url.pathname,
      model: body.model ?? null,
      stream: body.stream ?? false,
      tools: Array.isArray(body.tools) ? body.tools.length : 0,
      messages: Array.isArray(body.messages) ? body.messages.length : 0,
      guess: guessKind(body),
      auth: authState,
    }

    let res: Response
    if (route === "fake") {
      res = fail(404, `model-match has no endpoint behind it (model "${body.model}" is not routable)`, "invalid_request_error")
    } else if (route === "backend") {
      if (authState === "absent") res = fail(401, "missing API key", "authentication_error")
      else if (authState !== "valid-stub-key") res = fail(401, "invalid API key", "authentication_error")
      else if (body.model !== BACKEND_MODEL)
        res = fail(404, `model "${body.model}" not found`, "invalid_request_error")
      else res = completion(body.model, "stub backend reply", body.stream === true)
    } else {
      res = fail(404, `unknown route ${url.pathname}`, "invalid_request_error")
    }
    rec.status = res.status
    appendFileSync(LOG, JSON.stringify(rec) + "\n")
    return res
  },
})

console.log(`stub listening on http://127.0.0.1:${server.port}`)
