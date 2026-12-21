// Seeds the local wrangler D1 with a made-up semester (scripts/seed), so the panel can be worked on
// without anyone's own data.
//
//   npm run seed:local            (after `wrangler d1 migrations apply unicorn --local`)

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { wrapSqliteD1 } from "./support/sqlite-d1";
import { seedSemester } from "./seed/seed";

function localDatabasePath(): string {
  const dir = join(process.cwd(), ".wrangler/state/v3/d1/miniflare-D1DatabaseObject");
  const file = readdirSync(dir).find((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite");
  if (!file) throw new Error(`No local D1 under ${dir}; run: npx wrangler d1 migrations apply unicorn --local`);
  return join(dir, file);
}

const result = await seedSemester(wrapSqliteD1(new DatabaseSync(localDatabasePath())));
console.log("seeded", result);
