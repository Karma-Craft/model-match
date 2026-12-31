import { describe, expect, onTestFinished, test } from "bun:test";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { assertSchema, matchGolden } from "./golden.ts";
import { config, makeHome } from "./modelmatch.ts";

const entry = join(import.meta.dir, "faked-resources.ts");

/** A local server that answers its Probe with `status`, and keeps the Authorization it got. */
const stubServer = (status = 200) => {
  const seen: (string | null)[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      seen.push(request.headers.get("authorization"));
      return new Response("{}", { status });
    },
  });
  onTestFinished(() => server.stop(true));
  return { port: server.port as number, seen };
};

const unified = { unified: { available: 47, total: 48, unit: "GiB" } };

interface Machine {
  readonly status?: number;
  /** More fields of the `mlx` Backend, and of its `qwen` Family. */
  readonly backend?: object;
  readonly family?: object;
  readonly classifier?: object;
  readonly reserve?: Record<string, number>;
  readonly key?: boolean;
}

/** A config that passes every check, and then what the case changes about it. */
const on = async ({
  status,
  backend,
  family,
  classifier,
  reserve = { unified: 12 },
  key = true,
}: Machine = {}) => {
  const server = stubServer(status);
  const home = await makeHome({
    ...config,
    reserve,
    ...(classifier ? { classifier } : {}),
    backends: {
      ...config.backends,
      mlx: {
        location: "local",
        baseURL: `http://127.0.0.1:${server.port}/v1`,
        families: { qwen: { tier: 3, match: "org/Qwen.*", requires: { unified: 35 }, ...family } },
        ...backend,
      },
    },
  });
  if (key) await home.write("state/model-match/classifier-key", "test-key", 0o600);
  const run = async (command: string, snapshot: object = unified, extra: string[] = []) => {
    const result = await home.json([command, "--models", home.modelsFile, ...extra], {
      entry,
      env: { TEST_RESOURCES: JSON.stringify(snapshot) },
    });
    const text = JSON.stringify(result.envelope).replaceAll(`:${server.port}/`, ":<port>/");
    return { ...result, envelope: JSON.parse(text) };
  };
  return { ...home, server, run, text: home.run };
};

const codes = (problems: { code: string }[]) => problems.map(({ code }) => code);

describe("doctor", () => {
  test("is ok when every check passes", async () => {
    const { run } = await on();
    const { envelope, exitCode, stderr } = await run("doctor");
    expect(exitCode).toBe(0);
    expect(stderr).toBe("");
    await matchGolden("doctor", envelope);
    await assertSchema(envelope);
  });

  test.each<[name: string, machine: Machine]>([
    ["probe", { status: 503 }],
    ["secret-missing", { key: false }],
    ["resource-unreadable", { family: { requires: { vram: 8 } }, reserve: { vram: 2 } }],
  ])("fails on %s", async (name, machine) => {
    const { run } = await on(machine);
    const { envelope, exitCode } = await run("doctor");
    expect(exitCode).toBe(1);
    expect(codes(envelope.errors)).toEqual(["check-failed"]);
    expect(envelope.errors[0]).toMatchObject({ exit_code: 1, retryable: true });
    expect(envelope.warnings).toEqual([]);
    await matchGolden(`doctor-fail-${name}`, envelope);
    await assertSchema(envelope);
  });

  test.each<[code: string, machine: Machine]>([
    ["unset-reserve", { reserve: {} }],
    ["unknown-resource", { reserve: { unified: 12, gpu: 1 } }],
    ["match-nothing", { family: { match: "nothing-.*" } }],
    // The list has the model, under another provider than the Backend's.
    ["not-in-agent-catalog", { family: { match: "claude-sonnet-5" } }],
    ["never-fits", { family: { requires: { unified: 40 } } }],
  ])("only warns on %s", async (code, machine) => {
    const { run } = await on(machine);
    const { envelope, exitCode } = await run("doctor");
    expect(exitCode).toBe(0);
    expect(envelope).toMatchObject({ status: "warn", errors: [] });
    expect(codes(envelope.warnings)).toEqual([code]);
    await matchGolden(`doctor-warn-${code}`, envelope);
    await assertSchema(envelope);
  });

  // The one file every Nix shell has in the store is the runtime itself. It is the classifier key,
  // which `doctor` never reads.
  test.skipIf(!process.execPath.startsWith("/nix/store/"))(
    "only warns on a SecretRef under /nix/store",
    async () => {
      const file = await realpath(process.execPath);
      const { run } = await on({ classifier: { key: { file } } });
      const { envelope, exitCode } = await run("doctor");
      expect(exitCode).toBe(0);
      expect(envelope).toMatchObject({ status: "warn", errors: [] });
      expect(codes(envelope.warnings)).toEqual(["secret-in-nix-store"]);
      // The store path differs from one machine to the next.
      const shown = JSON.stringify(envelope).replaceAll(file, "/nix/store/<path>");
      await matchGolden("doctor-warn-secret-in-nix-store", JSON.parse(shown));
      await assertSchema(envelope);
    },
  );

  test("fails and warns on a missing SecretRef file under /nix/store", async () => {
    const file = "/nix/store/model-match-test-missing";
    const server = stubServer();
    const url = `http://127.0.0.1:${server.port}/v1/models`;
    const machine = await on({ backend: { probe: { url, bearer: { file } } } });
    const { envelope, exitCode } = await machine.run("doctor");
    expect(exitCode).toBe(1);
    expect(codes(envelope.errors)).toEqual(["check-failed"]);
    expect(codes(envelope.warnings)).toEqual(["secret-in-nix-store"]);
    expect(envelope.errors[0].message).toContain("backends.mlx.probe.bearer");
  });

  test("fails on a SecretRef file that is a directory, without saying to create it", async () => {
    const { run, write } = await on({ key: false });
    await write("state/model-match/classifier-key/inside", "");
    const { envelope, exitCode } = await run("doctor");
    expect(exitCode).toBe(1);
    expect(envelope.errors[0].message).toEndWith("classifier-key is not a file");
    expect(envelope.errors[0].hint).toBe("Make it a readable file, or fix classifier.key");
  });

  test("leaves alone the Probe of a Backend with no enabled Family", async () => {
    const bearer = { file: "/model-match-test-missing" };
    const { run, server } = await on({
      status: 503,
      family: { enable: false },
      backend: { probe: { url: "http://127.0.0.1:1", bearer } },
    });
    const { envelope, exitCode } = await run("doctor");
    expect(exitCode).toBe(0);
    expect(envelope).toMatchObject({ errors: [], data: { probes: [] } });
    expect(server.seen).toEqual([]);
  });

  test("gives a Resource id that nothing reads under its own code", async () => {
    const { run } = await on({
      family: { requires: { disk: 20 } },
      reserve: { unified: 12, disk: 1 },
    });
    const { envelope, exitCode } = await run("doctor");
    expect(exitCode).toBe(1);
    expect(codes(envelope.warnings)).toEqual(["unknown-resource", "unknown-resource"]);
    expect(envelope.errors[0].message).toBe("resource-unreadable: disk, required by mlx/qwen");
  });

  test("says in text what each local Family needs", async () => {
    const { modelsFile, text } = await on({ family: { requires: { unified: 40 } } });
    const result = await text(["doctor", "--models", modelsFile, "--output", "text"], {
      entry,
      env: { TEST_RESOURCES: JSON.stringify(unified) },
    });
    expect(result.stdout).toContain("unified: need 40, free 47, Reserve 12: insufficient-resource");
    expect(result.stdout).toContain("never fits this machine");
    expect(result.stdout).toContain("visible only in the agent");
  });
});

describe("a Probe in resolve and backends", () => {
  test.each(["resolve", "backends"])("%s reports one that didn't pass", async (command) => {
    const { run } = await on({ status: 503 });
    const { envelope, exitCode } = await run(command);
    expect(exitCode).toBe(0);
    await matchGolden(`${command}-probe-failed`, envelope);
    await assertSchema(envelope);
  });

  test("lets a Family of a server that passes be picked", async () => {
    const { run, server } = await on();
    const { envelope } = await run("resolve", unified, ["--tier", "3"]);
    expect(envelope.data.route).toMatchObject({ backend: "mlx", family: "qwen" });
    expect(server.seen).toEqual([null]);
  });

  test("sends the bearer, and never shows it", async () => {
    const other = stubServer(401);
    const { write } = await makeHome();
    const file = await write("bearer", "sk-secret\n", 0o600);
    const probed = await on({
      backend: { probe: { url: `http://127.0.0.1:${other.port}/?t=1`, bearer: { file } } },
    });
    const { envelope, stdout, stderr } = await probed.run("resolve");
    expect(other.seen).toEqual(["Bearer sk-secret"]);
    expect(stdout + stderr).not.toContain("sk-secret");
    expect(envelope.data.rejected).toContainEqual(
      expect.objectContaining({ reason: "probe-failed", status: 401 }),
    );
  });

  test("gives the error of a server that is stopped", async () => {
    const stopped = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const url = `http://127.0.0.1:${stopped.port}/v1`;
    await stopped.stop(true);
    const { run } = await on({ backend: { baseURL: url } });
    const { envelope } = await run("resolve");
    const rejected = envelope.data.rejected.find(
      ({ family }: { family: string }) => family === "qwen",
    );
    expect(rejected.reason).toBe("probe-failed");
    expect(rejected.error).toBeString();
    expect(rejected.status).toBeUndefined();
  });

  test("`probe: false` counts as healthy", async () => {
    const { run, server } = await on({ status: 503, backend: { probe: false } });
    const { envelope, exitCode } = await run("doctor");
    expect(exitCode).toBe(0);
    expect(envelope.data.probes).toEqual([]);
    expect(server.seen).toEqual([]);
  });
});
