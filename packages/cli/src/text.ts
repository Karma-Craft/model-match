import type { BackendsData, CliError, ResolveData, SchemaData, Warning } from "./envelope.ts";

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
  ...rejected.map(
    ({ backend, family, tier, reason }) => `  ${backend}/${family}  Tier ${tier}  ${reason}`,
  ),
];

const backends = (data: BackendsData) =>
  data.backends.flatMap(({ name, location, providerID, families, backingModel }) => [
    `${name} (${location}, ${providerID})`,
    ...families.map(
      (family) =>
        `  ${family.name}  Tier ${family.tier}  ${family.candidate?.id ?? family.reason ?? ""}`,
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
