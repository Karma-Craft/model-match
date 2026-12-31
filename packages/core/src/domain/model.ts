import type { Backend, Family } from "./backend.ts";

/** A model as the agent names it: `providerID` is the agent's own provider. */
export interface ModelRef {
  readonly providerID: string;
  readonly id: string;
  /** The agent's name for an Effort. Absent when the model runs without one. */
  readonly variant?: string;
}

/** Only what names the model: a Route also says what it was picked from. */
export const modelRef = ({ providerID, id, variant }: ModelRef): ModelRef => ({
  providerID,
  id,
  ...(variant === undefined ? {} : { variant }),
});

/** One entry of the agent's model list. */
export interface ListedModel {
  readonly providerID: string;
  readonly id: string;
  readonly variants: readonly string[];
}

/** A model the core may pick: the newest listed release of a Family. */
export interface Candidate {
  readonly backend: Backend;
  readonly family: Family;
  readonly providerID: string;
  readonly id: string;
}

/** The model a session is pinned to, with the names of its Backend and Family. */
export interface Route extends ModelRef {
  readonly backend: string;
  readonly family: string;
}
