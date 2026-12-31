import { describe, expect, test } from "bun:test";
import Ajv from "ajv/dist/2020.js";
import { config, makeHome, models } from "./modelmatch.ts";

// biome-ignore lint/suspicious/noControlCharactersInRegex: an ANSI escape is what is looked for
const ansi = /\u001B\[/;

const errorOf = (envelope: { errors: { code: string; exit_code: number }[] }) =>
  envelope.errors.map(({ code, exit_code }) => `${code} ${exit_code}`);

test("help, the version and errors match the printed schemas too", async () => {
  const { json } = await makeHome();
  const { envelope: printed } = await json(["schema"]);
  const ajv = new Ajv({ strict: false });
  for (const args of [
    ["--help"],
    ["--version"],
    ["docter"],
    ["config"],
    ["resolve", "--tier", "9"],
  ]) {
    const { envelope } = await json(args);
    const validate = ajv.compile({ ...printed.data.outputs[envelope.command] });
    validate(envelope);
    expect(validate.errors).toBeNull();
  }
});

describe("errors and exit codes", () => {
  test.each([
    ["an unknown command", ["docter"]],
    ["an unknown flag", ["backends", "--jsn"]],
    ["a bad flag value", ["resolve", "--band", "easy"]],
    ["a bad Tier", ["resolve", "--tier", "6"]],
    ["a bad output mode", ["backends", "--output", "yaml"]],
    ["no command", []],
    ["a group without a command", ["config"]],
    ["a model list that cannot be read", ["backends", "--models", "missing.txt"]],
    ["the wizard, which would prompt", ["--wizard"]],
  ])("%s is a usage error", async (_name, args) => {
    const { json } = await makeHome();
    const { exitCode, envelope, stdout } = await json(args);
    expect(errorOf(envelope)).toEqual(["usage 2"]);
    expect(envelope).toMatchObject({ status: "error", errors: [{ retryable: false }] });
    expect(exitCode).toBe(2);
    expect(stdout).not.toMatch(ansi);
  });

  test("names the command of a usage error, and suggests a flag", async () => {
    const { json } = await makeHome();
    const { envelope } = await json(["config", "validate", "--fil", "x"]);
    expect(envelope.command).toBe("config validate");
    expect(envelope.errors[0].message).toContain("--file");
  });

  test.each([
    ["config-not-found", undefined],
    ["config-parse", "{"],
    ["config-invalid", { backends: {}, extra: 1 }],
  ])("%s", async (code, written) => {
    const home = await makeHome(written ?? null);
    for (const args of [["config", "validate"], ["backends"], ["resolve"], ["doctor"]]) {
      const { exitCode, envelope } = await home.json(args);
      expect(errorOf(envelope)).toEqual([`${code} 2`]);
      expect(exitCode).toBe(2);
    }
  });

  test("config-invalid names each field in its hint", async () => {
    const { json } = await makeHome({ backends: {}, extra: 1, reserve: { ram: -1 } });
    const { envelope } = await json(["config", "validate"]);
    const hints = envelope.errors.map(({ hint }: { hint: string }) => hint);
    expect(hints.sort()).toEqual(["Fix the field extra", "Fix the field reserve.ram"]);
  });

  test("config-unreadable is not retryable", async () => {
    const { home, json } = await makeHome();
    const { exitCode, envelope } = await json(["config", "validate", "--file", home]);
    expect(envelope.errors).toMatchObject([
      { code: "config-unreadable", exit_code: 2, retryable: false },
    ]);
    expect(exitCode).toBe(2);
  });

  test("config validate --file reads that file", async () => {
    const { write, json } = await makeHome(null);
    await write("other.json", JSON.stringify(config));
    const { exitCode, envelope } = await json(["config", "validate", "--file", "other.json"]);
    expect(envelope.data).toEqual({ path: "<home>/other.json", valid: true });
    expect(exitCode).toBe(0);
  });

  test.each([[["--file", ""]], [["--file="]]])(
    "an empty config validate %p is a usage error",
    async (flag) => {
      const { json } = await makeHome();
      const { exitCode, envelope } = await json(["config", "validate", ...flag]);
      expect(errorOf(envelope)).toEqual(["usage 2"]);
      expect(envelope).toMatchObject({ command: "config validate", data: null });
      expect(exitCode).toBe(2);
    },
  );

  test.each([
    ["resolve", ["resolve"]],
    ["backends", ["backends"]],
    ["doctor", ["doctor"]],
    ["config validate", ["config", "validate"]],
  ])("an unexpected failure of %s is internal", async (command, args) => {
    const { write, json } = await makeHome();
    // A fault from outside the CLI: the environment throws when the config path is read.
    const boom = await write(
      "boom.ts",
      `process.env = new Proxy(process.env, {
        get: (env, name) => {
          if (name === "MODELMATCH_CONFIG") throw new Error("boom");
          return Reflect.get(env, name);
        },
      });`,
    );
    const { exitCode, envelope, stdout, stderr } = await json(args, { preload: boom });
    expect(envelope).toMatchObject({ command, status: "error", data: null });
    expect(errorOf(envelope)).toEqual(["internal 1"]);
    expect(exitCode).toBe(1);
    expect(stdout.trimEnd().split("\n")).toHaveLength(1);
    expect(stderr).toContain("boom");
  });

  test("an empty pool is retryable", async () => {
    const { write, json } = await makeHome();
    const none = await write("none.txt", "");
    const { exitCode, envelope } = await json(["resolve", "--models", none]);
    expect(envelope.errors).toMatchObject([
      { code: "no-admissible-backend", exit_code: 3, retryable: true },
    ]);
    expect(exitCode).toBe(3);
  });

  test("warnings alone are warn, and exit 0", async () => {
    const { json, modelsFile } = await makeHome({ ...config, adapters: { other: {} } });
    const { exitCode, envelope } = await json(["backends", "--models", modelsFile]);
    expect(envelope).toMatchObject({ status: "warn", errors: [] });
    expect(envelope.warnings).toHaveLength(1);
    expect(exitCode).toBe(0);
  });
});

describe("the agent's model list", () => {
  const fake = (body: string) => `#!/bin/sh\n${body}\n`;

  test("comes from `opencode models`", async () => {
    const { write, json } = await makeHome();
    // A private server, which ends with the listing: no background service is left behind.
    const listing = `[ "$*" = "models --standalone" ] && printf '%s\\n' claude-agent/claude-sonnet-5`;
    await write("bin/opencode", fake(listing), 0o755);
    const { envelope } = await json(["resolve"]);
    expect(envelope.data.route).toMatchObject({ id: "claude-sonnet-5" });
  });

  test.each([
    ["not found on the PATH", undefined],
    ["exited with code 3", "echo sk-secret >&2; echo sk-secret; exit 3"],
    ["ended by SIGTERM", "echo sk-secret >&2; kill -TERM $$"],
  ])("says on stderr why the listing failed: %s", async (why, body) => {
    const { write, json } = await makeHome();
    if (body) await write("bin/opencode", fake(body), 0o755);
    const { stderr, stdout } = await json(["backends"]);
    expect(stderr).toContain(`opencode models --standalone\` failed: ${why}`);
    expect(stderr + stdout).not.toContain("sk-secret");
  });

  test("leaves out the Router alias, and no other `auto`", async () => {
    const families = (match: string) => ({ one: { tier: 4, match } });
    const { write, json } = await makeHome({
      backends: {
        claude: { location: "cloud", families: families("auto|claude-.*") },
        openrouter: { location: "cloud", families: families("auto") },
      },
      adapters: { opencode: { enable: true } },
    });
    const listing = ["claude/auto", "claude/claude-sonnet-5", "openrouter/auto"].join("\n");
    const listed = await write("auto.txt", listing);
    const { envelope } = await json(["resolve", "--models", listed]);
    expect(
      envelope.data.candidates.map(
        (found: Record<string, string>) => `${found.providerID}/${found.id}`,
      ),
    ).toEqual(["claude/claude-sonnet-5", "openrouter/auto"]);
  });

  test("is replaced by stdin with --models -", async () => {
    const { json } = await makeHome();
    const { envelope } = await json(["resolve", "--models", "-"], { stdin: models });
    expect(envelope.data.route).toMatchObject({ id: "claude-sonnet-5" });
  });

  test.each([
    ["there is no opencode", undefined],
    ["opencode fails", "exit 1"],
  ])("is catalog-unavailable when %s", async (_name, body) => {
    const { write, json } = await makeHome();
    if (body) await write("bin/opencode", fake(body), 0o755);
    const listed = await json(["backends"]);
    expect(listed.exitCode).toBe(0);
    expect(listed.envelope.status).toBe("warn");
    expect(listed.envelope.warnings).toMatchObject([{ code: "catalog-unavailable" }]);
    const resolved = await json(["resolve"]);
    expect(resolved.exitCode).toBe(3);
    const reasons = resolved.envelope.data.rejected.map(({ reason }: { reason: string }) => reason);
    expect(new Set(reasons)).toEqual(new Set(["catalog-unavailable", "disabled"]));
  });
});

describe("output", () => {
  test("is JSON for an agent or CI, also for help and the version", async () => {
    const { json } = await makeHome();
    for (const args of [["--help"], ["resolve", "--help"], ["--version"]]) {
      const { exitCode, envelope, stdout } = await json(args, { env: { CI: "true" } });
      expect(exitCode).toBe(0);
      expect(envelope.status).toBe("ok");
      expect(stdout).not.toMatch(ansi);
    }
  });

  test.each([
    [["--help"]],
    [["resolve", "--help"]],
    [["backends", "--help"]],
    [["doctor", "--help"]],
    [["schema", "--help"]],
    [["config", "validate", "--help"]],
  ])("%p shows examples and the exit codes", async (args) => {
    const { run } = await makeHome();
    const { stdout, exitCode } = await run([...args, "--output", "text"]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain("EXAMPLES");
    expect(stdout).toContain("modelmatch ");
    expect(stdout).toContain("Exit codes");
    expect(stdout).not.toMatch(ansi);
  });

  test("as text has no ANSI codes without a TTY, and errors go to stderr", async () => {
    const { run, modelsFile } = await makeHome();
    for (const command of [["resolve"], ["backends"]]) {
      const { stdout, exitCode } = await run([...command, "--no-json", "--models", modelsFile]);
      expect(exitCode).toBe(0);
      expect(stdout).toContain("claude-sonnet-5");
      expect(stdout).not.toMatch(ansi);
    }
    const bad = await run(["resolve", "--output", "text", "--band", "easy"]);
    expect(bad.exitCode).toBe(2);
    expect(bad.stderr).toContain("usage");
    expect(bad.stderr).not.toMatch(ansi);
  });

  test("takes the output flags before the command too", async () => {
    const { run } = await makeHome();
    const { stdout } = await run(["--output", "json", "config", "validate"]);
    expect(JSON.parse(stdout).command).toBe("config validate");
  });
});
