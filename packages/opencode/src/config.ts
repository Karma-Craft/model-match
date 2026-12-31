import {
  type AgentNames,
  type Backend,
  type BackendReferences,
  defaultTo,
  Effort,
} from "@model-match/core";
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
  /** Accepted, but nothing reads it yet: the plugin writes no decision log. */
  decisionLog: Schema.Struct({
    enable: Schema.Boolean.pipe(defaultTo(true)),
    /** Also stores the text of each prompt. */
    promptText: Schema.Boolean.pipe(defaultTo(false)),
  }).pipe(defaultTo({})),
}).annotate({
  backendReferences: (({ alias }) =>
    alias.hosts.map((backend, index) => ({
      path: ["alias", "hosts", index],
      backend,
    }))) satisfies BackendReferences<{ alias: { hosts: readonly string[] } }>,
});
export type OpenCodeConfig = typeof OpenCodeConfig.Type;

/** A Backend can be named like something every object has, such as `constructor`. */
const own = <A>(record: Readonly<Record<string, A>>, name: string): A | undefined =>
  Object.hasOwn(record, name) ? record[name] : undefined;

/** OpenCode's provider ID of a Backend: the Backend's own name, unless config maps it. */
export const providerFor = ({ providers }: OpenCodeConfig, backend: string): string =>
  own(providers, backend) ?? backend;

/** OpenCode's names for the Backends and Efforts of config.json. */
export const agentNames = (config: OpenCodeConfig): AgentNames => ({
  providerFor: (backend) => providerFor(config, backend),
  variantFor: (backend, effort) => own(config.efforts, backend)?.[effort] ?? effort,
});

/** The Backends in the order they are tried as the Alias host. The list never leaves one out. */
export const aliasHostOrder = (
  { alias: { hosts } }: OpenCodeConfig,
  backends: readonly Backend[],
): readonly Backend[] => [
  ...hosts.flatMap((aliasHost) => backends.filter(({ name }) => name === aliasHost)),
  ...backends.filter(({ name }) => !hosts.includes(name)),
];
