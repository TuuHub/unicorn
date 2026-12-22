#!/usr/bin/env node
// Bundles one of the comparison's entry points at depth 2 (.wrangler/compare/) so the migrations
// resolve as they do for the door bundle, then runs it: `node evals/compare/run.mjs <entry>`.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const entry = process.argv[2];
const outfile = path.join(root, `.wrangler/compare/${entry}.mjs`);
await build({
  entryPoints: [path.join(root, `evals/compare/${entry}.ts`)],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  alias: {
    "cloudflare:workers": path.join(root, "server/stubs/cloudflare-workers.ts"),
    // An Ed client that is not on npm yet, for fixtures that need a field it adds.
    ...(process.env.COMPARE_ED_CORE ? { "edstem-cli/core": path.resolve(process.env.COMPARE_ED_CORE) } : {}),
  },
  external: ["node:*", "esbuild"],
  banner: { js: "import { createRequire as __r } from 'node:module'; const require = __r(import.meta.url);" },
  logLevel: "warning",
});
execFileSync(process.execPath, [outfile, ...process.argv.slice(3)], { stdio: "inherit", cwd: root, env: process.env });
