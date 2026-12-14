#!/usr/bin/env node
// Bundles one experiment script (LLM-first Phase 0) at depth 2 (.wrangler/eval/) so migrations and
// JSON imports resolve, then runs it: `node evals/run-experiment.mjs evals/experiments/e2-perception.ts`.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entry = path.resolve(process.argv[2]);
const outfile = path.join(root, ".wrangler/eval", `${path.basename(entry, ".ts")}.mjs`);
await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  alias: { "cloudflare:workers": path.join(root, "server/stubs/cloudflare-workers.ts") },
  external: ["node:*", "esbuild"],
  banner: { js: "import { createRequire as __r } from 'node:module'; const require = __r(import.meta.url);" },
  logLevel: "warning",
});
execFileSync(process.execPath, [outfile], { stdio: "inherit", cwd: root, env: process.env });
