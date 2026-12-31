// The one file that touches `effect/cli`, whose declarations are unstable.
import { Cause, Effect, FileSystem, Layer, Logger, Option, Path, Stdio, Terminal } from "effect";
import { CliConfig, CliOutput, Command, Flag, GlobalFlag, type HelpDoc } from "effect/cli";
import { ChildProcessSpawner } from "effect/process";
import { configJsonSchema, effortScale, liveResources, type Resources } from "@model-match/core";
import {
  adapters,
  backends,
  cliError,
  configValidate,
  type Failure,
  type Outcome,
  resolve,
} from "./commands.ts";
import { doctor } from "./doctor.ts";
import {
  bands,
  biases,
  type CommandNode,
  deliverables,
  type ErrorCode,
  errorCodes,
  errorMeanings,
  exitCodes,
  outputSchemas,
  type SchemaData,
  schemaVersion,
} from "./envelope.ts";
import { commandName } from "./index.ts";
import { agentMarkers, type OutputMode, resolveMode, unsetValues } from "./output-mode.ts";
import { renderData, renderProblems } from "./text.ts";
import { version } from "../package.json" with { type: "json" };

const outputFlags = [
  GlobalFlag.Setting("output")({
    flag: Flag.Literals("output", ["text", "json"]).pipe(
      Flag.withDescription("Output mode: text or json"),
      Flag.optional,
    ),
  }),
  GlobalFlag.Setting("json")({
    flag: Flag.Boolean("json").pipe(
      Flag.withDescription("Short for --output json; --no-json for text"),
      Flag.optional,
    ),
  }),
] as const;

const exitCodeTable = ["Exit codes:", ...exitCodes.map(([code, is]) => `  ${code}  ${is}`)];

/** A command's text and examples. `--help` adds the exit codes, which `schema` lists once. */
const documented =
  (summary: string, examples: readonly (readonly [command: string, description: string])[]) =>
  <const Name extends string, Input, ContextInput, E, R>(
    command: Command.Command<Name, Input, ContextInput, E, R>,
  ) =>
    command.pipe(
      Command.withShortDescription(summary),
      Command.withDescription([summary, "", ...exitCodeTable].join("\n")),
      Command.withExamples(examples.map(([command, description]) => ({ command, description }))),
    );

const optional = <A>(flag: Flag.Flag<A>, description: string) =>
  flag.pipe(Flag.withDescription(description), Flag.optional, Flag.map(Option.getOrUndefined));

const oneOf = <const Values extends readonly string[]>(
  name: string,
  values: Values,
  description: string,
) => optional(Flag.Literals(name, values), `${description}: ${values.join(", ")}`);

const models = optional(
  Flag.String("models"),
  "A file of providerID/modelID lines to use instead of `opencode models`, or - for stdin",
);

/** A run's result, before it is written. */
interface Result extends Outcome {
  readonly command: string;
}

/** The result of a defect. */
const internal = (command: string, cause: Cause.Cause<unknown>): Result => {
  // The stack is a diagnostic: it goes to stderr, and names local paths.
  process.stderr.write(`${Cause.pretty(cause)}\n`);
  const error = Cause.squash(cause);
  const message = error instanceof Error ? error.message : String(error);
  return {
    command,
    data: null,
    errors: [cliError("internal", message, "Report this as a bug")],
    warnings: [],
  };
};

/** `modelmatch config validate` is the envelope's `config validate`. */
const commandOf = (path: readonly string[]) => path.slice(1).join(" ") || commandName;

const environment = Layer.mergeAll(
  // stdout holds the envelope alone.
  Layer.succeed(Logger.LogToStderr, true),
  CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] }),
  // Parsing asks for these, and no command reaches them: nothing prompts, and nothing is spawned.
  FileSystem.layerNoop({}),
  Path.layer,
  Stdio.layerTest({}),
  Layer.succeed(
    Terminal.Terminal,
    Terminal.make({
      columns: Effect.succeed(80),
      rows: Effect.succeed(24),
      size: Effect.die("The CLI never prompts"),
      readInput: Effect.die("The CLI never prompts"),
      readLine: Effect.die("The CLI never prompts"),
      display: () => Effect.void,
    }),
  ),
  Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make(() => Effect.die("unused")),
  ),
);

const makeRoot = (
  emit: (result: Result) => Effect.Effect<void>,
  resources: Layer.Layer<Resources>,
) => {
  const run = <R>(command: string, effect: Effect.Effect<Outcome, Failure, R>) =>
    effect.pipe(
      Effect.catch(({ errors }) => Effect.succeed({ data: null, errors, warnings: [] })),
      Effect.flatMap((outcome) => emit({ command, ...outcome })),
      Effect.catchCause((cause) => emit(internal(command, cause))),
    );

  const resolveCommand = Command.make(
    "resolve",
    {
      band: oneOf("band", bands, "The task's Band (default ordinary)"),
      deliverable: oneOf("deliverable", deliverables, "What the task produces (default change)"),
      bias: oneOf("bias", biases, "Try another Bias than the config's"),
      tier: optional(
        Flag.Literals("tier", ["1", "2", "3", "4", "5"]),
        "A target Tier, 1-5, instead of the Band's",
      ),
      effort: oneOf("effort", effortScale, "An Effort, as if chosen on the Router alias"),
      models,
    },
    ({ tier, ...flags }) =>
      run(
        "resolve",
        resolve({ ...flags, tier: tier && (Number(tier) as 1 | 2 | 3 | 4 | 5) }).pipe(
          Effect.provide(resources),
        ),
      ),
  ).pipe(
    documented("Show the Route that would be picked", [
      ["modelmatch resolve", "The Route of an ordinary task"],
      ["modelmatch resolve --band hard --bias best", "Try a Band and a Bias"],
    ]),
  );

  const backendsCommand = Command.make("backends", { models }, (flags) =>
    run("backends", backends(flags).pipe(Effect.provide(resources))),
  ).pipe(
    documented("List the Backends, their Families, Candidates and Backing models", [
      ["modelmatch backends", "With the agent's own model list"],
      ["modelmatch backends --models models.txt --json", "Offline, as JSON"],
    ]),
  );

  const doctorCommand = Command.make("doctor", { models }, (flags) =>
    run("doctor", doctor(flags).pipe(Effect.provide(resources))),
  ).pipe(
    documented("Check the Probes, the Resources and the config on this machine", [
      ["modelmatch doctor", "With the agent's own model list"],
      ["modelmatch doctor --models models.txt --json", "With a listed catalog, as JSON"],
    ]),
  );

  const validateCommand = Command.make(
    "validate",
    { file: optional(Flag.String("file"), "The config to check, instead of the usual one") },
    ({ file }) => run("config validate", configValidate({ file })),
  ).pipe(
    documented("Check a config file, offline", [
      ["modelmatch config validate", "The config that would be used"],
      ["modelmatch config validate --file config.json", "Another file"],
    ]),
  );

  const configCommand = Command.make("config").pipe(
    documented("Work with config.json", [["modelmatch config validate", "Check the config"]]),
    Command.withSubcommands([validateCommand]),
  );

  const schemaCommand = Command.make("schema", {}, () =>
    Effect.suspend(() => describe(root)).pipe(
      Effect.flatMap((commandTree) => {
        const data: SchemaData = {
          commandTree,
          outputs: outputSchemas(),
          configSchema: configJsonSchema(adapters),
          agentDetection: {
            order: ["--output", "--json/--no-json", "environment markers", "stdout is a TTY"],
            markers: [...agentMarkers],
            unsetValues: [...unsetValues],
          },
          exitCodes: exitCodes.map(([code, meaning]) => ({ code, meaning })),
          errorCodes: Object.entries(errorMeanings).map(([code, meaning]) => ({
            code,
            ...errorCodes[code as ErrorCode],
            meaning,
          })),
        };
        return emit({ command: "schema", data, errors: [], warnings: [] });
      }),
      Effect.catchCause((cause) => emit(internal("schema", cause))),
    ),
  ).pipe(
    documented("Print the commands, their output schemas and the agent detection rule", [
      ["modelmatch schema", "Everything, as JSON"],
    ]),
  );

  const root: Command.Command.Any = Command.make(commandName).pipe(
    documented("Routes coding-agent sessions across local and cloud Backends. Read-only.", [
      ["modelmatch resolve", "Show the Route that would be picked"],
      ["modelmatch config validate", "Check the config"],
    ]),
    Command.withSubcommands([
      resolveCommand,
      backendsCommand,
      doctorCommand,
      schemaCommand,
      configCommand,
    ]),
    Command.withGlobalFlags(outputFlags),
  );
  return root;
};

const flagDoc = ({ name, aliases, type, description, required }: HelpDoc.FlagDoc) => ({
  name,
  aliases,
  type,
  ...(Option.isSome(description) ? { description: description.value } : {}),
  required,
});

/** The help of a command, which is where 4.1.0 says what its flags are. */
const helpDocOf = (root: Command.Command.Any, path: readonly string[]) => {
  let found: HelpDoc.HelpDoc | undefined;
  const capture = CliOutput.layerPresenter({
    present: (event) =>
      Effect.sync(() => {
        if (event._tag === "Help") found = event.helpDoc;
      }),
  });
  return Command.runWith(root as Command.Command<string, unknown>, { version })([
    ...path,
    "--help",
  ]).pipe(
    Effect.provide([capture, environment]),
    Effect.orDie,
    Effect.flatMap(() => (found ? Effect.succeed(found) : Effect.die("There is no help"))),
  );
};

/** The command tree, from the `Command` fields and each command's `HelpDoc`. */
const describe = (
  root: Command.Command.Any,
  command: Command.Command.Any = root,
  path: readonly string[] = [],
): Effect.Effect<CommandNode> =>
  Effect.gen(function* () {
    const help = yield* helpDocOf(root, path);
    const subcommands = yield* Effect.forEach(
      command.subcommands.flatMap(({ commands }) => commands),
      (child) => describe(root, child, [...path, child.name]),
    );
    return {
      name: command.name,
      description: command.shortDescription ?? "",
      flags: help.flags.map(flagDoc),
      ...(path.length === 0 ? { globalFlags: (help.globalFlags ?? []).map(flagDoc) } : {}),
      examples: command.examples.map(({ command, description }) => ({
        command,
        ...(description === undefined ? {} : { description }),
      })),
      subcommands,
    };
  });

const usage = (command: string, message: string) => ({
  command,
  data: null,
  errors: [
    cliError(
      "usage",
      message,
      `Run \`${[commandName, command === commandName ? "" : command, "--help"].filter(Boolean).join(" ")}\``,
    ),
  ],
  warnings: [],
});

/** Turns every event of `effect/cli`, help and usage errors too, into one result. */
const collect = (args: readonly string[], colors: boolean, resources: Layer.Layer<Resources>) => {
  let result: Result | undefined;
  const emit = (next: Result) =>
    Effect.sync(() => {
      result = next;
    });
  const presenter = CliOutput.layerPresenter({
    present: (event) =>
      Effect.gen(function* () {
        if (event._tag === "Version") {
          const data = { name: event.name, version: event.version };
          return yield* emit({ command: "version", data, errors: [], warnings: [] });
        }
        const command = commandOf(event.commandPath);
        if (event._tag === "InvalidInvocation") {
          const message = event.errors.map((error) => error.message).join("\n");
          return yield* emit(usage(command, message));
        }
        if (event.reason === "Implicit") {
          return yield* emit(usage(command, "A command is required"));
        }
        const formatter = yield* CliOutput.Formatter;
        const data = { command, help: formatter.formatHelpDoc(event.helpDoc) };
        return yield* emit({ command: "help", data, errors: [], warnings: [] });
      }),
  });
  return Command.runWith(makeRoot(emit, resources) as Command.Command<string, unknown>, {
    version,
  })(args).pipe(
    // The presenter has the usage error already.
    Effect.catchTag("ShowHelp", () => Effect.void),
    // A defect of no command's own, such as one while parsing.
    Effect.catchCause((cause) => emit(internal(commandName, cause))),
    Effect.provide([
      presenter,
      CliOutput.layer(CliOutput.defaultFormatter({ colors })),
      environment,
    ]),
    Effect.map(() => result),
  );
};

const write = ({ command, data, errors, warnings }: Result, mode: OutputMode) => {
  if (mode === "json") {
    const status = errors.length > 0 ? "error" : warnings.length > 0 ? "warn" : "ok";
    const envelope = { schemaVersion, command, status, data, errors, warnings };
    process.stdout.write(`${JSON.stringify(envelope)}\n`);
    return;
  }
  const text = renderData(command, data);
  if (text) process.stdout.write(`${text}\n`);
  const problems = renderProblems(errors, warnings);
  if (problems) process.stderr.write(`${problems}\n`);
};

/** Runs one command and sets the process's exit code. Tests give their own Resources. */
export const main = async (
  args: readonly string[],
  resources: Layer.Layer<Resources> = liveResources,
): Promise<void> => {
  const isTTY = process.stdout.isTTY === true;
  const mode = resolveMode({ args, env: process.env, isTTY });
  const colors = mode === "text" && isTTY && !process.env.NO_COLOR;
  const result = await Effect.runPromise(collect(args, colors, resources));
  if (!result) return;
  write(result, mode);
  process.exitCode = result.errors[0]?.exit_code ?? 0;
};
