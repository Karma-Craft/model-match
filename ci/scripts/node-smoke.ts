import { $ } from "bun";

// One Effect for the bundle and the smoke run: a Schema from one copy fails in another.
await $`bun build packages/core/src/index.ts --external effect --target node --format esm --outdir packages/core/dist`;
await $`node packages/core/test/node-smoke.mjs`;
