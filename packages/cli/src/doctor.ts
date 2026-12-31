import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { resolve as absolute } from "node:path";
import {
  type AgentCatalog,
  type Backend,
  describeProbeFailure,
  type Family,
  Resources,
  readableResources,
  resolveCandidates,
  type SecretRef,
  shortfall,
  type Snapshot,
} from "@model-match/core";
import { Effect, Option } from "effect";
import { cliError, loadCatalog, type Outcome, probeBackends, resolveAdmitted } from "./commands.ts";
import type { CliError, DoctorData, Warning } from "./envelope.ts";

const liveState =
  "Live routing state (Down Backends, resident Families, Failovers) is visible only in the agent, through its Notices and the decision log.";

const failed = (message: string, hint: string) => cliError("check-failed", message, hint);

const warning = (code: Warning["code"], message: string, hint: string): Warning => ({
  code,
  message,
  hint,
});

/** Why a SecretRef file can't be used, if it can't. Its contents are not read. */
const unusable = async (file: string) => {
  try {
    if (!(await stat(file)).isFile()) return "is not a file";
    await access(file, constants.R_OK);
    return undefined;
  } catch (error) {
    const { code = "unknown" } = error as NodeJS.ErrnoException;
    return code === "ENOENT" ? "is missing" : `cannot be read (${code})`;
  }
};

const inStore = (path: string) => path.startsWith("/nix/store/");

/** Checks each SecretRef that points at a file. */
const checkSecrets = Effect.fnUntraced(function* (refs: readonly (readonly [string, SecretRef])[]) {
  const errors: CliError[] = [];
  const warnings: Warning[] = [];
  for (const [field, ref] of refs) {
    if (!("file" in ref)) continue;
    const { file } = ref;
    const why = yield* Effect.promise(() => unusable(file));
    if (why) {
      errors.push(
        failed(
          `${field}: the SecretRef file ${file} ${why}`,
          `${why === "is missing" ? "Create the file" : "Make it a readable file"}, or fix ${field}`,
        ),
      );
    }
    // A link into the store counts too: what it holds is readable by every user.
    const real = yield* Effect.promise(() => realpath(file).catch(() => file));
    if (inStore(absolute(file)) || inStore(real)) {
      warnings.push(
        warning(
          "secret-in-nix-store",
          `${field}: the SecretRef file ${file} is in the Nix store, which every user can read`,
          "Keep the secret outside /nix/store",
        ),
      );
    }
  }
  return { errors, warnings };
});

/** Each enabled Family whose `match` finds nothing in the list of its Backend's provider. */
const checkMatches = (backends: readonly Backend[], catalog: AgentCatalog): Warning[] => {
  const providers = [...new Set(catalog.models.map(({ providerID }) => providerID))];
  const matches = (backend: Backend, family: Family, providerID: string) =>
    resolveCandidates([{ ...backend, families: [family] }], {
      models: catalog.models,
      providerFor: () => providerID,
    }).candidates.length > 0;
  return backends.flatMap((backend) =>
    backend.families.flatMap((family): Warning[] => {
      const own = catalog.providerFor(backend.name);
      if (!family.enable || matches(backend, family, own)) return [];
      const name = `${backend.name}/${family.name}`;
      const elsewhere = providers.filter((providerID) => matches(backend, family, providerID));
      return elsewhere.length === 0
        ? [
            warning(
              "match-nothing",
              `${name}: not-in-agent-catalog, and its match finds no model in the agent's list`,
              "Fix match, or declare the model in the agent",
            ),
          ]
        : [
            warning(
              "not-in-agent-catalog",
              `${name}: not-in-agent-catalog under provider ${own}, though its match finds a model under ${elsewhere.join(", ")}`,
              `Check the provider of Backend ${backend.name}`,
            ),
          ];
    }),
  );
};

/** What one local Family requires, against what the machine has. */
const requirements = (
  family: Family,
  snapshot: Snapshot,
  reserves: Readonly<Record<string, number>>,
) =>
  Object.entries(family.requires ?? {}).map(([resource, need]) => {
    const read = Object.hasOwn(snapshot, resource) ? snapshot[resource] : undefined;
    const reserve = (Object.hasOwn(reserves, resource) ? reserves[resource] : undefined) ?? 0;
    const missing = shortfall({ [resource]: need }, snapshot, reserves);
    return {
      resource,
      need,
      reserve,
      ...(read ? { available: read.available, total: read.total, unit: read.unit } : {}),
      verdict: Option.match(missing, {
        onNone: () => "fits" as const,
        onSome: ({ reason }) => reason,
      }),
      neverFits: read !== undefined && read.total - reserve < need,
    };
  });

export const doctor = Effect.fnUntraced(function* (options: { models: string | undefined }) {
  const { config, catalog, issues, available, warnings, reasonOf } = yield* loadCatalog(
    options.models,
  );
  const { backends, reserve, classifier } = config;
  // Read once, so that every verdict is about the same amounts.
  const snapshot = yield* Resources.use(({ read }) => read);
  // A Backend with no enabled Family is not in use, so nothing of its Probe can fail the check.
  const used = backends.filter((backend) => backend.families.some(({ enable }) => enable));
  const probes = yield* probeBackends(used);
  const { rejected } = yield* resolveAdmitted(config, catalog, probes).pipe(
    Effect.provideService(Resources, { read: Effect.succeed(snapshot) }),
  );

  const local = backends
    .filter(({ location }) => location === "local")
    .flatMap((backend) => backend.families.map((family) => ({ backend, family })));
  const families: DoctorData["families"] = local.map(({ backend, family }) => {
    const rejection = rejected.find(
      (found) => found.backend === backend.name && found.family === family.name,
    );
    return {
      backend: backend.name,
      family: family.name,
      tier: family.tier,
      ...(rejection ? { reason: reasonOf(rejection.reason) } : {}),
      requires: family.enable ? requirements(family, snapshot, reserve) : [],
    };
  });
  const required = families.flatMap(({ backend, family, requires }) =>
    requires.map((row) => ({ ...row, name: `${backend}/${family}` })),
  );
  const requiredIds = [...new Set(required.map(({ resource }) => resource))];

  const secrets = yield* checkSecrets([
    ["classifier.key", classifier.key],
    ...used.flatMap(({ name, server }) => {
      const bearer = server?.probe ? server.probe.bearer : undefined;
      return bearer ? [[`backends.${name}.probe.bearer`, bearer] as const] : [];
    }),
  ]);

  const errors: CliError[] = [
    ...[...probes].flatMap(([backend, report]) =>
      report.ok
        ? []
        : [
            failed(
              `probe-failed: Backend ${backend}: ${describeProbeFailure(report)}`,
              "Start the server, or fix baseURL or probe",
            ),
          ],
    ),
    ...requiredIds.flatMap((id) => {
      const names = required
        .filter(({ resource, verdict }) => resource === id && verdict === "resource-unreadable")
        .map(({ name }) => name);
      return names.length === 0
        ? []
        : [
            failed(
              `resource-unreadable: ${id}, required by ${names.join(", ")}`,
              "Require a Resource that this machine can read",
            ),
          ];
    }),
    ...secrets.errors,
  ];

  const unknownReserves = Object.keys(reserve).filter((id) => !readableResources.includes(id));
  const found: Warning[] = [
    // The loader's warning about an unreadable Resource id is given under its own code.
    ...warnings.filter(
      ({ message }) =>
        !issues.some((issue) => issue.resource && message === `${issue.field}: ${issue.message}`),
    ),
    ...issues.flatMap(({ field, message, resource }) =>
      resource
        ? [warning("unknown-resource", `${field}: ${message}`, `Check the field ${field}`)]
        : [],
    ),
    ...unknownReserves.map((id) =>
      warning(
        "unknown-resource",
        `reserve.${id}: This Resource has no live reader`,
        `Check the field reserve.${id}`,
      ),
    ),
    ...requiredIds
      .filter((id) => !Object.hasOwn(reserve, id))
      .map((id) =>
        warning(
          "unset-reserve",
          `No Reserve is set for ${id}, so none of it is kept free`,
          `Set reserve.${id}, to 0 if that is meant`,
        ),
      ),
    ...(available ? checkMatches(backends, catalog) : []),
    ...required
      .filter(({ neverFits }) => neverFits)
      .map(({ name, resource, need, total, reserve }) =>
        warning(
          "never-fits",
          `${name} never fits this machine: it needs ${need} of ${resource}, and total ${total} less Reserve ${reserve} is smaller`,
          "Lower requires or the Reserve, or disable the Family",
        ),
      ),
    ...secrets.warnings,
  ];

  const data: DoctorData = {
    liveState,
    probes: [...probes].map(([backend, report]) => ({ backend, ...report })),
    resources: Object.entries(snapshot).map(([id, resource]) => ({
      id,
      ...resource,
      reserve: (Object.hasOwn(reserve, id) ? reserve[id] : undefined) ?? 0,
    })),
    families,
  };
  return { data, errors, warnings: found } satisfies Outcome;
});
