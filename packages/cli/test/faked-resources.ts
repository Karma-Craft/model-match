// `modelmatch` on a machine that has the Resources in TEST_RESOURCES.
import { Resources } from "@model-match/core";
import { Effect, Layer } from "effect";
import { main } from "../src/cli.ts";

const snapshot = JSON.parse(process.env.TEST_RESOURCES ?? "{}");

await main(process.argv.slice(2), Layer.succeed(Resources, { read: Effect.succeed(snapshot) }));
