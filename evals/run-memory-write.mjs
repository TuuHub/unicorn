#!/usr/bin/env node
// Builds and executes evals/memory-write-runner.ts at depth 2 (.wrangler/eval/)
// so tests/support/sqlite-d1.ts resolves ../../migrations cleanly.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outfile = path.join(root, ".wrangler/eval/memory-write-runner.mjs");

await build({
  entryPoints: [path.join(root, "evals/memory-write-runner.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  alias: { "cloudflare:workers": path.join(root, "server/stubs/cloudflare-workers.ts") },
  external: ["node:*", "esbuild"],
  banner: {
    js: "import { createRequire as __runnerRequire } from 'node:module'; const require = __runnerRequire(import.meta.url);",
  },
  logLevel: "warning",
});

execFileSync(process.execPath, [outfile, ...process.argv.slice(2)], { stdio: "inherit", cwd: root });
