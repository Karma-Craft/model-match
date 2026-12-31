import type { BackendsData, CliError, ResolveData, SchemaData, Warning } from "./envelope.ts";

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
const why = ({ reason, resource, need, available, reserve }: Partial<Rejected>) => {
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

const backends = (data: BackendsData) =>
  data.backends.flatMap(({ name, location, providerID, families, backingModel }) => [
    `${name} (${location}, ${providerID})`,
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
