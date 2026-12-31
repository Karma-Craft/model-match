import { isAbsolute } from "node:path";
import { Schema } from "effect";

const VariableName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/, { expected: "the name of an environment variable" }),
);

const AbsolutePath = Schema.String.check(
  Schema.makeFilter((path: string) => isAbsolute(path), { expected: "an absolute path" }),
);

/** Points at a secret instead of holding it: there is no plain-string form. */
export const SecretRef = Schema.Union([
  Schema.Struct({ env: VariableName }),
  Schema.Struct({ file: AbsolutePath }),
]).annotate({ expected: '{ "env": "NAME" } or { "file": "/abs/path" }' });
export type SecretRef = typeof SecretRef.Type;
