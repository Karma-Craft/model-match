import { describe, expect, test } from "bun:test";
import { bandPool, resolveCandidates } from "../src/index.ts";
import { backend, catalog } from "./pool.ts";

describe("a Family stands for its newest match", () => {
  const newest = (match: string, ids: readonly string[]) =>
    resolveCandidates([backend("claude", { family: { match } })], catalog({ claude: ids }))
      .candidates.map(({ id }) => id)
      .at(0);

  const sonnet = "claude-sonnet-(?<version>\\d+(?:-\\d+)?)";

  test.each([
    [
      "the pattern must match the whole ID",
      "sonnet-\\d",
      ["sonnet-4", "sonnet-5-fast", "my-sonnet-6"],
      "sonnet-4",
    ],
    ["also with alternatives", "opus-4|opus-5", ["opus-4", "opus-5-fast", "my-opus-5"], "opus-4"],
    ["the pattern is case-sensitive", "[a-z]+-\\d", ["opus-4", "Opus-5"], "opus-4"],
    [
      "segments compare as numbers",
      sonnet,
      ["claude-sonnet-4-9", "claude-sonnet-4-10"],
      "claude-sonnet-4-10",
    ],
    [
      "an earlier segment decides first",
      sonnet,
      ["claude-sonnet-4-9", "claude-sonnet-5-1"],
      "claude-sonnet-5-1",
    ],
    [
      "a missing segment is below 1",
      sonnet,
      ["claude-sonnet-5", "claude-sonnet-5-1"],
      "claude-sonnet-5-1",
    ],
    ["a missing segment equals 0, so the smaller ID wins", "m-.*", ["m-5.0", "m-5"], "m-5"],
    [
      "digits outside the version group do not count",
      "q\\d-v(?<version>\\d)",
      ["q9-v1", "q3-v2"],
      "q3-v2",
    ],
    ["without the group, every digit run counts", "q\\d-v\\d", ["q9-v1", "q3-v2"], "q9-v1"],
    [
      "a later digit run breaks the tie of an earlier one",
      "q\\d-v\\d",
      ["q3-v1", "q3-v2"],
      "q3-v2",
    ],
    [
      "an optional group that is left out is no version",
      "q3(-v(?<version>\\d))?",
      ["q3", "q3-v2"],
      "q3-v2",
    ],
    ["an ID with no digits is below version 0", "m-.*", ["m-latest", "m-zero-0"], "m-zero-0"],
    [
      "a version group with no digits is below version 0",
      "m-(?<version>.*)",
      ["m-a", "m-z0"],
      "m-z0",
    ],
    ["an ID with no digits can be the only match", "opus|sonnet", ["sonnet"], "sonnet"],
    ["with no digits at all, the smaller ID wins", "m-.*", ["m-b", "m-a"], "m-a"],
    ["at the same version, the smaller ID wins", "m-.*", ["m-5-b", "m-5-a"], "m-5-a"],
    ["the smaller ID is by character code", "m-.*", ["m-5-a", "m-5-B"], "m-5-B"],
    // As floating-point numbers these two are equal, and the smaller ID would win.
    [
      "long segments compare exactly",
      "m-.*",
      ["m-9007199254740992", "m-9007199254740993"],
      "m-9007199254740993",
    ],
  ])("%s", (_name, match, ids, expected) => {
    expect(newest(match, ids)).toBe(expected);
    expect(newest(match, ids.toReversed())).toBe(expected);
  });
});

describe("Candidates", () => {
  test("come in declaration order, each under the agent's name for its Backend", () => {
    const zeta = backend("zeta", { small: {}, large: {} });
    const claude = backend("claude", { opus: {} });
    const { candidates, rejected } = resolveCandidates(
      [zeta, claude],
      catalog({ claude: ["opus"], zeta: ["large", "small"] }),
    );
    expect(candidates).toEqual([
      { backend: zeta, family: zeta.families[0], providerID: "zeta-agent", id: "small" },
      { backend: zeta, family: zeta.families[1], providerID: "zeta-agent", id: "large" },
      { backend: claude, family: claude.families[0], providerID: "claude-agent", id: "opus" },
    ] as typeof candidates);
    expect(rejected).toEqual([]);
  });

  test("come only from the models listed for their own Backend", () => {
    const { candidates, rejected } = resolveCandidates(
      [backend("claude", { opus: {} }), backend("other", {})],
      catalog({ other: ["opus"] }),
    );
    expect(candidates).toEqual([]);
    expect(rejected).toEqual([
      { backend: "claude", family: "opus", reason: "not-in-agent-catalog" },
    ]);
  });
});

describe("the pool for Band routing", () => {
  const listed = ["opus"];
  test.each([
    ["an enabled, listed Family", { match: "opus" }, undefined],
    ["a Family that matches nothing", { match: "gpt" }, "not-in-agent-catalog"],
    ["a disabled Family", { match: "opus", enable: false }, "disabled"],
    ["a disabled Family that matches nothing", { match: "gpt", enable: false }, "disabled"],
    ["a Prose Family", { match: "opus", prose: true }, "prose"],
    ["a disabled Prose Family", { match: "opus", prose: true, enable: false }, "disabled"],
    ["a Prose Family that matches nothing", { match: "gpt", prose: true }, "not-in-agent-catalog"],
  ] as const)("%s", (_name, family, reason) => {
    const { candidates, rejected } = bandPool(
      resolveCandidates([backend("claude", { family })], catalog({ claude: listed })),
    );
    expect(candidates.map(({ id }) => id)).toEqual(reason ? [] : ["opus"]);
    expect(rejected).toEqual(reason ? [{ backend: "claude", family: "family", reason }] : []);
  });

  test("a Prose Family is still a Candidate outside Band routing", () => {
    const { candidates, rejected } = resolveCandidates(
      [backend("claude", { fable: { prose: true } })],
      catalog({ claude: ["fable"] }),
    );
    expect(candidates.map(({ id }) => id)).toEqual(["fable"]);
    expect(rejected).toEqual([]);
  });
});
