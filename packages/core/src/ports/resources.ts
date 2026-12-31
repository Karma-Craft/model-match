import { Context, type Effect } from "effect";

/** One measurable machine capacity, in its own unit: GiB, or logical cores for `cpu`. */
export interface Resource {
  readonly available: number;
  readonly total: number;
  readonly unit: string;
  /** What the amounts are of, when that is not the whole machine, such as one GPU. */
  readonly scope?: string;
}

/** The Resources that could be read, by id. One that could not be read is left out. */
export type Snapshot = Readonly<Record<string, Resource>>;

/** The Resources port: what the machine has right now. */
export class Resources extends Context.Service<
  Resources,
  { readonly read: Effect.Effect<Snapshot> }
>()("@model-match/core/Resources") {}
