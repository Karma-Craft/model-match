import { Effect, Record, Schema } from "effect";
import type { Backend } from "./backend.ts";
import { Effort } from "./effort.ts";
import { FailureKinds } from "./failure-kind.ts";
import { probeTimeoutMs } from "./probe.ts";
import { Amounts, byName, HttpBaseUrl, HttpUrl, Pattern, PositiveInt } from "./scalar.ts";
import { SecretRef } from "./secret-ref.ts";
import { Tier } from "./tier.ts";

/** Makes a field optional in config.json: this is its value when it is left out. */
export const defaultTo = <S extends Schema.Constraint>(value: S["Encoded"]) =>
  Schema.withDecodingDefaultKey<S>(Effect.succeed(value));

const isLoopbackOrigin = (value: string) => {
  // A URL parser drops an empty path, query or user, and trims spaces. An origin has none of them.
  if (!/^https?:\/\/[^/?#@\\\s]+$/i.test(value) || !URL.canParse(value)) return false;
  const { hostname } = new URL(value);
  // The parser has already turned every form of an IPv4 address into four decimal numbers.
  return hostname === "localhost" || hostname === "[::1]" || /^127(\.\d+){3}$/.test(hostname);
};

const LoopbackOrigin = Schema.String.check(
  Schema.makeFilter(isLoopbackOrigin, {
    expected: "an origin on a loopback host, without a path, such as http://127.0.0.1:18791",
  }),
);

const Routing = Schema.Struct({
  bias: Schema.Literals(["prefer-local", "balanced", "best"]).pipe(defaultTo("balanced")),
  /** The target Tier of each Band. */
  bands: Schema.Struct({
    routine: Tier.pipe(defaultTo(2)),
    ordinary: Tier.pipe(defaultTo(4)),
    hard: Tier.pipe(defaultTo(5)),
  }).pipe(defaultTo({})),
  disabledEfforts: Schema.Array(Effort).pipe(defaultTo([])),
});

const Classifier = Schema.Struct({
  url: LoopbackOrigin.pipe(defaultTo("http://127.0.0.1:18791")),
  model: Schema.NonEmptyString.pipe(defaultTo("vllm-sr/d3.1-nano")),
  /** Has a default too, but it depends on the environment, so the loader fills it in. */
  key: Schema.optionalKey(SecretRef),
  budgetMs: PositiveInt.pipe(defaultTo(5000)),
});

const familyFields = {
  tier: Tier,
  match: Pattern,
  efforts: Schema.Array(Effort).pipe(defaultTo(["none"])),
  prose: Schema.Boolean.pipe(defaultTo(false)),
  enable: Schema.Boolean.pipe(defaultTo(true)),
};

const Probe = Schema.Struct({
  url: HttpUrl,
  timeoutMs: PositiveInt.check(
    Schema.isLessThanOrEqualTo(5000, { expected: "a whole number from 1 to 5000" }),
  ).pipe(defaultTo(probeTimeoutMs)),
  bearer: Schema.optionalKey(SecretRef),
});

const CloudBackend = Schema.Struct({
  location: Schema.Literal("cloud"),
  families: byName(Schema.Struct(familyFields)),
  failureKinds: Schema.optionalKey(FailureKinds),
});

const LocalBackend = Schema.Struct({
  location: Schema.Literal("local"),
  api: Schema.Literal("openai-compatible").pipe(defaultTo("openai-compatible")),
  baseURL: HttpBaseUrl,
  /** Left out, the Probe is derived from `baseURL`. */
  probe: Schema.optionalKey(Schema.Union([Schema.Literal(false), Probe])),
  families: byName(Schema.Struct({ ...familyFields, requires: Schema.optionalKey(Amounts) })),
  failureKinds: Schema.optionalKey(FailureKinds),
});

const BackendSchema = Schema.Union([CloudBackend, LocalBackend]).annotate({
  discriminator: "location",
  expected: "an object",
});

/** A place in an adapter's section that names a Backend. */
export interface BackendReference {
  readonly path: readonly PropertyKey[];
  readonly backend: string;
}

/**
 * Tells the loader where a section of an adapter names Backends, so that it can check that each one
 * is declared. Put it in the sub-schema's annotations, under `backendReferences`.
 */
export type BackendReferences<Section> = (section: Section) => readonly BackendReference[];

/** The sub-schema of each installed Agent adapter, by its name under `adapters`. */
export type AdapterSchemas = Readonly<Record<string, Schema.ConstraintDecoder<unknown>>>;

/** An adapter without a section in config.json is absent. */
export type AdapterConfigs<Adapters extends AdapterSchemas> = {
  readonly [Name in keyof Adapters]?: Adapters[Name]["Type"];
};

/** config.json as it is written. A section for an adapter that is not installed can hold anything. */
export const configFile = (adapters: AdapterSchemas) =>
  Schema.Struct({
    /** An editor hint. The router never reads it. */
    $schema: Schema.optionalKey(Schema.String),
    routing: Routing.pipe(defaultTo({})),
    /** What each Resource keeps free for the rest of the machine. */
    reserve: Amounts.pipe(defaultTo({})),
    classifier: Classifier.pipe(defaultTo({})),
    backends: byName(BackendSchema),
    adapters: Schema.StructWithRest(
      Schema.Struct(Record.map(adapters, (schema) => Schema.optionalKey(schema))),
      [Schema.Record(Schema.String, Schema.Unknown)],
    ).pipe(defaultTo({})),
  });

/** The JSON Schema (draft 2020-12) of config.json, with the installed adapters' sections. */
export const configJsonSchema = (adapters: AdapterSchemas) => {
  const { schema, definitions } = Schema.toJsonSchemaDocument(configFile(adapters), {
    onExcessProperty: "error",
  });
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    ...schema,
    $defs: definitions,
  };
};

/** What `configFile` decodes to. */
export type ConfigFile = ReturnType<typeof configFile>["Type"];

export type RoutingConfig = typeof Routing.Type;
export type ClassifierConfig = typeof Classifier.Type & { readonly key: SecretRef };

/** A valid config.json, with every default filled in. */
export interface Config<Adapters extends AdapterSchemas> {
  readonly routing: RoutingConfig;
  /** By Resource id, in that Resource's unit. */
  readonly reserve: Readonly<Record<string, number>>;
  readonly classifier: ClassifierConfig;
  /** In declaration order, which breaks ties. */
  readonly backends: readonly Backend[];
  readonly adapters: AdapterConfigs<Adapters>;
}
