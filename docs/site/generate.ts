// Writes the mdBook sources of the docs site from what the repository and the built package hold, so
// no page is edited by hand. `nix/docs.nix` runs it and then `mdbook build`.
//
// Usage: bun docs/site/generate.ts <package> <options.md> <book folder>
// `<package>` is the built model-match package, and `<options.md>` the Home Manager options as
// `nixosOptionsDoc` writes them.
import { mkdir, readdir } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { isDeepStrictEqual } from "node:util";

const [pkg, optionsFile, out] = process.argv.slice(2);
if (!pkg || !optionsFile || !out)
  throw new Error("usage: generate.ts <package> <options.md> <out>");

const root = join(import.meta.dir, "../..");
const read = (path: string) => Bun.file(join(root, path)).text();
const json = (value: unknown) => JSON.stringify(value);
const repository = "https://github.com/Karma-Craft/model-match";
const schemaPath = "schema/config.json";

const presets = (await readdir(join(root, "presets")))
  .filter((file) => file.endsWith(".json"))
  .sort();
const recipes = (await readdir(join(root, "docs/recipes")))
  .filter((file) => file.endsWith(".md") && file !== "README.md")
  .sort();
/** The heading's anchor, as mdBook makes it from a file name. */
const presetAnchor = (file: string) => file.replaceAll(".", "");

/** The page that shows each file of the repository. */
const pages = new Map<string, string>([
  ["README.md", "index.md"],
  ["GLOSSARY.md", "glossary.md"],
  ["presets/README.md", "presets.md"],
  ...presets.map((file) => [`presets/${file}`, `presets.md#${presetAnchor(file)}`] as const),
  ["docs/recipes/README.md", "recipes.md"],
  ...recipes.map((file) => [`docs/recipes/${file}`, `recipe-${file}`] as const),
]);

/** A file of the repository, with each link to another file pointed at its page or at GitHub. */
const markdown = async (path: string) =>
  (await read(path)).replace(/\]\(([^)\s]+)\)/g, (link, target: string) => {
    const onMain = `${repository}/blob/main/`;
    const [file = "", anchor] = (
      target.startsWith(onMain) ? target.slice(onMain.length) : target
    ).split("#");
    if (file === "" || /^[a-z]+:/i.test(file)) return link;
    const inRepo = target.startsWith(onMain) ? file : posix.join(dirname(path), file);
    const hash = anchor === undefined ? "" : `#${anchor}`;
    const page = pages.get(inRepo);
    return page ? `](${page}${hash})` : `](${onMain}${inRepo}${hash})`;
  });

const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("<", "&lt;");
const table = (head: readonly string[], rows: readonly (readonly string[])[]) =>
  [head, head.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");

// The config reference.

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
  readonly propertyNames?: unknown;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly minLength?: number;
  readonly minItems?: number;
  readonly minProperties?: number;
}

/** A keyword that is not here could be a rule the page leaves out, so it fails the build. */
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

/** One form that a value can take, and the variant of an enclosing object that it belongs to. */
interface Form {
  readonly schema: Schema;
  readonly when?: string | undefined;
}

/** Such as `location` is `"local"`: the property with one value that names a variant. */
const variantName = ({ properties }: Schema) => {
  for (const [name, { enum: values }] of Object.entries(properties ?? {})) {
    if (values?.length === 1) return `\`${name}\` is \`${json(values[0])}\``;
  }
  return undefined;
};

const formsOf = ({ schema, when }: Form): Form[] => {
  const extra = Object.keys(schema).filter((key) => !known.has(key));
  if (extra.length > 0) throw new Error(`Unknown schema keyword: ${extra.join(", ")}`);
  if (!schema.anyOf) return [{ schema, when }];
  return schema.anyOf.flatMap((each) => formsOf({ schema: each, when: variantName(each) ?? when }));
};

const typeName = (schema: Schema): string => {
  if (schema.enum) return schema.enum.map((value) => `\`${json(value)}\``).join(", ");
  const limits = [
    schema.minimum !== undefined && schema.minimum > Number.MIN_SAFE_INTEGER
      ? `at least ${schema.minimum}`
      : "",
    schema.exclusiveMinimum !== undefined ? `above ${schema.exclusiveMinimum}` : "",
    schema.maximum !== undefined && schema.maximum < Number.MAX_SAFE_INTEGER
      ? `at most ${schema.maximum}`
      : "",
    schema.minLength || schema.minItems || schema.minProperties ? "not empty" : "",
  ].filter(Boolean);
  const name =
    schema.type === "array" && schema.items
      ? `list of ${typeName(schema.items)}`
      : (schema.type ?? "any");
  return limits.length > 0 ? `${name}, ${limits.join(", ")}` : name;
};

const fields: string[][] = [];

/** Adds a row for each field under `path`, which takes any of `forms`. */
const walk = (path: string, forms: readonly Form[]) => {
  const objects = forms.filter(({ schema }) => schema.properties);
  const names = [...new Set(objects.flatMap(({ schema }) => Object.keys(schema.properties ?? {})))];
  const properties = names.map((name) => {
    const present = objects.filter(({ schema }) => schema.properties?.[name]);
    const children = present.flatMap(({ schema, when }) =>
      formsOf({ schema: schema.properties?.[name] as Schema, when }),
    );
    const required = present.filter(({ schema }) => schema.required?.includes(name)).length;
    // Forms of one variant, such as `env` and `file`, need no note.
    const only =
      present.every(({ when }) => when) &&
      objects.some(({ when }) => !present.some((other) => other.when === when))
        ? `Only when ${[...new Set(present.map(({ when }) => when))].join(" or ")}`
        : "";
    return {
      name,
      children,
      only,
      required:
        required === objects.length || (only && required === present.length)
          ? "yes"
          : required === 0
            ? "no"
            : required === present.length
              ? "in that form"
              : "in some forms",
    };
  });
  // Fields of the same shape, such as the default Failure kinds, share their rows.
  const groups: (typeof properties)[] = [];
  for (const property of properties) {
    const same = groups.find(([first]) =>
      isDeepStrictEqual(
        [first?.children, first?.required, first?.only],
        [property.children, property.required, property.only],
      ),
    );
    if (same) same.push(property);
    else groups.push([property]);
  }
  for (const group of groups) {
    const [{ children, required, only }] = group as [(typeof properties)[number]];
    const joined = group.map(({ name }) => name).join(", ");
    const name = group.length > 1 ? `{${joined}}` : joined;
    const child = path ? `${path}.${name}` : name;
    add(child, children, required, only);
  }
  const extra = forms.flatMap(({ schema, when }) =>
    typeof schema.additionalProperties === "object"
      ? formsOf({ schema: schema.additionalProperties, when })
      : [],
  );
  if (extra.length > 0) add(`${path}.<name>`, extra, "no", "");
};

const add = (path: string, forms: readonly Form[], required: string, note: string) => {
  const types = [...new Set(forms.map(({ schema }) => typeName(schema)))];
  fields.push([`\`${path}\``, cell(types.join(" or ")), required, note]);
  walk(path, forms);
  const items = forms.flatMap(({ schema, when }) =>
    schema.items ? formsOf({ schema: schema.items, when }) : [],
  );
  if (items.some(({ schema }) => schema.properties)) walk(`${path}[]`, items);
};

const schema: Schema = await Bun.file(join(pkg, "schema.json")).json();
if (Object.keys(schema.$defs ?? {}).length > 0) throw new Error("The schema has $defs");
walk("", formsOf({ schema }));

const config = `# Config reference

This page is generated from the [JSON Schema of config.json](${schemaPath}). For what each field does and its default, see [Config reference](index.md#config-reference) in the introduction. \`modelmatch config validate\` also checks rules that the schema can't hold. An unknown key is an error, except under \`adapters\`.

For editor completion, set \`"$schema"\` in your config.json to \`https://karma-craft.github.io/model-match/${schemaPath}\`, as the Home Manager module does. That copy follows the \`main\` branch, not the version you run, so your editor can offer a field your version rejects. For an exact match, point at the \`schema.json\` in your package instead. The router never fetches \`$schema\`: it validates with its built-in schema.

\`<name>\` stands for a name you choose.

${table(["Field", "Type", "Required", "Notes"], fields)}
`;

// The CLI contract.

interface Flag {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly type: string;
  readonly description?: string;
}
interface Command {
  readonly name: string;
  readonly description: string;
  readonly flags: readonly Flag[];
  readonly globalFlags?: readonly Flag[];
  readonly examples: readonly { readonly command: string; readonly description?: string }[];
  readonly subcommands: readonly Command[];
}

const described = Bun.spawn([join(pkg, "bin/modelmatch"), "schema", "--output", "json"], {
  stderr: "inherit",
});
const { data: cli } = (await new Response(described.stdout).json()) as {
  data: {
    commandTree: Command;
    agentDetection: { order: string[]; markers: string[] };
    exitCodes: { code: number; meaning: string }[];
    errorCodes: { code: string; exit_code: number; retryable: boolean; meaning: string }[];
  };
};
if ((await described.exited) !== 0) throw new Error("modelmatch schema failed");

const flags = (list: readonly Flag[]) =>
  table(
    ["Flag", "Type", "Meaning"],
    list.map(({ name, aliases, type, description }) => [
      [`--${name}`, ...aliases].map((flag) => `\`${flag}\``).join(", "),
      type,
      cell(description ?? ""),
    ]),
  );

const commands = (command: Command, path: string): string => {
  const own = [
    `### \`${path}\``,
    cell(command.description),
    command.flags.length > 0 ? flags(command.flags) : "",
    `\`\`\`sh\n${command.examples
      .map(({ command, description }) => (description ? `# ${description}\n${command}` : command))
      .join("\n")}\n\`\`\``,
  ];
  const children = command.subcommands.map((child) => commands(child, `${path} ${child.name}`));
  return [...own.filter(Boolean), ...children].join("\n\n");
};

const tree = cli.commandTree;
const contract = `# CLI contract

This page is generated from \`modelmatch schema\`, which also prints the JSON Schema of each command's output. \`modelmatch\` is read-only: it makes no LLM request and changes no session. Every command prints one envelope with \`schemaVersion\`, \`command\`, \`status\`, \`data\`, \`errors\` and \`warnings\`.

The output mode is decided by, in order: ${cli.agentDetection.order.join(", ")}. The environment markers are ${cli.agentDetection.markers.map((name) => `\`${name}\``).join(", ")}.

## Exit codes

${table(
  ["Exit code", "Meaning"],
  cli.exitCodes.map(({ code, meaning }) => [`\`${code}\``, cell(meaning)]),
)}

## Error codes

${table(
  ["Code", "Exit code", "Retryable", "When"],
  cli.errorCodes.map(({ code, exit_code, retryable, meaning }) => [
    `\`${code}\``,
    `\`${exit_code}\``,
    retryable ? "yes" : "no",
    cell(meaning),
  ]),
)}

## Flags of every command

${flags(tree.globalFlags ?? [])}

## Commands

${tree.subcommands.map((child) => commands(child, `${tree.name} ${child.name}`)).join("\n\n")}
`;

// The book.

const presetPage = [
  await markdown("presets/README.md"),
  ...(await Promise.all(
    presets.map(
      async (file) => `## ${file}\n\n\`\`\`json\n${await read(`presets/${file}`)}\`\`\`\n`,
    ),
  )),
].join("\n");

const recipeTitles = await Promise.all(
  recipes.map(async (file) => {
    const title = (await read(`docs/recipes/${file}`)).match(/^# (.+)$/m)?.[1];
    if (!title) throw new Error(`docs/recipes/${file} has no title`);
    return `  - [${title}](recipe-${file})`;
  }),
);

const book: Record<string, string> = {
  "book.toml": `[book]
title = "model-match"
language = "en"

[build]
create-missing = false
use-default-preprocessors = false

[output.html]
site-url = "/model-match/"
git-repository-url = "${repository}"
no-section-label = true
`,
  "src/SUMMARY.md": `# Summary

- [Introduction](index.md)
- [Glossary](glossary.md)
- [Config reference](config.md)
- [Home Manager options](home-manager.md)
- [Presets](presets.md)
- [Local server recipes](recipes.md)
${recipeTitles.join("\n")}
- [CLI contract](cli.md)
`,
  "src/index.md": await markdown("README.md"),
  "src/glossary.md": await markdown("GLOSSARY.md"),
  "src/config.md": config,
  "src/home-manager.md": `# Home Manager options

This page is generated from the module, \`homeModules.default\`. The [quick start](index.md#home-manager-quick-start) shows it in use.

${await Bun.file(optionsFile).text()}`,
  "src/presets.md": presetPage,
  "src/recipes.md": await markdown("docs/recipes/README.md"),
  "src/cli.md": contract,
  // mdBook copies what is not Markdown as it is, so this is the package's file byte for byte.
  [`src/${schemaPath}`]: await Bun.file(join(pkg, "schema.json")).text(),
};
for (const file of recipes) {
  book[`src/recipe-${file}`] = await markdown(`docs/recipes/${file}`);
}

for (const [path, text] of Object.entries(book)) {
  await mkdir(dirname(join(out, path)), { recursive: true });
  await Bun.write(join(out, path), text);
}
