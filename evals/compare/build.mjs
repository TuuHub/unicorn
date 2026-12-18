#!/usr/bin/env node
// Bundles the comparison's stdio servers into .wrangler/compare/: the Moodle, Ed and OnTrack MCP
// servers built from their own source over the fake world, and the notes server that stands in
// for a client's own memory. The source servers come from sibling checkouts of moodle-cli,
// edstem-cli and ontrack-cli (COMPARE_SOURCES, default the folder holding this repo), each with
// its own node_modules (`npm ci` there), at the commits COMPARE_PINS lists.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sources = path.resolve(process.env.COMPARE_SOURCES ?? path.join(root, ".."));
const repos = { "@moodle-src": "moodle-cli", "@ed-src": "edstem-cli", "@ontrack-src": "ontrack-cli" };
const out = path.join(root, ".wrangler/compare");
mkdirSync(out, { recursive: true });

const pins = {};
for (const repo of Object.values(repos)) {
  const dir = path.join(sources, repo);
  if (!existsSync(path.join(dir, "src"))) throw new Error(`compare: ${dir} is missing; clone bunizao/${repo} next to this repo or set COMPARE_SOURCES.`);
  if (!existsSync(path.join(dir, "node_modules"))) throw new Error(`compare: run \`npm ci\` in ${dir} first.`);
  pins[repo] = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
}
writeFileSync(path.join(out, "pins.json"), `${JSON.stringify(pins, null, 2)}\n`);

const alias = Object.fromEntries(Object.entries(repos).map(([name, repo]) => [name, path.join(sources, repo, "src")]));
for (const name of ["moodle", "ed", "ontrack", "notes", "delta", "delta-history", "pass"]) {
  await build({
    entryPoints: [path.join(root, `evals/compare/stdio/${name}.ts`)],
    outfile: path.join(out, `${name}.mjs`),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    // The pass bundles unicorn's Worker code, which imports cloudflare:workers in places.
    alias: { ...alias, "cloudflare:workers": path.join(root, "server/stubs/cloudflare-workers.ts") },
    external: ["node:*"],
    banner: { js: "import { createRequire as __r } from 'node:module'; const require = __r(import.meta.url);" },
    logLevel: "warning",
  });
}
console.log(`compare: servers in ${path.relative(root, out)}; sources ${JSON.stringify(pins)}`);
