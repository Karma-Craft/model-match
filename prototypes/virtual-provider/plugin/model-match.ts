// Throwaway prototype for MIT-142: a virtual `model-match` provider with an `auto` model.
// NOT production code. Configured by environment variables so each check can be isolated:
//
//   MM_MODE            norepin | repin | resolve-cross
//                        norepin       provider only; no prompt re-pin, no model-resolve hook
//                        repin         prompt hook re-pins model-match/* sessions to the Backing model
//                        resolve-cross experimental.model.resolve tries to return a model from ANOTHER provider
//   MM_VIRTUAL_URL     baseURL for the model-match provider (the stub endpoint it points at)
//   MM_VIRTUAL_KEY     optional apiKey for the model-match provider (unset = no credential)
//   MM_VIRTUAL_API_MODEL  optional upstream model ID for the auto model (default: "auto")
//   MM_BACKEND_PROVIDER / MM_BACKEND_MODEL  the real Backend a re-pin targets
//   MM_TRACE           JSON-lines file; every hook call is recorded with its request kind
import { appendFileSync } from "node:fs"
import { Model, Plugin, Provider } from "@opencode/plugin"

const MODE = process.env.MM_MODE ?? "norepin"
const TRACE = process.env.MM_TRACE
const BACKEND_PROVIDER = process.env.MM_BACKEND_PROVIDER ?? "stub-backend"
const BACKEND_MODEL = process.env.MM_BACKEND_MODEL ?? "stub-model"

const trace = (record: Record<string, unknown>) => {
  if (TRACE) appendFileSync(TRACE, JSON.stringify({ t: new Date().toISOString(), mode: MODE, ...record }) + "\n")
}

export default Plugin.define({
  id: "prototype.model-match",
  async setup(ctx) {
    const providerID = Provider.ID.make("model-match")
    const settings: Record<string, unknown> = { baseURL: process.env.MM_VIRTUAL_URL ?? "http://127.0.0.1:1/v1" }
    if (process.env.MM_VIRTUAL_KEY) settings.apiKey = process.env.MM_VIRTUAL_KEY

    await ctx.provider.transform((editor) => {
      editor.add({
        info: {
          ...Provider.Info.empty(providerID),
          name: "Model Match (prototype)",
          activation: "enabled",
          package: "@opencode/ai/providers/openai-compatible",
          settings,
        },
        models: [
          {
            ...Model.Info.default(providerID, Model.ID.make("auto")),
            name: "Auto",
            modelID: process.env.MM_VIRTUAL_API_MODEL ?? "auto",
          },
        ],
      })
    })
    trace({ event: "setup", providerID: "model-match", settingsKeys: Object.keys(settings) })

    // Trace every request kind that reaches the model layer (ground truth for kind).
    await ctx.session.hook("http.request", (event) => {
      trace({ hook: "http.request", kind: event.kind, sessionID: event.sessionID, agent: event.agent, model: (event as { model?: unknown }).model ?? null })
    })
    await ctx.session.hook("experimental.model.resolve", (event) => {
      trace({ hook: "experimental.model.resolve", kind: event.kind, sessionID: event.sessionID, before: event.model })
      if (MODE === "resolve-cross") {
        event.model = { providerID: BACKEND_PROVIDER, id: BACKEND_MODEL }
        trace({ hook: "experimental.model.resolve", action: "returned-cross-provider", to: event.model })
      }
    }, { providerID: "model-match" })

    if (MODE === "repin") {
      await ctx.session.hook("prompt", async (event) => {
        const session = await ctx.session.get({ sessionID: event.sessionID })
        const before = session.model
        trace({ hook: "prompt", sessionID: event.sessionID, before })
        if (before?.providerID === "model-match") {
          await ctx.session.switchModel({ sessionID: event.sessionID, model: { providerID: BACKEND_PROVIDER, id: BACKEND_MODEL } })
          trace({ hook: "prompt", action: "switchModel", to: { providerID: BACKEND_PROVIDER, id: BACKEND_MODEL } })
        }
      })
    }
  },
})
