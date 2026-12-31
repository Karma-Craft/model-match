// Fails on a known vulnerability in bun.lock. Dependabot has no security updates for Bun, so this
// is what reports one.
import { $ } from "bun";

await $`bun audit`;
