// Seeds the local wrangler D1 with the demo semester (src/demo/seed.ts), the same data the demo
// deployment reseeds itself with each day, so the panel can be worked on without production data.
//
//   npm run seed:local            (after `wrangler d1 migrations apply unicorn --local`)

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { wrapSqliteD1 } from "../server/sqlite-d1";
import { seedDemo } from "../src/demo/seed";

function localDatabasePath(): string {
  const dir = join(process.cwd(), ".wrangler/state/v3/d1/miniflare-D1DatabaseObject");
  const file = readdirSync(dir).find((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite");
  if (!file) throw new Error(`No local D1 under ${dir}; run: npx wrangler d1 migrations apply unicorn --local`);
  return join(dir, file);
}

const result = await seedDemo(wrapSqliteD1(new DatabaseSync(localDatabasePath())));
console.log("seeded", result);
