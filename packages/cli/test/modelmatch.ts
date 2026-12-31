import { onTestFinished } from "bun:test";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const main = join(import.meta.dir, "../src/main.ts");

export const config = {
  backends: {
    claude: {
      location: "cloud",
      families: {
        haiku: { tier: 2, match: "claude-haiku-(?<version>.+)", efforts: ["low", "medium"] },
        sonnet: {
          tier: 4,
          match: "claude-sonnet-(?<version>.+)",
          efforts: ["low", "medium", "high"],
        },
        opus: { tier: 5, match: "claude-opus-.*", enable: false },
        fable: { tier: 4, match: "claude-fable-.*", efforts: ["low"], prose: true },
      },
    },
    mlx: {
      location: "local",
      baseURL: "http://127.0.0.1:8080/v1",
      // Tests of the Probe declare a stub server of their own.
      probe: false,
      families: { qwen: { tier: 3, match: "org/Qwen.*" } },
    },
  },
  adapters: { opencode: { enable: true, providers: { claude: "claude-agent" } } },
};

export const models = [
  "claude-agent/auto",
  "claude-agent/claude-haiku-4-5",
  "claude-agent/claude-sonnet-4-5",
  "claude-agent/claude-sonnet-5",
  "claude-agent/claude-fable-5",
  "mlx/org/Qwen4-35B",
  "",
].join("\n");

/**
 * An empty home with a config and a model list, removed when the test ends. Every run sees only
 * this home, so no test reads the user's config or asks the user's OpenCode.
 */
export const makeHome = async (written: unknown = config) => {
  // The real path, as the CLI sees its own directory: macOS reaches the temporary one by a link.
  const home = await realpath(await mkdtemp(join(tmpdir(), "model-match-cli-")));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const write = async (name: string, text: string, mode = 0o644) => {
    const path = join(home, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
    await chmod(path, mode);
    return path;
  };
  // `null` leaves the home without a config.
  if (written !== null) {
    const text = typeof written === "string" ? written : JSON.stringify(written);
    await write("config/model-match/config.json", text);
  }
  const modelsFile = await write("models.txt", models);

  const run = async (
    args: string[],
    {
      env = {},
      stdin = "",
      preload,
      entry = main,
      cwd = home,
    }: {
      env?: Record<string, string>;
      stdin?: string;
      preload?: string;
      entry?: string;
      cwd?: string;
    } = {},
  ) => {
    const preloaded = preload ? ["--preload", preload] : [];
    const child = Bun.spawn([process.execPath, ...preloaded, entry, ...args], {
      cwd,
      env: {
        PATH: join(home, "bin"),
        HOME: home,
        XDG_CONFIG_HOME: join(home, "config"),
        XDG_STATE_HOME: join(home, "state"),
        ...env,
      },
      stdin: new TextEncoder().encode(stdin),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { stdout, stderr, exitCode };
  };

  /** The envelope on stdout, which must be all that is there. The home is written as `<home>`. */
  const json = async (...params: Parameters<typeof run>) => {
    const result = await run(...params);
    return { ...result, envelope: JSON.parse(result.stdout.replaceAll(home, "<home>")) };
  };

  return { home, modelsFile, write, run, json };
};
