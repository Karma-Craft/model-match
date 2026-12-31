import { $ } from "bun";

await $`bun build packages/core/src/index.ts --target node --format esm --outdir packages/core/dist`;
await $`node packages/core/test/node-smoke.mjs`;
