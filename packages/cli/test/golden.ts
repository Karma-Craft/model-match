import { expect } from "bun:test";
import { join } from "node:path";
import Ajv from "ajv/dist/2020.js";
import { makeHome } from "./modelmatch.ts";

const golden = (name: string) => join(import.meta.dir, "golden", `${name}.json`);

/** `UPDATE_GOLDEN=1` writes the files anew. Read the diff: it is the change to the contract. */
export const matchGolden = async (name: string, value: unknown) => {
  if (process.env.UPDATE_GOLDEN) {
    await Bun.write(golden(name), `${JSON.stringify(value, null, 2)}\n`);
  }
  expect(value).toEqual(await Bun.file(golden(name)).json());
};

/** Checks an envelope against the schemas that `modelmatch schema` prints. */
export const assertSchema = async (envelope: { command: string }) => {
  const { envelope: printed } = await (await makeHome()).json(["schema"]);
  const schema = printed.data.outputs[envelope.command];
  const validate = new Ajv({ strict: false }).compile(schema);
  validate(envelope);
  expect(validate.errors).toBeNull();
};
