import { type Band, type Deliverable, Effort, type Rejection, Tier } from "@model-match/core";
import { Schema } from "effect";

/** Additive changes keep it, breaking changes bump it. */
export const schemaVersion = 1;

/** Each error code, with its exit code and whether trying again can help. */
export const errorCodes = {
  usage: { exit_code: 2, retryable: false },
  "config-not-found": { exit_code: 2, retryable: false },
  "config-unreadable": { exit_code: 2, retryable: false },
  "config-parse": { exit_code: 2, retryable: false },
  "config-invalid": { exit_code: 2, retryable: false },
  "check-failed": { exit_code: 1, retryable: true },
  "no-admissible-backend": { exit_code: 3, retryable: true },
  internal: { exit_code: 1, retryable: false },
} as const;

export type ErrorCode = keyof typeof errorCodes;

/** When each error code is reported. */
export const errorMeanings: Record<ErrorCode, string> = {
  usage: "Unknown command or flag, or a bad flag value",
  "config-not-found": "No file at the config path",
  "config-unreadable": "The config file is there but can't be read",
  "config-parse": "The file isn't valid JSON",
  "config-invalid": "A schema or semantic rule failed; hint names the field",
  "check-failed": "A doctor check failed, one error for each",
  "no-admissible-backend": "resolve found no Candidate",
  internal: "An unexpected failure",
};

export const exitCodes = [
  [0, "ok"],
  [1, "doctor found a failed check, or an unexpected error"],
  [2, "usage or config error"],
  [3, "resolve found no admissible Backend"],
] as const;

export const bands = ["routine", "ordinary", "hard"] as const satisfies readonly Band[];
export const deliverables = [
  "change",
  "answer",
  "document",
] as const satisfies readonly Deliverable[];
export const biases = ["prefer-local", "balanced", "best"] as const;

const warningCodes = [
  "config-warning",
  "catalog-unavailable",
  "unset-reserve",
  "unknown-resource",
  "secret-in-nix-store",
  "match-nothing",
  "not-in-agent-catalog",
  "never-fits",
] as const;
const reasons = [
  "disabled",
  "not-in-agent-catalog",
  "catalog-unavailable",
  "prose",
  "probe-failed",
  "insufficient-resource",
  "resource-unreadable",
] as const satisfies readonly (Rejection["reason"] | "catalog-unavailable")[];

const Reason = Schema.Literals(reasons);
export type Reason = typeof Reason.Type;

const CliError = Schema.Struct({
  code: Schema.Literals(Object.keys(errorCodes) as ErrorCode[]),
  message: Schema.String,
  exit_code: Schema.Literals([1, 2, 3]),
  retryable: Schema.Boolean,
  hint: Schema.String,
});
export type CliError = typeof CliError.Type;

const Warning = Schema.Struct({
  code: Schema.Literals(warningCodes),
  message: Schema.String,
  hint: Schema.String,
});
export type Warning = typeof Warning.Type;

/** What Admission missed. The amounts, in the Resource's unit, go with `insufficient-resource`. */
const shortfallFields = {
  resource: Schema.optionalKey(Schema.String),
  need: Schema.optionalKey(Schema.Finite),
  available: Schema.optionalKey(Schema.Finite),
  reserve: Schema.optionalKey(Schema.Finite),
};

/** What a Probe found. They go with `probe-failed`. */
const probeFields = {
  url: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.Int),
  error: Schema.optionalKey(Schema.String),
};

const ProbeReport = Schema.Struct({ ...probeFields, url: Schema.String, ok: Schema.Boolean });

const modelFields = { providerID: Schema.String, id: Schema.String };
const familyName = { backend: Schema.String, family: Schema.String };

const Route = Schema.Struct({
  ...familyName,
  ...modelFields,
  tier: Tier,
  effort: Schema.optionalKey(Effort),
  /** The agent's name for the Effort. */
  variant: Schema.optionalKey(Schema.String),
});

const ResolveData = Schema.Struct({
  request: Schema.Struct({
    band: Schema.Literals(bands),
    deliverable: Schema.Literals(deliverables),
    bias: Schema.Literals(biases),
    /** The target Tier. */
    tier: Tier,
    effort: Schema.optionalKey(Effort),
  }),
  route: Schema.optionalKey(Route),
  candidates: Schema.Array(
    Schema.Struct({
      ...familyName,
      ...modelFields,
      location: Schema.Literals(["local", "cloud"]),
      tier: Tier,
      prose: Schema.Boolean,
    }),
  ),
  rejected: Schema.Array(
    Schema.Struct({
      ...familyName,
      reason: Reason,
      tier: Tier,
      ...shortfallFields,
      ...probeFields,
    }),
  ),
});
export type ResolveData = typeof ResolveData.Type;

const BackendsData = Schema.Struct({
  backends: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      location: Schema.Literals(["local", "cloud"]),
      providerID: Schema.String,
      /** Set on a local Backend that has a Probe. */
      probe: Schema.optionalKey(ProbeReport),
      families: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          tier: Tier,
          efforts: Schema.Array(Effort),
          prose: Schema.Boolean,
          enable: Schema.Boolean,
          candidate: Schema.optionalKey(Schema.Struct(modelFields)),
          /** Set instead of `candidate`. */
          reason: Schema.optionalKey(Reason),
          ...shortfallFields,
          ...probeFields,
        }),
      ),
      backingModel: Schema.optionalKey(
        Schema.Struct({ ...modelFields, variant: Schema.optionalKey(Schema.String) }),
      ),
    }),
  ),
});
export type BackendsData = typeof BackendsData.Type;

const DoctorData = Schema.Struct({
  /** What `doctor` can't see. */
  liveState: Schema.String,
  probes: Schema.Array(Schema.Struct({ backend: Schema.String, ...ProbeReport.fields })),
  resources: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      available: Schema.Finite,
      total: Schema.Finite,
      unit: Schema.String,
      scope: Schema.optionalKey(Schema.String),
      reserve: Schema.Finite,
    }),
  ),
  /** The local Families. */
  families: Schema.Array(
    Schema.Struct({
      ...familyName,
      tier: Tier,
      /** Why it is not a Candidate right now. */
      reason: Schema.optionalKey(Reason),
      requires: Schema.Array(
        Schema.Struct({
          resource: Schema.String,
          need: Schema.Finite,
          reserve: Schema.Finite,
          /** Left out, like the next two, when the Resource can't be read. */
          available: Schema.optionalKey(Schema.Finite),
          total: Schema.optionalKey(Schema.Finite),
          unit: Schema.optionalKey(Schema.String),
          verdict: Schema.Literals(["fits", "insufficient-resource", "resource-unreadable"]),
          /** `total − reserve < need`. */
          neverFits: Schema.Boolean,
        }),
      ),
    }),
  ),
});
export type DoctorData = typeof DoctorData.Type;

const ConfigValidateData = Schema.Struct({ path: Schema.String, valid: Schema.Literal(true) });

const Flag = Schema.Struct({
  name: Schema.String,
  aliases: Schema.Array(Schema.String),
  type: Schema.String,
  description: Schema.optionalKey(Schema.String),
  required: Schema.Boolean,
});

export interface CommandNode {
  readonly name: string;
  readonly description: string;
  readonly flags: readonly (typeof Flag.Type)[];
  readonly globalFlags?: readonly (typeof Flag.Type)[];
  readonly examples: readonly { readonly command: string; readonly description?: string }[];
  readonly subcommands: readonly CommandNode[];
}

const CommandNode: Schema.Codec<CommandNode> = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  flags: Schema.Array(Flag),
  globalFlags: Schema.optionalKey(Schema.Array(Flag)),
  examples: Schema.Array(
    Schema.Struct({ command: Schema.String, description: Schema.optionalKey(Schema.String) }),
  ),
  subcommands: Schema.Array(Schema.suspend((): Schema.Codec<CommandNode> => CommandNode)),
}).annotate({ identifier: "CommandNode" });

const SchemaData = Schema.Struct({
  commandTree: CommandNode,
  /** The JSON Schema of each command's envelope, by the envelope's `command`. */
  outputs: Schema.Record(Schema.String, Schema.Unknown),
  /** The JSON Schema of config.json, with the installed adapters' sections. */
  configSchema: Schema.Record(Schema.String, Schema.Unknown),
  agentDetection: Schema.Struct({
    order: Schema.Array(Schema.String),
    markers: Schema.Array(Schema.String),
    unsetValues: Schema.Array(Schema.String),
  }),
  exitCodes: Schema.Array(Schema.Struct({ code: Schema.Int, meaning: Schema.String })),
  errorCodes: Schema.Array(
    Schema.Struct({
      code: Schema.String,
      exit_code: Schema.Int,
      retryable: Schema.Boolean,
      meaning: Schema.String,
    }),
  ),
});
export type SchemaData = typeof SchemaData.Type;

/** What `data` holds, by the envelope's `command`. `modelmatch` and `config` only ever fail. */
const data = {
  resolve: ResolveData,
  backends: BackendsData,
  doctor: DoctorData,
  schema: SchemaData,
  "config validate": ConfigValidateData,
  config: Schema.Null,
  modelmatch: Schema.Null,
  help: Schema.Struct({ command: Schema.String, help: Schema.String }),
  version: Schema.Struct({ name: Schema.String, version: Schema.String }),
};

export type CommandName = keyof typeof data;

const envelope = (command: string, commandData: Schema.Constraint) =>
  Schema.Struct({
    schemaVersion: Schema.Int,
    command: Schema.Literal(command),
    status: Schema.Literals(["ok", "warn", "error"]),
    /** Null when the command failed before it had anything to show. */
    data: Schema.NullOr(commandData),
    errors: Schema.Array(CliError),
    warnings: Schema.Array(Warning),
  });

export const outputSchemas = (): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(data).map(([command, commandData]) => {
      const { schema, definitions } = Schema.toJsonSchemaDocument(envelope(command, commandData), {
        onExcessProperty: "error",
      });
      return [
        command,
        {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          ...schema,
          $defs: definitions,
        },
      ];
    }),
  );
