import { Schema } from "effect";
import { nameExcept, nameMessage, Pattern, PositiveInt } from "./scalar.ts";

/** The kinds that ship with the core. `other` matches everything that no other kind does. */
export const defaultFailureKindNames = [
  "auth",
  "quota",
  "rate-limit",
  "overloaded",
  "unreachable",
  "other",
] as const;

const atLeastOne = <S extends Schema.Constraint & Schema.Top>(item: S) =>
  Schema.Array(item).check(Schema.isMinLength(1, { expected: "a list that is not empty" }));

/** A matcher matches a failed request when every field it sets matches. */
const FailureMatch = Schema.Struct({
  status: Schema.optionalKey(atLeastOne(Schema.Int)),
  message: Schema.optionalKey(Pattern),
  connection: Schema.optionalKey(atLeastOne(Schema.Literal("refused"))),
}).check(Schema.isMinProperties(1, { expected: "at least one of status, message and connection" }));
export type FailureMatch = typeof FailureMatch.Type;

const Down = Schema.Union([
  Schema.Literals(["none", "untilRecovered"]),
  Schema.Struct({ cooldownSeconds: PositiveInt }),
]);
/** Whether a failure of this kind takes its Backend out of the pool, and for how long. */
export type Down = typeof Down.Type;

const Failover = Schema.Union([Schema.Boolean, Schema.Literal("once")]);
export type Failover = typeof Failover.Type;

const effects = { down: Down, failover: Failover };
const amendment = Schema.Struct({
  match: Schema.optionalKey(FailureMatch),
  down: Schema.optionalKey(Down),
  failover: Schema.optionalKey(Failover),
});
const NewKind = Schema.Struct({ match: FailureMatch, ...effects });

/** `backends.<name>.failureKinds`: amendments to the default kinds, and new kinds in full. */
export const FailureKinds = Schema.StructWithRest(
  Schema.Struct({
    auth: Schema.optionalKey(amendment),
    quota: Schema.optionalKey(amendment),
    "rate-limit": Schema.optionalKey(amendment),
    overloaded: Schema.optionalKey(amendment),
    unreachable: Schema.optionalKey(amendment),
    // It matches everything, so it has no `match` to amend.
    other: Schema.optionalKey(
      Schema.Struct({ down: Schema.optionalKey(Down), failover: Schema.optionalKey(Failover) }),
    ),
  }),
  [Schema.Record(nameExcept(defaultFailureKindNames), NewKind)],
).annotate(nameMessage);

/**
 * One entry of a Backend's `failureKinds`. A new kind sets all of `match`, `down` and `failover`.
 * An amendment to a default kind sets only what it changes.
 *
 * The new kinds are in declaration order among themselves, which is the order they are tried in.
 * Amendments come first, wherever they were declared.
 */
export interface FailureKind {
  readonly name: string;
  readonly match?: FailureMatch;
  readonly down?: Down;
  readonly failover?: Failover;
}

/** A kind with its matchers and effects, ready to classify with. */
export interface ResolvedFailureKind {
  readonly name: string;
  /** A failure is of this kind if any of these matches. `other` needs none. */
  readonly matchers: readonly FailureMatch[];
  readonly down: Down;
  readonly failover: Failover;
}

/** What an agent knows about a failed request. */
export interface Failure {
  readonly status?: number;
  readonly message?: string;
  readonly connection?: "refused";
}

const serverErrors = Array.from({ length: 100 }, (_, index) => 500 + index);
const cooldown = (cooldownSeconds: number) => ({ cooldownSeconds });

/** In the order they are tried. `quota` is before `rate-limit`, as some send it as a 429. */
const defaults: readonly ResolvedFailureKind[] = [
  {
    name: "auth",
    matchers: [
      { status: [401, 403] },
      { status: serverErrors, message: "credential|unauthori[sz]ed|authentication" },
    ],
    down: cooldown(600),
    failover: true,
  },
  {
    name: "quota",
    matchers: [{ status: [402] }, { message: "quota|usage limit|insufficient_quota" }],
    down: cooldown(1800),
    failover: true,
  },
  { name: "rate-limit", matchers: [{ status: [429] }], down: "none", failover: false },
  {
    name: "overloaded",
    matchers: [{ status: [500, 502, 503, 504, 529] }],
    down: cooldown(60),
    failover: true,
  },
  {
    name: "unreachable",
    matchers: [{ connection: ["refused"] }],
    down: cooldown(30),
    failover: true,
  },
];

const other: ResolvedFailureKind = { name: "other", matchers: [], down: "none", failover: false };

/** A Backend's kinds in the order they are tried: its own new ones, then the amended defaults. */
export const failureKindsOf = (
  declared: readonly FailureKind[] = [],
): readonly ResolvedFailureKind[] => {
  const amend = (kind: ResolvedFailureKind): ResolvedFailureKind => {
    const amendment = declared.find(({ name }) => name === kind.name);
    return {
      name: kind.name,
      matchers: amendment?.match ? [...kind.matchers, amendment.match] : kind.matchers,
      down: amendment?.down ?? kind.down,
      failover: amendment?.failover ?? kind.failover,
    };
  };
  const added = declared.flatMap(({ name, match, down, failover }): ResolvedFailureKind[] =>
    (defaultFailureKindNames as readonly string[]).includes(name) ||
    !match ||
    down === undefined ||
    failover === undefined
      ? []
      : [{ name, matchers: [match], down, failover }],
  );
  return [...added, ...defaults.map(amend), amend(other)];
};

const matches = ({ status, message, connection }: FailureMatch, failure: Failure): boolean =>
  (status === undefined || (failure.status !== undefined && status.includes(failure.status))) &&
  (message === undefined ||
    (failure.message !== undefined && new RegExp(message, "i").test(failure.message))) &&
  (connection === undefined ||
    (failure.connection !== undefined && connection.includes(failure.connection)));

/** The first kind that matches. `other` does when no kind before it did. */
export const classifyFailure = (
  kinds: readonly ResolvedFailureKind[],
  failure: Failure,
): ResolvedFailureKind =>
  kinds.find(({ matchers }) => matchers.some((matcher) => matches(matcher, failure))) ??
  // `other` is last, and its amendment may have changed its effects.
  kinds.at(-1) ??
  other;
