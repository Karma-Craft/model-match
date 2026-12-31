import { Effect, Layer, Option, Stream } from "effect";
import {
  type AgentCatalog,
  type Backend,
  type Family,
  Host,
  type ListedModel,
  Resources,
} from "../src/index.ts";

/** A Backend from its Families, each matching the model ID that is its own name. */
export const backend = (
  name: string,
  families: Record<string, Partial<Family>>,
  location: Backend["location"] = "cloud",
): Backend => ({
  name,
  location,
  families: Object.entries(families).map(([family, fields]) => ({
    name: family,
    tier: 3,
    match: family,
    efforts: ["none"],
    prose: false,
    enable: true,
    ...fields,
  })),
});

/** An agent that calls each Backend `<name>-agent`, and lists these model IDs under it. */
export const catalog = (models: Record<string, readonly string[]>): AgentCatalog => ({
  models: Object.entries(models).flatMap(([name, ids]) =>
    ids.map((id) => ({ providerID: `${name}-agent`, id, variants: [] })),
  ),
  providerFor: (name) => `${name}-agent`,
});

/** An agent that lists one model for each Family, whose ID is the name of the Family. */
export const fullCatalog = (backends: readonly Backend[]) =>
  catalog(
    Object.fromEntries(backends.map(({ name, families }) => [name, families.map((f) => f.name)])),
  );

/** A Host that only lists these models. */
export const lister = (models: readonly ListedModel[]) =>
  Layer.succeed(Host, {
    listModels: Effect.succeed(models),
    effectiveModel: () => Effect.succeed(Option.none()),
    hasUserHistory: () => Effect.succeed(false),
    switchModel: () => Effect.void,
    notify: () => Effect.void,
    activeConnection: () => Effect.succeed(Option.none()),
    probe: () => Effect.succeed({ ok: true }),
    report: Stream.empty,
  });

/** A machine where nothing can be read, for Backends that require nothing. */
export const noResources = Layer.succeed(Resources, { read: Effect.succeed({}) });
