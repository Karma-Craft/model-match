import type { Effort } from "./effort.ts";
import type { Route } from "./model.ts";
import type { Selected } from "./select.ts";

/** What the agent calls the things that config.json names its own way. */
export interface AgentNames {
  /** The agent's provider ID of a Backend, by the Backend's name. */
  readonly providerFor: (backend: string) => string;
  /** The agent's variant for an Effort on a Backend. `none` is no variant, so it has no name. */
  readonly variantFor: (backend: string, effort: Exclude<Effort, "none">) => string;
}

/** Puts what was selected in the agent's words. */
export const toRoute = (
  { candidate: { backend, family, providerID, id }, effort }: Selected,
  { variantFor }: AgentNames,
): Route => ({
  backend: backend.name,
  family: family.name,
  providerID,
  id,
  ...(effort === undefined ? {} : { variant: variantFor(backend.name, effort) }),
});
