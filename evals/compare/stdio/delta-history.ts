// Arm F's history: the snapshot command run every day at 09:00 through the semester, as the
// agent's scheduler would, per variant. Writes .wrangler/compare/fixtures/delta-<variant>.json.
import { setWorldNow } from "./date-shim";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateWorld, LAST_SYNC, syncTimes } from "../semester";
import { VARIANTS } from "../variants";
import { loadStore, snapshot, type SourceName } from "./delta-core";

const out = path.join(process.cwd(), ".wrangler/compare/fixtures");
mkdirSync(out, { recursive: true });
const world = generateWorld();
for (const variant of Object.values(VARIANTS)) {
  if (variant.perception === false || variant.extraSyncs) continue;
  const store = loadStore(path.join(out, "__none__"));
  const times = syncTimes(variant.lastSync ?? LAST_SYNC);
  for (const [index, time] of times.entries()) {
    const expired = (source: SourceName) => {
      const since = (variant.expired as Partial<Record<string, string>> | undefined)?.[source];
      return since !== undefined && time >= since;
    };
    setWorldNow(time);
    await snapshot(store, world, time, expired, { baseline: index === 0 });
  }
  writeFileSync(path.join(out, `delta-${variant.id}.json`), JSON.stringify(store));
  console.log(JSON.stringify({ variant: variant.id, snapshots: times.length, records: Object.keys(store.records).length, logged: store.log.length }));
}
