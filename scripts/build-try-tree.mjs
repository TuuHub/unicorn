#!/usr/bin/env node
// Bundles scripts/try-tree.ts into .wrangler/try/try-tree.mjs, runnable with plain `node`, the way
// build-server.mjs bundles the hosted server.

import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

await build({
  entryPoints: [path.join(root, "scripts/try-tree.ts")],
  // The migrations are read from ../../migrations relative to this file.
  outfile: path.join(root, ".wrangler/try/try-tree.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  alias: { "cloudflare:workers": path.join(root, "server/stubs/cloudflare-workers.ts") },
  external: ["node:*", "wrangler", "unpdf"],
  banner: { js: "import { createRequire as __unicornCreateRequire } from 'node:module'; const require = __unicornCreateRequire(import.meta.url);" },
  logLevel: "warning",
});
