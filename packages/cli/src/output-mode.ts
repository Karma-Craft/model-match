export type OutputMode = "text" | "json";

/** The environment variables that say an agent or CI is running the command. */
export const agentMarkers = ["AGENT", "CLAUDECODE", "CI", "AI_AGENT"] as const;

/** A marker with one of these values is not set, in any letter case. */
export const unsetValues = ["", "0", "false", "no", "off"] as const;

/** The spellings `effect/cli` reads as a boolean flag's value. */
const booleans: Readonly<Record<string, boolean>> = {
  true: true,
  "1": true,
  y: true,
  yes: true,
  on: true,
  false: false,
  "0": false,
  n: false,
  no: false,
  off: false,
};

const isMode = (value: string | undefined): value is OutputMode =>
  value === "text" || value === "json";

/** What `--output` and `--json`/`--no-json` ask for. The last of each wins. */
const flagged = (args: readonly string[]) => {
  let output: OutputMode | undefined;
  let json: boolean | undefined;
  for (const [index, arg] of args.entries()) {
    if (arg === "--") break;
    const [flag, inline] = arg.split(/=(.*)/s);
    const value = inline ?? args[index + 1];
    if (flag === "--output" && isMode(value)) output = value;
    if (flag === "--json" || flag === "--no-json") {
      const given = booleans[value ?? ""] ?? true;
      json = flag === "--json" ? given : !given;
    }
  }
  return { output, json };
};

const isSet = (value: string | undefined) =>
  value !== undefined && !(unsetValues as readonly string[]).includes(value.toLowerCase());

/**
 * `--output` > `--json`/`--no-json` > environment markers > whether stdout is a TTY. It reads the
 * arguments itself, so that a usage error is reported in the mode that was asked for.
 */
export const resolveMode = ({
  args,
  env,
  isTTY,
}: {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly isTTY: boolean;
}): OutputMode => {
  const { output, json } = flagged(args);
  if (output) return output;
  if (json !== undefined) return json ? "json" : "text";
  if (agentMarkers.some((marker) => isSet(env[marker]))) return "json";
  return isTTY ? "text" : "json";
};
