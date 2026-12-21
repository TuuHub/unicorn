// GET /panel/export: everything unicorn keeps that isn't a copy of a site, as one JSON file. It
// also carries what older versions kept (memory, notes, plans, briefs), so a student who upgrades
// takes it along: those tables stay in the database, but nothing reads them any more.

const OLD_TABLES = ["memory_items", "memory_stores", "memory_history", "memory_candidates", "notebook", "plans", "briefs"];
const TABLES = ["me_page", "agent_log"];
/** The student's own settings; the rest are bookkeeping, or hold an address or a key. */
const SETTINGS = ["app", "notifications", "pass_policies", "overview_board", "overview_widgets", "deadline_marks"];

async function rows(db: D1Database, table: string): Promise<unknown[] | null> {
  // A table this deployment never had, or had under another version, is left out.
  return db.prepare(`SELECT * FROM ${table}`).all().then((result) => result.results, () => null);
}

export async function exportEverything(db: D1Database, now: Date, timeZone: string): Promise<Response> {
  const read = async (tables: string[]) => Object.fromEntries((await Promise.all(tables.map(async (table) => [table, await rows(db, table)] as const))).filter(([, found]) => found?.length));
  const [kept, before, settings] = await Promise.all([read(TABLES), read(OLD_TABLES), rows(db, "settings")]);
  const data = {
    exportedAt: now.toISOString(),
    note: "What unicorn keeps besides its copies of Moodle, Ed and OnTrack. Sign-ins and tokens are not included.",
    ...kept,
    settings: ((settings ?? []) as Array<{ key: string }>).filter((row) => SETTINGS.includes(row.key)),
    ...(Object.keys(before).length ? { olderVersions: before } : {}),
  };
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="unicorn-export-${now.toLocaleDateString("en-CA", { timeZone })}.json"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
