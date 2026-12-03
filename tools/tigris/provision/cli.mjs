#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.mjs";
import { main } from "./main.mjs";

export async function runCli(argv = process.argv.slice(2), env = process.env) {
  const config = loadConfig(env, argv);
  return main(config);
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  runCli().catch((error) => {
    console.error(`[provision:v2] fatal ${String(error?.message || error).slice(0, 300)}`);
    process.exitCode = 1;
  });
}
