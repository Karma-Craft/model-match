import type { RouteDecision } from "../domain/route-decision.ts";

const capacity = 256;

/** Each session's decision, in memory. The least recently used one is dropped first. */
export class SessionDecisions {
  // A Map iterates in insertion order, so its first key is the least recently used.
  readonly #decisions = new Map<string, RouteDecision>();

  /** Counts as a use of the decision. */
  get(sessionID: string): RouteDecision | undefined {
    const decision = this.#decisions.get(sessionID);
    if (decision) this.set(sessionID, decision);
    return decision;
  }

  set(sessionID: string, decision: RouteDecision): void {
    this.#decisions.delete(sessionID);
    this.#decisions.set(sessionID, decision);
    const [oldest] = this.#decisions.keys();
    if (this.#decisions.size > capacity && oldest !== undefined) this.#decisions.delete(oldest);
  }
}
