import { $ } from "bun";

// The core has its own project, without Bun types.
await $`tsc --project packages/core`;
await $`tsc --project .`;
