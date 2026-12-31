import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { Data, Effect, Record, Schema, SchemaIssue } from "effect";
import type { Backend, LocalServer } from "../domain/backend.ts";
import {
  type AdapterConfigs,
  type AdapterSchemas,
  type BackendReferences,
  type Config,
  type ConfigFile,
  configFile,
} from "../domain/config.ts";

/** One thing wrong with one field of config.json. */
export interface ConfigIssue {
  /** The field's path, such as `backends.claude.families.haiku.tier`. */
  readonly field: string;
  readonly message: string;
  /** Set on the warning about a Resource id that has no live reader. */
  readonly resource?: string;
}

/** There is no file at the config path. */
export class ConfigNotFound extends Data.TaggedError("ConfigNotFound")<{
  readonly path: string;
}> {
  override get message() {
    return `There is no config file at ${this.path}`;
  }
}

/** The file is there, but the system refused to read it. */
export class ConfigUnreadable extends Data.TaggedError("ConfigUnreadable")<{
  readonly path: string;
  /** The system's error code, such as `EACCES`. */
  readonly code: string;
}> {
  override get message() {
    return `Cannot read ${this.path} (${this.code})`;
  }
}

/** The file is not JSON. It quotes none of the text, which may hold a secret pasted by mistake. */
export class ConfigParseError extends Data.TaggedError("ConfigParseError")<{
  readonly path: string;
}> {
  override get message() {
    return `${this.path} is not valid JSON`;
  }
}

/** The file is JSON, but not a valid config. */
export class ConfigInvalid extends Data.TaggedError("ConfigInvalid")<{
  readonly path: string;
  readonly issues: readonly ConfigIssue[];
}> {
  override get message() {
    const lines = this.issues.map(({ field, message }) => `  ${field}: ${message}`);
    return [`${this.path} is not a valid config`, ...lines].join("\n");
  }
}

export type ConfigError = ConfigNotFound | ConfigUnreadable | ConfigParseError | ConfigInvalid;

export interface LoadedConfig<Adapters extends AdapterSchemas> {
  /** The file the config was read from. */
  readonly path: string;
  readonly config: Config<Adapters>;
  readonly warnings: readonly ConfigIssue[];
}

export type Environment = Readonly<Record<string, string | undefined>>;

/** An XDG base directory. As that spec asks, an empty or relative value counts as unset. */
const baseDirectory = (env: Environment, name: string, fallback: string) => {
  const value = env[name];
  return value && isAbsolute(value) ? value : join(env.HOME || homedir(), fallback);
};

const configPath = (env: Environment) =>
  env.MODELMATCH_CONFIG
    ? resolve(env.MODELMATCH_CONFIG)
    : join(baseDirectory(env, "XDG_CONFIG_HOME", ".config"), "model-match/config.json");

const read = (path: string) =>
  Effect.tryPromise({
    try: () => readFile(path, "utf8"),
    catch: (error) => {
      const { code = "unknown" } = error as NodeJS.ErrnoException;
      return code === "ENOENT"
        ? new ConfigNotFound({ path })
        : new ConfigUnreadable({ path, code });
    },
  });

const parse = (path: string, text: string) =>
  Effect.try({
    try: (): unknown => JSON.parse(text),
    catch: () => new ConfigParseError({ path }),
  });

const decodeOptions = { errors: "all", onExcessProperty: "error" } as const;

const formatField = (path: readonly PropertyKey[]) =>
  path.reduce<string>((field, key) => {
    if (typeof key === "number") return `${field}[${key}]`;
    const name = String(key);
    if (!/^[\w$-]+$/.test(name)) return `${field}[${JSON.stringify(name)}]`;
    return field === "" ? name : `${field}.${name}`;
  }, "") || "(root)";

const formatLeaf = SchemaIssue.makeFormatterStandardSchemaV1();

const isObject = (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const valueAt = (json: unknown, path: readonly PropertyKey[]) =>
  path.reduce<unknown>((value, key) => (value as Record<PropertyKey, unknown>)?.[key], json);

const toIssues = (
  json: unknown,
  issue: SchemaIssue.Issue,
  path: readonly PropertyKey[] = [],
): readonly ConfigIssue[] => {
  switch (issue._tag) {
    case "Pointer":
      return toIssues(json, issue.issue, [...path, ...issue.path]);
    case "Encoding":
      return toIssues(json, issue.issue, path);
    case "Composite":
      return issue.issues.flatMap((child) => toIssues(json, child, path));
    case "AnyOf": {
      // No form takes the value: say which field tells the forms apart.
      const discriminator = issue.ast.annotations?.discriminator;
      // A value that is not an object is wrong as a whole.
      const lacksForm = issue.issues.length === 0 && isObject(valueAt(json, path));
      if (lacksForm && typeof discriminator === "string") {
        const field = formatField([...path, discriminator]);
        return [{ field, message: `Expected a supported ${discriminator}` }];
      }
      // Every form the value could take has its own issues. Report the form it is closest to.
      const [closest] = issue.issues
        .map((member) => toIssues(json, member, path))
        .sort((a, b) => a.length - b.length);
      if (closest) return closest;
    }
  }
  return formatLeaf(issue).issues.map((leaf) => ({
    field: formatField([...path, ...((leaf.path ?? []) as readonly PropertyKey[])]),
    message: leaf.message,
  }));
};

const toBackend = ([name, backend]: [string, ConfigFile["backends"][string]]): Backend => {
  const { location, families, failureKinds } = backend;
  return {
    name,
    location,
    families: Object.entries(families).map(([name, family]) => ({ name, ...family })),
    ...(backend.location === "local" ? { server: toServer(backend) } : {}),
    ...(failureKinds === undefined
      ? {}
      : {
          failureKinds: Object.entries(failureKinds).map(([name, kind]) => ({ name, ...kind })),
        }),
  };
};

const toServer = ({
  api,
  baseURL,
  probe,
}: Extract<ConfigFile["backends"][string], { location: "local" }>): LocalServer => ({
  api,
  baseURL,
  ...(probe === undefined ? {} : { probe }),
});

/** The Resource ids that a live reader can read. */
export const readableResources: readonly string[] = ["ram", "vram", "unified", "cpu"];

const unreadableRequirements = (backends: readonly Backend[]): readonly ConfigIssue[] =>
  backends.flatMap((backend) =>
    backend.families.flatMap((family) =>
      Object.keys(family.requires ?? {})
        .filter((id) => !readableResources.includes(id))
        .map((id) => ({
          field: formatField(["backends", backend.name, "families", family.name, "requires", id]),
          message: "This Resource has no live reader, so it cannot be checked",
          resource: id,
        })),
    ),
  );

const undeclaredBackends = (
  adapters: AdapterSchemas,
  sections: ConfigFile["adapters"],
  declared: ConfigFile["backends"],
): readonly ConfigIssue[] =>
  Object.entries(adapters).flatMap(([name, schema]) => {
    const read = Schema.resolveAnnotations(schema)?.backendReferences as
      | BackendReferences<unknown>
      | undefined;
    if (!read || !Object.hasOwn(sections, name)) return [];
    return read(sections[name])
      .filter(({ backend }) => !Object.hasOwn(declared, backend))
      .map(({ path }) => ({
        field: formatField(["adapters", name, ...path]),
        message: "Expected the name of a declared Backend",
      }));
  });

/** Reads config.json from its path in `env`, and checks it strictly. */
export const loadConfig = Effect.fn("loadConfig")(function* <
  const Adapters extends AdapterSchemas,
>(options: {
  /** The installed Agent adapters. A section for any other adapter is a warning. */
  readonly adapters: Adapters;
  readonly env?: Environment;
}) {
  const env = options.env ?? process.env;
  const path = configPath(env);
  const json = yield* parse(path, yield* read(path));
  const file = yield* Schema.decodeUnknownEffect(configFile(options.adapters))(
    json,
    decodeOptions,
  ).pipe(
    Effect.mapError((error) => new ConfigInvalid({ path, issues: toIssues(json, error.issue) })),
  );
  const undeclared = undeclaredBackends(options.adapters, file.adapters, file.backends);
  if (undeclared.length > 0) return yield* new ConfigInvalid({ path, issues: undeclared });
  const backends = Object.entries(file.backends).map(toBackend);
  const isInstalled = (name: string) => Object.hasOwn(options.adapters, name);
  const stateHome = baseDirectory(env, "XDG_STATE_HOME", ".local/state");
  const defaultKey = { file: join(stateHome, "model-match/classifier-key") };
  const loaded: LoadedConfig<Adapters> = {
    path,
    config: {
      routing: file.routing,
      reserve: file.reserve,
      classifier: { key: defaultKey, ...file.classifier },
      backends,
      // Each section was decoded by the sub-schema of the same name.
      adapters: Record.filter(file.adapters, (_section, name) =>
        isInstalled(name),
      ) as AdapterConfigs<Adapters>,
    },
    warnings: [
      ...unreadableRequirements(backends),
      ...Object.keys(file.adapters)
        .filter((name) => !isInstalled(name))
        .map((name) => ({
          field: formatField(["adapters", name]),
          message: "This adapter is not installed, so its section is ignored",
        })),
    ],
  };
  return loaded;
});
