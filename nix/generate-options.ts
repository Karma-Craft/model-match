// Writes `options.gen.nix`, the type of `programs.model-match.settings`, from the JSON Schema of
// config.json. A keyword it does not know is an error, so a schema change cannot be typed wrongly
// in silence. `nix flake check` fails when the committed file differs from what this writes.
//
// Usage: bun nix/generate-options.ts [schema.json] [options.gen.nix]
// The schema is the one `bun build.ts` writes, and `nixfmt` must be on the PATH.
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

interface Schema {
  readonly $schema?: string;
  readonly $defs?: Readonly<Record<string, Schema>>;
  readonly type?: string;
  readonly enum?: readonly unknown[];
  readonly anyOf?: readonly Schema[];
  readonly allOf?: readonly Schema[];
  readonly items?: Schema;
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: Schema | boolean;
  /** Names of keys. The router checks them. */
  readonly propertyNames?: unknown;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  /** Left to `modelmatch config validate`. */
  readonly minLength?: number;
  readonly minItems?: number;
  readonly minProperties?: number;
}

const known = new Set([
  "$schema",
  "$defs",
  "type",
  "enum",
  "anyOf",
  "allOf",
  "items",
  "properties",
  "required",
  "additionalProperties",
  "propertyNames",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "minLength",
  "minItems",
  "minProperties",
]);

const unsupported = (schema: unknown): never => {
  throw new Error(`No Nix type for this schema: ${JSON.stringify(schema)}`);
};

const nixString = (value: string) => JSON.stringify(value).replaceAll("${", "\\${");

const attrName = (name: string) =>
  /^[A-Za-z_][A-Za-z0-9_'-]*$/.test(name) ? name : nixString(name);

const literal = (value: unknown) => {
  if (typeof value === "string") return nixString(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return unsupported(value);
};

/** One schema that takes whatever either of two object variants takes. */
const merge = (a: Schema, b: Schema): Schema => {
  if (isDeepStrictEqual(a, b)) return a;
  if (a.enum && b.enum) return { ...a, enum: [...new Set([...a.enum, ...b.enum])] };
  if (a.type !== "object" || b.type !== "object") return unsupported([a, b]);
  const properties: Record<string, Schema> = { ...a.properties };
  for (const [name, schema] of Object.entries(b.properties ?? {})) {
    const other = properties[name];
    properties[name] = other ? merge(other, schema) : schema;
  }
  const extra = [a.additionalProperties, b.additionalProperties].filter(
    (value): value is Schema => typeof value === "object",
  );
  const [first, second] = extra;
  return {
    ...a,
    ...(a.properties || b.properties ? { properties } : {}),
    // What only one variant requires is left to `modelmatch config validate`.
    required: (a.required ?? []).filter((name) => b.required?.includes(name)),
    additionalProperties: first ? (second ? merge(first, second) : first) : false,
  };
};

/** `{ "a": … }` or `{ "b": … }`: an object with one property, which tells it apart. */
const tag = (schema: Schema) => {
  const names = Object.keys(schema.properties ?? {});
  return names.length === 1 && schema.required?.[0] === names[0] ? names[0] : undefined;
};

/**
 * The one field whose rule JSON Schema does not carry: a SecretRef `file` is an absolute path, and
 * not one in the Nix store. A string with context refers to the store, and `/. +` normalises `//`,
 * `.` and `..` before the prefix is compared.
 */
const secretPath = `types.addCheck (types.strMatching "/.*") (
  path: !builtins.hasContext path && !lib.hasPrefix "\${builtins.storeDir}/" (toString (/. + path))
)
// {
  description = "absolute path outside the Nix store";
}`;

/** Types that have a value with no definition, which would hide that a required field is unset. */
const emptiable = /^types\.(attrsOf|listOf|submodule)\b/;

const option = (name: string, type: string, required: boolean) =>
  required && !emptiable.test(type)
    ? `${attrName(name)} = mkOption { type = ${type}; };`
    : `${attrName(name)} = mkOption { type = types.nullOr (${type}); default = null; };`;

const nixType = (schema: Schema): string => {
  const extra = Object.keys(schema).filter((key) => !known.has(key));
  if (extra.length > 0) return unsupported(schema);
  if (schema.enum) return `types.enum [ ${schema.enum.map(literal).join(" ")} ]`;
  if (schema.anyOf) return union(schema.anyOf);
  switch (schema.type) {
    case "string":
      return "types.str";
    case "boolean":
      return "types.bool";
    case "number":
      if (schema.maximum !== undefined) return unsupported(schema);
      return schema.minimum === 0 ? "types.numbers.nonnegative" : "types.number";
    case "integer": {
      if (schema.exclusiveMinimum !== 0) return "types.int";
      const max = schema.maximum ?? Number.MAX_SAFE_INTEGER;
      return max < Number.MAX_SAFE_INTEGER ? `types.ints.between 1 ${max}` : "types.ints.positive";
    }
    case "array":
      return schema.items ? `types.listOf (${nixType(schema.items)})` : unsupported(schema);
    case "object":
      return object(schema);
    default:
      return unsupported(schema);
  }
};

const union = (variants: readonly Schema[]): string => {
  const [first, ...rest] = variants;
  if (!first) return unsupported(variants);
  const tags = variants.map(tag);
  if (variants.every((variant) => variant.type === "object")) {
    if (tags.every((name) => name !== undefined) && new Set(tags).size === tags.length) {
      const options = variants.map((variant, index) => {
        const name = tags[index] as string;
        const type = name === "file" ? secretPath : nixType(variant.properties?.[name] as Schema);
        return `${attrName(name)} = mkOption { type = ${type}; };`;
      });
      return `types.attrTag { ${options.join("\n")} }`;
    }
    // Such as the two locations of a Backend. Nix merges definitions, so it takes one submodule.
    return nixType(rest.reduce(merge, first));
  }
  return rest.length === 0 ? nixType(first) : `types.either (${nixType(first)}) (${union(rest)})`;
};

const object = (schema: Schema): string => {
  const { properties, required = [], additionalProperties, allOf = [] } = schema;
  // Effect writes a record that takes anything, beside fixed properties, as an `allOf`.
  const open = allOf.every(
    (part) => part.type === "object" && isDeepStrictEqual(part.additionalProperties, {}),
  );
  if (!open) return unsupported(schema);
  const rest =
    allOf.length > 0
      ? "(pkgs.formats.json { }).type"
      : typeof additionalProperties === "object"
        ? nixType(additionalProperties)
        : undefined;
  if (!properties) return rest ? `types.attrsOf (${rest})` : unsupported(schema);
  const options = Object.entries(properties).map(([name, property]) =>
    option(name, nixType(property), required.includes(name)),
  );
  const freeform = rest ? `freeformType = types.attrsOf (${rest});\n` : "";
  return `types.submodule {\n${freeform}options = {\n${options.join("\n")}\n};\n}`;
};

const [
  from = join(import.meta.dir, "../schema.json"),
  to = join(import.meta.dir, "options.gen.nix"),
] = process.argv.slice(2);
const schema: Schema = await Bun.file(from).json();
if (Object.keys(schema.$defs ?? {}).length > 0) unsupported(schema.$defs);

const source = `# Generated from the JSON Schema of config.json by \`generate-options.ts\`. Do not edit.
{ lib, pkgs }:
let
  inherit (lib) mkOption types;
in
${nixType(schema)}
`;
const nixfmt = Bun.spawn(["nixfmt", "-"], { stdin: new Blob([source]), stderr: "inherit" });
const formatted = await new Response(nixfmt.stdout).text();
if ((await nixfmt.exited) !== 0) throw new Error("nixfmt failed");
await Bun.write(to, formatted);
