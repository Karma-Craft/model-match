import { $ } from "bun";

await $`biome lint --error-on-warnings`;
await $`actionlint`;
await $`zizmor --offline .`;
