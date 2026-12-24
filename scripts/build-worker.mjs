#!/usr/bin/env node
// Bundles the Worker into dist/worker with the settings to deploy it, for `unicorn setup` and
// `unicorn upgrade` (src/cli/deploy.ts): the npm package carries it finished, so a student's
// computer builds nothing. The panel must be in dist/web already (npm run web:build).
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outdir = path.join(root, "dist/worker");
if (!existsSync(path.join(root, "dist/web/panel.html")) && !existsSync(path.join(root, "dist/web/panel/index.html"))) throw new Error("The panel isn't built. Run npm run web:build first.");

rmSync(outdir, { recursive: true, force: true });
execFileSync(process.execPath, [path.join(root, "node_modules/wrangler/bin/wrangler.js"), "deploy", "--dry-run", "--outdir", outdir], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
for (const extra of ["README.md", "index.js.map"]) rmSync(path.join(outdir, extra), { force: true });
const made = readdirSync(outdir);
if (made.join() !== "index.js") throw new Error(`The Worker is more than index.js now (${made.join(", ")}). Name the other modules in the settings below.`);

const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync(path.join(root, "wrangler.jsonc"), "utf8"));
if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
const { $schema, ...settings } = config;
const settled = {
  ...settings,
  main: "index.js",
  no_bundle: true,
  assets: { ...settings.assets, directory: "../web" },
  // Whose database it is, is found out on their account.
  d1_databases: settings.d1_databases.map(({ database_id, ...database }) => ({ ...database, migrations_dir: `../../${database.migrations_dir}` })),
};
writeFileSync(path.join(outdir, "wrangler.json"), `${JSON.stringify(settled, null, 2)}\n`);
