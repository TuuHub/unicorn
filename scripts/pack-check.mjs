#!/usr/bin/env node
// Asserts the npm tarball carries what `unicorn` and `unicorn setup` need, and nothing private.

import { execFileSync } from "node:child_process";

const [pack] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { encoding: "utf8" }));
const files = new Set(pack.files.map((file) => file.path));
const required = ["dist/unicorn.mjs", "package.json", "wrangler.jsonc", "src/index.ts", "src/cli/main.ts", "scripts/setup.mjs", "migrations/0001_initial.sql", "README.md", "LICENSE"];
const missing = required.filter((path) => !files.has(path));
const forbidden = [...files].filter((path) => /(^|\/)\.dev\.vars|(^|\/)\.env|\.local$|^tests\/|^evals\/|^server\/|^docs\//.test(path));
if (missing.length || forbidden.length) {
  if (missing.length) console.error(`missing from the tarball: ${missing.join(", ")}`);
  if (forbidden.length) console.error(`must not ship: ${forbidden.join(", ")}`);
  process.exit(1);
}
console.log(`${pack.name}@${pack.version}: ${pack.entryCount} files, ${(pack.size / 1024).toFixed(0)} KiB packed`);
