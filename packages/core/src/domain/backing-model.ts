import { Array as Arr, Option } from "effect";
import type { Backend } from "./backend.ts";
import { type AgentCatalog, bandPool, resolveCandidates } from "./candidates.ts";
import type { RoutingConfig } from "./config.ts";
import { type Selected, type SelectionRequest, selectForBand } from "./select.ts";

/**
 * The model the Router alias stands in for on this Alias host: the `balanced` pick for an ordinary
 * task, whatever the Bias is.
 * It resolves the Alias host's Families itself, because Admission and health do not apply to it.
 */
export const backingModel = (
  aliasHost: Backend,
  catalog: AgentCatalog,
  routing: Pick<RoutingConfig, "bias" | "bands" | "disabledEfforts">,
  choice: Pick<SelectionRequest, "explicitEffort">,
): Option.Option<Selected> => {
  const { candidates } = bandPool(resolveCandidates([aliasHost], catalog));
  return Arr.isReadonlyArrayNonEmpty(candidates)
    ? Option.some(
        selectForBand(
          candidates,
          { ...routing, bias: "balanced" },
          { ...choice, band: "ordinary" },
        ),
      )
    : Option.none();
};
