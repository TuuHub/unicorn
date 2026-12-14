#!/usr/bin/env node
// Builds evals/agent/claude-e1.ts at depth 2 (.wrangler/eval/) so migrations resolve, then runs it.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outfile = path.join(root, ".wrangler/eval/claude-e1.mjs");
await build({
  entryPoints: [path.join(root, "evals/agent/claude-e1.ts")],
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
