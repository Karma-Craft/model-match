#!/usr/bin/env -S bun --no-env-file --config=/dev/null --tsconfig-override=/dev/null
// The flags keep Bun from reading `.env`, `bunfig.toml` and `tsconfig.json` of the folder that
// `modelmatch` runs in, which could run that folder's code or point it at another config.
import { main } from "./cli.ts";

await main(process.argv.slice(2));
