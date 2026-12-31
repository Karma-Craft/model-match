import { Effect, Record, Schema } from "effect";
import type { Backend } from "./backend.ts";
import { Effort } from "./effort.ts";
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

const compiles = (pattern: string) => {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
};

const Pattern = Schema.String.check(
  Schema.makeFilter(compiles, { expected: "a valid regular expression" }),
);

const Milliseconds = Schema.Number.check(
  Schema.makeFilter((value: number) => Number.isSafeInteger(value) && value > 0, {
    expected: "a whole number above 0",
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
  budgetMs: Milliseconds.pipe(defaultTo(5000)),
});

const Family = Schema.Struct({
  tier: Tier,
  match: Pattern,
  efforts: Schema.Array(Effort).pipe(defaultTo(["none"])),
  prose: Schema.Boolean.pipe(defaultTo(false)),
  enable: Schema.Boolean.pipe(defaultTo(true)),
});

const CloudBackend = Schema.Struct({
  location: Schema.Literal("cloud"),
  families: Schema.Record(Schema.String, Family),
});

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
    classifier: Classifier.pipe(defaultTo({})),
    backends: Schema.Record(Schema.String, CloudBackend),
    adapters: Schema.StructWithRest(
      Schema.Struct(Record.map(adapters, (schema) => Schema.optionalKey(schema))),
      [Schema.Record(Schema.String, Schema.Unknown)],
    ).pipe(defaultTo({})),
  });

/** What `configFile` decodes to. */
export type ConfigFile = ReturnType<typeof configFile>["Type"];

export type RoutingConfig = typeof Routing.Type;
export type ClassifierConfig = typeof Classifier.Type & { readonly key: SecretRef };

/** A valid config.json, with every default filled in. */
export interface Config<Adapters extends AdapterSchemas> {
  readonly routing: RoutingConfig;
  readonly classifier: ClassifierConfig;
  /** In declaration order, which breaks ties. */
  readonly backends: readonly Backend[];
  readonly adapters: AdapterConfigs<Adapters>;
}
