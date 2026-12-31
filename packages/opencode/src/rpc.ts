import type { ModelRef, Notice } from "@model-match/core";

/** The ID that OpenCode knows the plugins by. */
export const pluginID = "model-match";

const notice = {
  type: "object",
  properties: {
    level: { type: "string", enum: ["info", "warning"] satisfies Notice["level"][] },
    title: { type: "string" },
    message: { type: "string" },
  },
  required: ["level", "title", "message"] satisfies (keyof Notice)[],
} as const;

const route = {
  type: "object",
  properties: {
    providerID: { type: "string" },
    id: { type: "string" },
    variant: { type: "string" },
  },
  required: ["providerID", "id"] satisfies (keyof ModelRef)[],
} as const;

/** What `state` answers. */
export interface PluginState {
  /** The Notices that still hold: an invalid config, or no Alias host. */
  readonly notices: readonly Notice[];
  /** The Route that the session asked about was last switched to. */
  readonly route?: ModelRef;
}

/**
 * The channel from the server plugin to the TUI plugin. A server plugin can't show anything itself.
 * Each Notice is the event `rpc.model-match.notice`, and each switch of a session to its Route is
 * `rpc.model-match.route`. An event is not kept, so `state` answers a client that was not yet
 * listening.
 */
export const pluginRpc = {
  id: pluginID,
  methods: {
    state: {
      input: { type: "object", properties: { sessionID: { type: "string" } } },
      output: {
        type: "object",
        properties: { notices: { type: "array", items: notice }, route },
        required: ["notices"] satisfies (keyof PluginState)[],
      },
    },
  },
  events: {
    notice: { schema: notice },
    route: {
      schema: {
        type: "object",
        properties: { sessionID: { type: "string" }, route },
        required: ["sessionID", "route"],
      },
    },
  },
} as const;
