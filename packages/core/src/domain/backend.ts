import type { Effort } from "./effort.ts";
import type { Tier } from "./tier.ts";

/** A named line of models within one Backend. Its newest matching release stands for it. */
export interface Family {
  readonly name: string;
  readonly tier: Tier;
  /** A regular expression that must match the whole of a model ID. */
  readonly match: string;
  readonly efforts: readonly Effort[];
  /** Serves document Deliverables, and is skipped for Band routing. */
  readonly prose: boolean;
  readonly enable: boolean;
}

/** One LLM source to route to, as pure data. Declaration order of its Families breaks ties. */
export interface Backend {
  /** A generic name, such as `claude` or `mlx`, that each Agent adapter maps to its own provider. */
  readonly name: string;
  readonly location: "local" | "cloud";
  readonly families: readonly Family[];
}
