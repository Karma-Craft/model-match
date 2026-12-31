import { $ } from "bun";

await $`nix flake check --print-build-logs`;
