import { Option } from "effect";
import type { Connection } from "../ports/host.ts";
import type { Down } from "./failure-kind.ts";

/** The Down that one Failure kind asks for. */
export interface Downed {
  readonly kind: string;
  /** When its Cooldown ends, in epoch milliseconds. `Infinity` until it Recovers. */
  readonly until: number;
}

/**
 * A Backend that is Down. One outage is one object, so that a Failover can tell whether the Backend
 * has Recovered since it moved away.
 */
export interface Outage {
  /** The Failure kind it is Down with: that of the Down below which ends last. */
  kind: string;
  /** When that Down ends. */
  until: number;
  /** Its `unreachable` Down, the only one a Probe releases. A new object for each failure. */
  unreachable?: Downed;
  /** The longest of its other Downs, which a fixed login releases. */
  other?: Downed;
  /** The login when last read. Undefined if it could not be read. */
  connection: Option.Option<Connection> | undefined;
}

/** When a failure's Down ends. None if it leaves the Backend in the pool. */
export const downUntil = (down: Down, now: number): Option.Option<number> => {
  if (down === "none") return Option.none();
  return Option.some(down === "untilRecovered" ? Infinity : now + down.cooldownSeconds * 1000);
};

/**
 * Whether a login was fixed: there is now one that needs no sign-in, and it is another one or it
 * needed one before. A removed login, or one that newly needs sign-in, is no fix.
 */
export const loginFixed = (
  before: Option.Option<Connection>,
  after: Option.Option<Connection>,
): boolean =>
  Option.isSome(after) &&
  !after.value.needsAuth &&
  (Option.isNone(before) || before.value.id !== after.value.id || before.value.needsAuth);
