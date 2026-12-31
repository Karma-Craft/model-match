import { describe, expect, test } from "bun:test";
import { classifyFailure, type FailureKind, failureKindsOf } from "../src/index.ts";

const classify = (
  failure: Parameters<typeof classifyFailure>[1],
  amendments?: readonly FailureKind[],
) => classifyFailure(failureKindsOf(amendments), failure);

describe("a failed request", () => {
  test.each([
    [{ status: 401 }, "auth"],
    [{ status: 403 }, "auth"],
    [{ status: 500, message: "OAuth Authentication failed" }, "auth"],
    [{ status: 502, message: "unauthorised" }, "auth"],
    [{ status: 402 }, "quota"],
    [{ status: 429, message: "You exceeded your current quota" }, "quota"],
    [{ status: 429, message: "insufficient_quota" }, "quota"],
    [{ message: "Usage limit reached" }, "quota"],
    [{ status: 429, message: "Too many requests" }, "rate-limit"],
    [{ status: 500 }, "overloaded"],
    [{ status: 529, message: "Overloaded" }, "overloaded"],
    [{ connection: "refused" as const }, "unreachable"],
    [{ status: 400, message: "credential" }, "other"],
    [{ status: 501 }, "other"],
    [{}, "other"],
  ])("%j is %s", (failure, kind) => {
    expect(classify(failure).name).toBe(kind);
  });

  test("carries the default effects of its kind", () => {
    const effects = [401, 402, 429, 503, 418].map((status) => {
      const { down, failover } = classify({ status });
      return [down, failover];
    });
    expect(effects).toEqual([
      [{ cooldownSeconds: 600 }, true],
      [{ cooldownSeconds: 1800 }, true],
      ["none", false],
      [{ cooldownSeconds: 60 }, true],
      ["none", false],
    ]);
    expect(classify({ connection: "refused" }).down).toEqual({ cooldownSeconds: 30 });
  });
});

describe("a Backend's failureKinds", () => {
  test("an amendment adds a matcher, and replaces the effects it sets", () => {
    const amendments = [
      { name: "rate-limit", match: { message: "slow down" }, down: { cooldownSeconds: 5 } },
    ];
    for (const failure of [{ status: 429 }, { status: 418, message: "Please SLOW DOWN" }]) {
      expect(classify(failure, amendments)).toMatchObject({
        name: "rate-limit",
        down: { cooldownSeconds: 5 },
        failover: false,
      });
    }
  });

  test("new kinds are tried first, in declaration order", () => {
    const added: FailureKind[] = [
      {
        name: "context",
        match: { status: [400], message: "context" },
        down: "none",
        failover: "once",
      },
      { name: "any-400", match: { status: [400, 401] }, down: "untilRecovered", failover: true },
    ];
    expect(classify({ status: 400, message: "context length" }, added).name).toBe("context");
    expect(classify({ status: 400 }, added).name).toBe("any-400");
    expect(classify({ status: 401 }, added).name).toBe("any-400");
  });

  test("other can change its effects, and still matches everything", () => {
    expect(classify({ status: 418 }, [{ name: "other", failover: "once" }])).toMatchObject({
      name: "other",
      down: "none",
      failover: "once",
    });
  });
});
