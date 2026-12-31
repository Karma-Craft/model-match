import { defaultTo, Effort } from "@model-match/core";
import { Schema } from "effect";

/** OpenCode's variant name for each Effort. One that is left out has the Effort's own name. */
const Variants = Schema.Record(Effort, Schema.optionalKey(Schema.NonEmptyString));

/** The `adapters.opencode` section of config.json. */
export const OpenCodeConfig = Schema.Struct({
  enable: Schema.Boolean,
  /** OpenCode's provider ID of each Backend. Read it with `providerFor`. */
  providers: Schema.Record(Schema.String, Schema.NonEmptyString).pipe(defaultTo({})),
  /** By Backend name. */
  efforts: Schema.Record(Schema.String, Variants).pipe(defaultTo({})),
  alias: Schema.Struct({
    /** Backend names, by priority. Every other Backend follows, in declaration order. */
    hosts: Schema.Array(Schema.String).pipe(defaultTo([])),
  }).pipe(defaultTo({})),
  decisionLog: Schema.Struct({
    enable: Schema.Boolean.pipe(defaultTo(true)),
    /** Also stores the text of each prompt. */
    promptText: Schema.Boolean.pipe(defaultTo(false)),
  }).pipe(defaultTo({})),
});
export type OpenCodeConfig = typeof OpenCodeConfig.Type;

/** OpenCode's provider ID of a Backend: the Backend's own name, unless config maps it. */
export const providerFor = ({ providers }: OpenCodeConfig, backend: string): string =>
  (Object.hasOwn(providers, backend) ? providers[backend] : undefined) ?? backend;
