import { Array as Arr, Option, Order } from "effect";
import type { Shortfall } from "./admission.ts";
import type { Backend, Family } from "./backend.ts";
import type { Candidate, ListedModel } from "./model.ts";

/** The models the agent can run, and what it calls each Backend. */
export interface AgentCatalog {
  readonly models: readonly ListedModel[];
  /** The agent's provider ID of a Backend, by the Backend's name. */
  readonly providerFor: (backend: string) => string;
}

/** A Family that has no part in routing, by name, and why. */
export type Rejection = {
  readonly backend: string;
  readonly family: string;
} & (
  | { readonly reason: "disabled" | "not-in-agent-catalog" | "prose" }
  | Shortfall
  /** The CLI's verdict on a Probe that didn't pass. The plugin takes the Backend Down instead. */
  | {
      readonly reason: "probe-failed";
      readonly url: string;
      readonly status?: number;
      readonly error?: string;
    }
);

export interface Resolution {
  /** In declaration order: by Backend, then by Family. */
  readonly candidates: readonly Candidate[];
  readonly rejected: readonly Rejection[];
}

interface Release {
  readonly id: string;
  /** Each digit run of the version. Empty if it has none. */
  readonly version: readonly bigint[];
}

const byVersion = Order.make<readonly bigint[]>((a, b) => {
  // No digits at all is below every version, even 0.
  if (a.length === 0 || b.length === 0) return Order.Number(a.length, b.length);
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const order = Order.BigInt(a[index] ?? 0n, b[index] ?? 0n);
    if (order !== 0) return order;
  }
  return 0;
});

const newestFirst = Order.combine(
  Order.mapInput(Order.flip(byVersion), ({ version }: Release) => version),
  Order.mapInput(Order.String, ({ id }: Release) => id),
);

const newestMatch = ({ match }: Family, ids: readonly string[]): Option.Option<string> => {
  const pattern = new RegExp(`^(?:${match})$`);
  const releases = ids.flatMap((id): Release[] => {
    const found = pattern.exec(id);
    if (!found) return [];
    // A pattern with a `version` group never falls back to the ID's other digits.
    const version = found.groups && "version" in found.groups ? (found.groups.version ?? "") : id;
    return [{ id, version: (version.match(/\d+/g) ?? []).map(BigInt) }];
  });
  return Arr.isArrayNonEmpty(releases)
    ? Option.some(Arr.min(releases, newestFirst).id)
    : Option.none();
};

const rejection = (
  { backend, family }: Pick<Candidate, "backend" | "family">,
  reason: "disabled" | "not-in-agent-catalog" | "prose",
): Rejection => ({ backend: backend.name, family: family.name, reason });

/** Resolves every Family, Prose Families too, to its Candidate or to why it has none. */
export const resolveCandidates = (
  backends: readonly Backend[],
  { models, providerFor }: AgentCatalog,
): Resolution => {
  const candidates: Candidate[] = [];
  const rejected: Rejection[] = [];
  for (const backend of backends) {
    const providerID = providerFor(backend.name);
    const ids = models.filter((model) => model.providerID === providerID).map(({ id }) => id);
    for (const family of backend.families) {
      if (!family.enable) {
        rejected.push(rejection({ backend, family }, "disabled"));
        continue;
      }
      Option.match(newestMatch(family, ids), {
        onNone: () => rejected.push(rejection({ backend, family }, "not-in-agent-catalog")),
        onSome: (id) => candidates.push({ backend, family, providerID, id }),
      });
    }
  }
  return { candidates, rejected };
};

/** Leaves out the Prose Families, which Band routing skips. */
export const bandPool = ({ candidates, rejected }: Resolution): Resolution => ({
  candidates: candidates.filter(({ family }) => !family.prose),
  rejected: [
    ...rejected,
    ...candidates
      .filter(({ family }) => family.prose)
      .map((candidate) => rejection(candidate, "prose")),
  ],
});
