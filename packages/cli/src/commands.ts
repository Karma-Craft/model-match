import {
  Admission,
  type AgentCatalog,
  type Band,
  backingModel,
  bandPool,
  type Candidate,
  type Config,
  type ConfigError,
  type Effort,
  httpProbe,
  loadConfig,
  modelRef,
  poolFor,
  probeOf,
  type ProbeReport,
  type Resolution,
  resolveCandidates,
  runProbe,
  selectForBand,
  toRoute,
} from "@model-match/core";
import { agentNames, aliasHostOrder, OpenCodeConfig } from "@model-match/opencode";
import { Array as Arr, Data, Effect, Option, Schema } from "effect";
import { listModels, readModels } from "./catalog.ts";
import {
  type BackendsData,
  type biases,
  type CliError,
  type deliverables,
  type ErrorCode,
  errorCodes,
  type Reason,
  type ResolveData,
  type Warning,
} from "./envelope.ts";

export const adapters = { opencode: OpenCodeConfig };

export const cliError = (code: ErrorCode, message: string, hint: string): CliError => ({
  code,
  message,
  ...errorCodes[code],
  hint,
});

/** A command that ran to its end, whether or not it found what it was asked for. */
export interface Outcome {
  readonly data: unknown;
  readonly errors: readonly CliError[];
  readonly warnings: readonly Warning[];
}

/** A command that could not run. */
export class Failure extends Data.TaggedError("Failure")<{
  readonly errors: readonly CliError[];
}> {}

const configErrors = (error: ConfigError): readonly CliError[] => {
  switch (error._tag) {
    case "ConfigNotFound":
      return [
        cliError(
          "config-not-found",
          error.message,
          "Write the file, or point MODELMATCH_CONFIG at it",
        ),
      ];
    case "ConfigUnreadable":
      return [cliError("config-unreadable", error.message, "Check the file's permissions")];
    case "ConfigParseError":
      return [cliError("config-parse", error.message, "Fix the JSON syntax")];
    case "ConfigInvalid":
      return error.issues.map(({ field, message }) =>
        cliError("config-invalid", `${field}: ${message}`, `Fix the field ${field}`),
      );
  }
};

const load = (file?: string) =>
  loadConfig({
    adapters,
    env: file === undefined ? process.env : { ...process.env, MODELMATCH_CONFIG: file },
  }).pipe(
    Effect.mapError((error) => new Failure({ errors: configErrors(error) })),
    Effect.map((loaded) => ({
      ...loaded,
      issues: loaded.warnings,
      warnings: loaded.warnings.map(
        ({ field, message }): Warning => ({
          code: "config-warning",
          message: `${field}: ${message}`,
          hint: `Check the field ${field}`,
        }),
      ),
    })),
  );

/** The config, the agent's names for it, and its model list: what routing is worked out from. */
export const loadCatalog = Effect.fnUntraced(function* (modelsFile: string | undefined) {
  const { config, warnings, issues } = yield* load();
  const opencode =
    config.adapters.opencode ?? Schema.decodeUnknownSync(OpenCodeConfig)({ enable: true });
  const names = agentNames(opencode);
  const listed = yield* Effect.tryPromise({
    try: () => (modelsFile === undefined ? listModels() : readModels(modelsFile)),
    catch: (error) => (error as Error).message,
  }).pipe(Effect.result);
  if (listed._tag === "Failure" && modelsFile !== undefined) {
    const message = `Cannot read the model list ${modelsFile}`;
    return yield* new Failure({
      errors: [cliError("usage", message, "Give --models a readable file, or - for stdin")],
    });
  }
  const available = listed._tag === "Success";
  if (!available) process.stderr.write(`${listed.failure}\n`);
  const models = available ? listed.success : [];
  // The Router alias is the one `auto` of the Alias host, chosen as the plugin chooses it. The
  // plugin adds none unless it is enabled, and every other `auto` is a real model.
  const real = models.filter(({ id }) => id !== "auto");
  const aliasHost = config.adapters.opencode?.enable
    ? aliasHostOrder(opencode, config.backends).find((backend) =>
        Option.isSome(
          backingModel(
            backend,
            { models: real, providerFor: names.providerFor },
            config.routing,
            {},
          ),
        ),
      )
    : undefined;
  const aliasProvider = aliasHost && names.providerFor(aliasHost.name);
  const catalog: AgentCatalog = {
    models: models.filter(({ providerID, id }) => id !== "auto" || providerID !== aliasProvider),
    providerFor: names.providerFor,
  };
  const unavailable: Warning = {
    code: "catalog-unavailable",
    message: "`opencode models --standalone` failed, so no Family has a Candidate",
    hint: "See stderr for why, or give a list with --models",
  };
  return {
    config,
    names,
    catalog,
    /** The config's warnings, as the loader gave them. */
    issues,
    available,
    warnings: available ? warnings : [...warnings, unavailable],
    /** Without a list, no Family can be said to be missing from it. */
    reasonOf: (reason: Exclude<Reason, "catalog-unavailable">): Reason =>
      !available && reason === "not-in-agent-catalog" ? "catalog-unavailable" : reason,
  };
});

export interface ResolveOptions {
  readonly band: Band | undefined;
  readonly deliverable: (typeof deliverables)[number] | undefined;
  readonly bias: (typeof biases)[number] | undefined;
  readonly tier: 1 | 2 | 3 | 4 | 5 | undefined;
  readonly effort: Effort | undefined;
  readonly models: string | undefined;
}

const candidateRow = ({ backend, family, providerID, id }: Candidate) => ({
  backend: backend.name,
  family: family.name,
  providerID,
  id,
  location: backend.location,
  tier: family.tier,
  prose: family.prose,
});

/**
 * The Probe of each local Backend that has one, run now, by Backend name. The CLI is a separate
 * process from the plugin, so this is all it knows about health.
 */
export const probeBackends = (backends: Config<typeof adapters>["backends"]) =>
  Effect.map(
    Effect.forEach(
      backends,
      (backend) =>
        Effect.forEach(Option.toArray(probeOf(backend)), (probe) =>
          Effect.map(
            runProbe(probe, { probe: httpProbe }, process.env),
            (report) => [backend.name, report] as const,
          ),
        ),
      { concurrency: "unbounded" },
    ),
    (found) => new Map<string, ProbeReport>(Arr.flatten(found)),
  );

/**
 * The Families' Candidates of the Backends that pass their Probe, as far as Admission lets them
 * through, as Selection has them. The CLI sees no requests, so no Family is resident here: it is
 * the plain resource check.
 */
export const resolveAdmitted = Effect.fnUntraced(function* (
  { backends, reserve }: Pick<Config<typeof adapters>, "backends" | "reserve">,
  catalog: AgentCatalog,
  probes: ReadonlyMap<string, ProbeReport>,
) {
  const listed = resolveCandidates(backends, catalog);
  const failed = ({ backend }: Candidate) => {
    const report = probes.get(backend.name);
    return report && !report.ok ? report : undefined;
  };
  const unprobed = listed.candidates.flatMap((candidate) => {
    const report = failed(candidate);
    if (!report) return [];
    const { ok: _, ...found } = report;
    const { backend, family } = candidate;
    return [
      { backend: backend.name, family: family.name, reason: "probe-failed" as const, ...found },
    ];
  });
  const admitted = yield* Admission.use(({ admit }) =>
    admit(listed.candidates.filter((candidate) => !failed(candidate))),
  ).pipe(Effect.provide(Admission.layer(reserve)));
  return {
    candidates: admitted.candidates,
    rejected: [...listed.rejected, ...unprobed, ...admitted.rejected],
  };
});

export const resolve = Effect.fnUntraced(function* (options: ResolveOptions) {
  const { config, names, catalog, warnings, reasonOf } = yield* loadCatalog(options.models);
  const { band = "ordinary", deliverable = "change", effort } = options;
  const bias = options.bias ?? config.routing.bias;
  const tier = options.tier ?? config.routing.bands[band];
  const routing = { ...config.routing, bias, bands: { ...config.routing.bands, [band]: tier } };

  const probes = yield* probeBackends(config.backends);
  const resolution = yield* resolveAdmitted(config, catalog, probes);
  const forBands = bandPool(resolution);
  const prose = resolution.candidates.filter(({ family }) => family.prose);
  // The pool is empty without a Band Candidate, even for a document.
  const [first, ...rest] = forBands.candidates;
  const pool = first && poolFor([first, ...rest], prose, deliverable);
  const forDocument = pool !== undefined && deliverable === "document" && prose.length > 0;
  const shown: Resolution = forDocument ? resolution : forBands;

  const tierOf = (backend: string, family: string) =>
    config.backends
      .find(({ name }) => name === backend)
      ?.families.find(({ name }) => name === family)?.tier;
  const route = () => {
    if (!pool) return undefined;
    const selected = selectForBand(pool, routing, {
      band,
      ...(effort === undefined ? {} : { explicitEffort: effort }),
    });
    return {
      ...toRoute(selected, names),
      tier: selected.candidate.family.tier,
      ...(selected.effort === undefined ? {} : { effort: selected.effort }),
    };
  };
  const chosen = route();
  const data: ResolveData = {
    request: { band, deliverable, bias, tier, ...(effort === undefined ? {} : { effort }) },
    ...(chosen ? { route: chosen } : {}),
    candidates: shown.candidates.map(candidateRow),
    rejected: shown.rejected.map(({ backend, family, reason, ...missing }) => ({
      backend,
      family,
      ...missing,
      reason: reasonOf(reason),
      tier: tierOf(backend, family) as ResolveData["rejected"][number]["tier"],
    })),
  };
  const empty = cliError(
    "no-admissible-backend",
    "No Family of any Backend can take a Route",
    "See rejected[] for the reason of each Family",
  );
  return { data, errors: chosen ? [] : [empty], warnings } satisfies Outcome;
});

export const backends = Effect.fnUntraced(function* (options: { models: string | undefined }) {
  const { config, names, catalog, warnings, reasonOf } = yield* loadCatalog(options.models);
  const probes = yield* probeBackends(config.backends);
  const { candidates, rejected } = yield* resolveAdmitted(config, catalog, probes);
  const data: BackendsData = {
    backends: config.backends.map((backend) => {
      const backing = backingModel(backend, catalog, config.routing, {});
      return {
        name: backend.name,
        location: backend.location,
        providerID: names.providerFor(backend.name),
        ...Option.match(Option.fromUndefinedOr(probes.get(backend.name)), {
          onNone: () => ({}),
          onSome: (probe) => ({ probe }),
        }),
        families: backend.families.map(({ name, tier, efforts, prose, enable }) => {
          const candidate = candidates.find(
            (found) => found.backend === backend && found.family.name === name,
          );
          const rejection = rejected.find(
            (found) => found.backend === backend.name && found.family === name,
          );
          const { backend: _, family: __, reason, ...missing } = rejection ?? {};
          return {
            name,
            tier,
            efforts,
            prose,
            enable,
            ...(candidate
              ? { candidate: { providerID: candidate.providerID, id: candidate.id } }
              : {}),
            ...(reason ? { ...missing, reason: reasonOf(reason) } : {}),
          };
        }),
        ...(backing._tag === "Some"
          ? { backingModel: modelRef(toRoute(backing.value, names)) }
          : {}),
      };
    }),
  };
  return { data, errors: [], warnings } satisfies Outcome;
});

export const configValidate = Effect.fnUntraced(function* (options: { file: string | undefined }) {
  // An empty path would be read as "no path", and report the usual config as the one asked for.
  if (options.file === "") {
    const error = cliError("usage", "--file needs a path", "Give --file the config to check");
    return yield* new Failure({ errors: [error] });
  }
  const { path, warnings } = yield* load(options.file);
  return { data: { path, valid: true }, errors: [], warnings } satisfies Outcome;
});
