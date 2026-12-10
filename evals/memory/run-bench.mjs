#!/usr/bin/env node
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// Depth 2 from repo root matches tests/support/sqlite-d1.ts so ../../migrations resolves cleanly.
const outfile = path.join(root, ".wrangler/bench/memory-bench.mjs");

await build({
  entryPoints: [path.join(root, "evals/memory/benchmark.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  alias: { "cloudflare:workers": path.join(root, "server/stubs/cloudflare-workers.ts") },
  external: ["node:*"],
  banner: {
    js: "import { createRequire as __benchRequire } from 'node:module'; const require = __benchRequire(import.meta.url);",
  },
  logLevel: "warning",
});

execFileSync(process.execPath, [outfile], { stdio: "inherit", cwd: root });
