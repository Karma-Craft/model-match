import { describeProbeFailure } from "@model-match/core";
import type {
  BackendsData,
  CliError,
  DoctorData,
  ResolveData,
  SchemaData,
  Warning,
} from "./envelope.ts";

// At most one decimal, and never to the other side of the amount: a rejection must not read as a fit.
const roundedDown = (amount: number) => {
  const near = Number(amount.toFixed(1));
  return near > amount ? Number((near - 0.1).toFixed(1)) : near;
};
const roundedUp = (amount: number) => {
  const near = Number(amount.toFixed(1));
  return near < amount ? Number((near + 0.1).toFixed(1)) : near;
};

type Rejected = ResolveData["rejected"][number];

/** A reason, with what Admission missed. */
const why = ({ reason, resource, need, available, reserve, url, ...probe }: Partial<Rejected>) => {
  if (url !== undefined) return `${reason} (${describeProbeFailure({ ...probe, url, ok: false })})`;
  if (resource === undefined) return reason ?? "";
  if (need === undefined || available === undefined || reserve === undefined) {
    return `${reason} (${resource})`;
  }
  const amounts = `need ${roundedUp(need)}, available ${roundedDown(available)}, Reserve ${roundedUp(reserve)}`;
  return `${reason} (${resource}: ${amounts})`;
};

const variant = (value: string | undefined) => (value === undefined ? "" : ` (${value})`);

const resolve = ({ request, route, candidates, rejected }: ResolveData) => [
  `${request.band} ${request.deliverable}, ${request.bias}, Tier ${request.tier}`,
  route
    ? `Route: ${route.providerID}/${route.id}${variant(route.variant)}, Tier ${route.tier}`
    : "Route: none",
  "Candidates:",
  ...candidates.map(
    ({ backend, family, id, tier }) => `  ${backend}/${family}  Tier ${tier}  ${id}`,
  ),
  "Rejected:",
  ...rejected.map((row) => `  ${row.backend}/${row.family}  Tier ${row.tier}  ${why(row)}`),
];

const probed = (probe: NonNullable<BackendsData["backends"][number]["probe"]>) =>
  probe.ok ? `passed (GET ${probe.url})` : `failed (${describeProbeFailure(probe)})`;

const doctor = ({ probes, resources, families, liveState }: DoctorData) => [
  "Probes:",
  ...probes.map((probe) => `  ${probe.backend}  ${probed(probe)}`),
  "Resources:",
  ...resources.map(
    ({ id, available, total, unit, reserve }) =>
      `  ${id}  free ${roundedDown(available)} of ${roundedDown(total)} ${unit}, Reserve ${roundedUp(reserve)}`,
  ),
  "Local Families:",
  ...families.flatMap(({ backend, family, tier, reason, requires }) => [
    `  ${backend}/${family}  Tier ${tier}  ${reason ?? "admitted"}`,
    ...requires.flatMap(({ resource, need, available, reserve, verdict, neverFits }) => {
      const free = available === undefined ? "unknown" : roundedDown(available);
      const amounts = `need ${roundedUp(need)}, free ${free}, Reserve ${roundedUp(reserve)}`;
      return [
        `    ${resource}: ${amounts}: ${verdict}`,
        ...(neverFits ? ["    never fits this machine"] : []),
      ];
    }),
  ]),
  liveState,
];

const backends = (data: BackendsData) =>
  data.backends.flatMap(({ name, location, providerID, probe, families, backingModel }) => [
    `${name} (${location}, ${providerID})`,
    ...(probe ? [`  Probe: ${probed(probe)}`] : []),
    ...families.map(
      (family) => `  ${family.name}  Tier ${family.tier}  ${family.candidate?.id ?? why(family)}`,
    ),
    `  Backing model: ${backingModel ? `${backingModel.id}${variant(backingModel.variant)}` : "none"}`,
  ]);

/** The data of an outcome, for a person. */
export const renderData = (command: string, data: unknown): string => {
  if (data === null) return "";
  switch (command) {
    case "resolve":
      return resolve(data as ResolveData).join("\n");
    case "backends":
      return backends(data as BackendsData).join("\n");
    case "doctor":
      return doctor(data as DoctorData).join("\n");
    case "config validate":
      return `${(data as { path: string }).path} is a valid config`;
    case "schema":
      return JSON.stringify(data as SchemaData, null, 2);
    case "help":
      return (data as { help: string }).help;
    default: {
      const { name, version } = data as { name: string; version: string };
      return `${name} ${version}`;
    }
  }
};

export const renderProblems = (errors: readonly CliError[], warnings: readonly Warning[]) =>
  [
    ...warnings.map(({ code, message }) => `warning (${code}): ${message}`),
    ...errors.map(({ code, message, hint }) => `error (${code}): ${message}\n  ${hint}`),
  ].join("\n");
