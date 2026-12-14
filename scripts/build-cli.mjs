#!/usr/bin/env node
// Bundles the `unicorn` CLI (src/cli/main.ts) into dist/unicorn.mjs, the package's bin. Its
// dependencies stay external, so npm installs them once and the source cores' versions stay
// visible in package.json.

import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

await build({
  entryPoints: [path.join(root, "src/cli/main.ts")],
  outfile: path.join(root, "dist/unicorn.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  banner: { js: "#!/usr/bin/env node" },
  logLevel: "warning",
});
