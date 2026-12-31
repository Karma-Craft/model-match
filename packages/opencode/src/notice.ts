import type { Notice } from "@model-match/core";
import { pluginID } from "./index.ts";

/**
 * Carries each Notice to OpenCode's clients, as the event `rpc.model-match.notice`. A server plugin
 * can't show anything itself.
 */
export const noticeRpc = {
  id: pluginID,
  methods: {},
  events: {
    notice: {
      schema: {
        type: "object",
        properties: {
          level: { type: "string", enum: ["info", "warning"] satisfies Notice["level"][] },
          title: { type: "string" },
          message: { type: "string" },
        },
        required: ["level", "title", "message"] satisfies (keyof Notice)[],
      },
    },
  },
} as const;
