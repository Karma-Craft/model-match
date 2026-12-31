import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import * as fc from "fast-check";
import { type Shortfall, shortfall } from "../src/index.ts";

const gib = (available: number) => ({ available, total: 64, unit: "GiB" });

describe("the Admission rule", () => {
  test("admits a need that fits exactly in what the Reserve leaves", () => {
    expect(shortfall({ ram: 10 }, { ram: gib(12) }, { ram: 2 })).toEqual(Option.none());
  });

  test("says what is missing, and by how much", () => {
    expect(shortfall({ ram: 10 }, { ram: gib(11) }, { ram: 2 })).toEqual(
      Option.some({
        reason: "insufficient-resource",
        resource: "ram",
        need: 10,
        available: 11,
        reserve: 2,
      }),
    );
  });

  test("counts a Resource with no Reserve as 0", () => {
    expect(shortfall({ ram: 10 }, { ram: gib(10) }, { vram: 5 })).toEqual(Option.none());
  });

  test("checks every Resource a Family requires, and never adds them up", () => {
    const snapshot = { ram: gib(8), vram: gib(8) };
    expect(shortfall({ ram: 8, vram: 8 }, snapshot, {})).toEqual(Option.none());
    expect(Option.getOrThrow(shortfall({ ram: 8, vram: 9 }, snapshot, {})).resource).toBe("vram");
  });

  test("cannot check a Resource that was not read, even for a need of 0", () => {
    const unread = Option.some<Shortfall>({ reason: "resource-unreadable", resource: "disk" });
    expect(shortfall({ disk: 0 }, {}, {})).toEqual(unread);
    // Every object has a `constructor`, and no machine has read one.
    expect(Option.isSome(shortfall({ constructor: 1 }, {}, {}))).toBe(true);
  });

  test("admits exactly while available − reserve ≥ need, for every required id", () => {
    const amount = fc.nat({ max: 1024 });
    const entry = fc.record({ need: amount, available: amount, reserve: fc.option(amount) });
    fc.assert(
      fc.property(fc.dictionary(fc.constantFrom("ram", "vram", "cpu", "x"), entry), (entries) => {
        const all = Object.entries(entries);
        const requires = Object.fromEntries(all.map(([id, { need }]) => [id, need]));
        const snapshot = Object.fromEntries(all.map(([id, { available }]) => [id, gib(available)]));
        const reserve = Object.fromEntries(
          all.flatMap(([id, held]) => (held.reserve === null ? [] : [[id, held.reserve]])),
        );
        const fits = all.every(
          ([, { need, available, reserve }]) => available - (reserve ?? 0) >= need,
        );
        expect(Option.isNone(shortfall(requires, snapshot, reserve))).toBe(fits);
      }),
    );
  });
});
