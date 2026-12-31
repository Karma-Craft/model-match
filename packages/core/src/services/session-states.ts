import type { Route } from "../domain/model.ts";
import type { Outage } from "../domain/health.ts";

const capacity = 256;

/** A Failover or Divert the session is still on. */
export interface Move {
  readonly to: Route;
  /** The Backend it moved away from. */
  readonly backend: string;
  /** Held until that Backend Recovers from this. Absent, only the turn is. */
  readonly outage?: Outage;
}

export interface SessionState {
  /** The pinned Route. Absent for a session that was skipped. */
  route?: Route;
  /** Each one away from the one before it, the first from the Route. */
  moves: readonly Move[];
  /** Whether this turn has had its Failover. */
  failedOver: boolean;
}

/** The model the session belongs on now. */
export const currentRoute = ({ route, moves }: SessionState) => moves.at(-1)?.to ?? route;

/** Each session's state, in memory. The least recently used one is dropped first. */
export class SessionStates {
  // A Map iterates in insertion order, so its first key is the least recently used.
  readonly #sessions = new Map<string, SessionState>();

  /** Counts as a use of the session. */
  get(sessionID: string): SessionState | undefined {
    const state = this.#sessions.get(sessionID);
    if (state) this.set(sessionID, state);
    return state;
  }

  set(sessionID: string, state: SessionState): void {
    this.#sessions.delete(sessionID);
    this.#sessions.set(sessionID, state);
    const [oldest] = this.#sessions.keys();
    if (this.#sessions.size > capacity && oldest !== undefined) this.#sessions.delete(oldest);
  }
}
