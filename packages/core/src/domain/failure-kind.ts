import { Schema } from "effect";
import { Pattern, PositiveInt } from "./scalar.ts";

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

// JavaScript lists all-digit keys first, which would break the declaration order.
const addedName = Schema.String.check(
  Schema.isPattern(new RegExp(`^(?!(?:${defaultFailureKindNames.join("|")}|\\d+)$)`)),
);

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
  [Schema.Record(addedName, NewKind)],
);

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
