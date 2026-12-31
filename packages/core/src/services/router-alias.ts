import { Context, type Effect, type Option } from "effect";
import type { Effort } from "../domain/effort.ts";
import type { ModelRef, Route } from "../domain/model.ts";
import type { HostError } from "../ports/host.ts";

/** A session's choice of the Router alias. */
export interface AliasChoice {
  /** Set when the user chose an Effort on the alias. */
  readonly explicitEffort?: Effort;
}

/** The Router alias, and the Backing model it stands in for. */
export class RouterAlias extends Context.Service<
  RouterAlias,
  {
    /** Reads a model as a choice of the Router alias. None for every other model. */
    readonly read: (ref: ModelRef) => Option.Option<AliasChoice>;
    /** The Backing model, with its Effort. None while no Alias host has one. */
    readonly backingModel: (choice: AliasChoice) => Effect.Effect<Option.Option<Route>, HostError>;
  }
>()("@model-match/core/RouterAlias") {}
