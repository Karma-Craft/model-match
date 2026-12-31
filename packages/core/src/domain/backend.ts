import type { Effort } from "./effort.ts";
import type { FailureKind } from "./failure-kind.ts";
import type { SecretRef } from "./secret-ref.ts";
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
  /** What a local Family needs to run, by Resource id, in that Resource's unit. */
  readonly requires?: Readonly<Record<string, number>>;
}

export interface Probe {
  readonly url: string;
  readonly timeoutMs: number;
  readonly bearer?: SecretRef;
}

/** How to reach the server of a local Backend. */
export interface LocalServer {
  readonly api: "openai-compatible";
  readonly baseURL: string;
  /** `false` turns the Probe off. Absent, it is derived from `baseURL`. */
  readonly probe?: Probe | false;
}

/** One LLM source to route to, as pure data. Declaration order of its Families breaks ties. */
export interface Backend {
  /** A generic name, such as `claude` or `mlx`, that each Agent adapter maps to its own provider. */
  readonly name: string;
  readonly location: "local" | "cloud";
  readonly families: readonly Family[];
  /** Set on every local Backend, and on no cloud one. */
  readonly server?: LocalServer;
  /** Amendments to the default kinds, then the new kinds in declaration order. */
  readonly failureKinds?: readonly FailureKind[];
}
