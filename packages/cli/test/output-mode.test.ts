import { describe, expect, test } from "bun:test";
import { agentMarkers, resolveMode } from "../src/output-mode.ts";

const resolve = (args: string[], env: Record<string, string> = {}, isTTY = true) =>
  resolveMode({ args, env, isTTY });

describe("resolveMode", () => {
  test("falls back to whether stdout is a TTY", () => {
    expect(resolve([], {}, true)).toBe("text");
    expect(resolve([], {}, false)).toBe("json");
  });

  test.each(["AGENT", "CLAUDECODE", "CI", "AI_AGENT"])("%s gives JSON on a TTY", (marker) => {
    expect(resolve([], { [marker]: "1" })).toBe("json");
  });

  test("knows exactly the four markers", () => {
    expect(agentMarkers).toEqual(["AGENT", "CLAUDECODE", "CI", "AI_AGENT"]);
  });

  test.each(["", "0", "false", "no", "off", "FALSE", "Off"])("CI=%p is not set", (value) => {
    expect(resolve([], { CI: value })).toBe("text");
  });

  test("CI=true gives JSON, and --output text overrides it", () => {
    expect(resolve([], { CI: "true" })).toBe("json");
    expect(resolve(["--output", "text"], { CI: "true" })).toBe("text");
    expect(resolve(["--output=text"], { CI: "true" })).toBe("text");
  });

  test.each([
    ["--json", "json"],
    ["--json=true", "json"],
    ["--no-json", "text"],
    ["--json=false", "text"],
    ["--no-json=false", "json"],
  ])("%s beats the markers and the TTY", (flag, mode) => {
    const opposite = mode === "json" ? {} : { CI: "1" };
    expect(resolve([flag], opposite, mode === "json")).toBe(mode as "json" | "text");
  });

  test("reads a boolean written after the flag", () => {
    expect(resolve(["--json", "false"], { CI: "1" })).toBe("text");
  });

  test("--output beats --json, in either order", () => {
    expect(resolve(["--json", "--output", "text"])).toBe("text");
    expect(resolve(["--output", "text", "--json"])).toBe("text");
    expect(resolve(["--output", "json", "--no-json"])).toBe("json");
  });

  test("skips an --output value that is not a mode", () => {
    expect(resolve(["--output", "yaml"], { CI: "1" })).toBe("json");
  });

  test("reads no flag after --", () => {
    expect(resolve(["--", "--json"])).toBe("text");
  });
});
