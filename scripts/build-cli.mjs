#!/usr/bin/env node
// Bundles src/cli into dist/unicorn.mjs: one file, no dependencies, runs on Node 22.
import { build } from "esbuild";
import { chmodSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outfile = path.join(root, "dist/unicorn.mjs");
const versionOf = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8")).version;
await build({ entryPoints: [path.join(root, "src/cli/main.ts")], outfile, bundle: true, platform: "node", format: "esm", target: "node22", define: { __VERSION__: JSON.stringify(versionOf("package.json")), __WRANGLER__: JSON.stringify(versionOf("node_modules/wrangler/package.json")) }, logLevel: "warning" });
chmodSync(outfile, 0o755);
