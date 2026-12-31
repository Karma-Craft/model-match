import { Option } from "effect";
import type { Backend, Probe } from "./backend.ts";

/** How long a Probe waits for a reply, unless config says otherwise. */
export const probeTimeoutMs = 2000;

/** A Backend's Probe: the declared one, or else one of its model list. A cloud Backend has none. */
export const probeOf = ({ server }: Backend): Option.Option<Probe> => {
  if (!server || server.probe === false) return Option.none();
  const url = `${server.baseURL.replace(/\/+$/, "")}/models`;
  return Option.some(server.probe ?? { url, timeoutMs: probeTimeoutMs });
};

/** A Probe's URL as it may be shown: a query can hold a token. */
export const maskedUrl = (url: string): string => {
  const { origin, pathname, search, hash } = new URL(url);
  return `${origin}${pathname}${search || hash ? "?***" : ""}`;
};
