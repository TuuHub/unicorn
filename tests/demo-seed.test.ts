import { describe, expect, it } from "vitest";
import { readAllMemory } from "../src/agent-memory";
import { reseedDemoIfStale, seedDemo, seedDemoVia } from "../src/demo/seed";
import { D1MemoryStore } from "../src/memory";
import { createTestDb, openRawSqlite, wrapSqliteD1 } from "./support/sqlite-d1";

const NOW = new Date("2026-10-15T01:00:00.000Z");

describe("demo seed", () => {
  it("builds a semester with deadlines ahead, grades, staff posts, plans and memory with history", async () => {
    const db = await createTestDb();
    const result = await seedDemo(db, NOW);
    expect(result.items).toBeGreaterThan(50);
    expect(result.changes).toBeGreaterThan(60);

    const types = await db.prepare("SELECT DISTINCT type FROM changes ORDER BY type").all<{ type: string }>();
    expect(types.results.map((row) => row.type)).toEqual(expect.arrayContaining(["deadline.changed", "grade.changed", "notice.posted", "state.changed", "content.changed"]));
    const due = await db.prepare("SELECT count(*) AS n FROM items WHERE kind = 'assessment' AND timestamp > ?").bind(NOW.toISOString()).first<{ n: number }>();
    expect(due!.n).toBeGreaterThanOrEqual(8);
    const courses = await db.prepare("SELECT DISTINCT course FROM items WHERE course IS NOT NULL ORDER BY course").all<{ course: string }>();
    expect(courses.results.map((row) => row.course)).toEqual(["FIT2004", "FIT2086", "FIT3171", "MAT1830"]);

    const views = await readAllMemory(new D1MemoryStore(db, () => NOW));
    const notes = views.find((view) => view.target === "notes")!;
    expect(views.find((view) => view.target === "user")!.items.length).toBe(5);
    expect(notes.items.some((item) => item.stale?.type === "deadline.changed")).toBe(true);
    expect(notes.items.some((item) => item.stale?.type === "content.changed")).toBe(true);
    expect(notes.items.some((item) => item.content.includes("Thursdays"))).toBe(true);
    expect(notes.items.some((item) => item.content === "Dislikes group work")).toBe(false);
    const memoryRows = await db.prepare("SELECT count(*) AS n FROM activity_log WHERE kind = 'memory'").first<{ n: number }>();
    expect(memoryRows!.n).toBeGreaterThanOrEqual(12);
    // The Activity page lists by id: ids follow time, and the undo still points at the undone write.
    const order = await db.prepare("SELECT count(*) AS n FROM activity_log a JOIN activity_log b ON b.id = a.id + 1 WHERE b.at < a.at").first<{ n: number }>();
    expect(order!.n).toBe(0);
    const undo = await db.prepare("SELECT json_extract(u.detail_json, '$.undo') AS target, t.actor FROM activity_log u JOIN activity_log t ON t.id = json_extract(u.detail_json, '$.undo') WHERE json_extract(u.detail_json, '$.undo') IS NOT NULL").first<{ actor: string }>();
    expect(undo?.actor).toBe("Codex");
  });

  it("reseeds only when the data is a day old", async () => {
    const db = await createTestDb();
    expect(await reseedDemoIfStale(db, NOW)).not.toBeNull();
    expect(await reseedDemoIfStale(db, new Date(NOW.getTime() + 3_600_000))).toBeNull();
    expect(await reseedDemoIfStale(db, new Date(NOW.getTime() + 86_400_000))).not.toBeNull();
  });

  it("builds in a scratch database and copies to the target in one batch of few queries", async () => {
    const target = await createTestDb();
    await target.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('sync_enabled', 'true', ?)").bind(NOW.toISOString()).run();
    await seedDemo(target, new Date(NOW.getTime() - 3 * 86_400_000));
    let queries = 0;
    const counted = new Proxy(target, {
      get(db, key) {
        if (key === "batch") return (statements: D1PreparedStatement[]) => ((queries += statements.length), db.batch(statements));
        if (key === "prepare") return (sql: string) => (queries++, db.prepare(sql));
        return Reflect.get(db, key);
      },
    });
    const scratch = wrapSqliteD1(await openRawSqlite());
    const result = await seedDemoVia(counted, scratch, NOW);
    expect(queries).toBeLessThan(150);

    const reference = await createTestDb();
    const expected = await seedDemo(reference, NOW);
    expect(result).toEqual(expected);
    for (const table of ["items", "facets", "changes", "activity_log", "memory_items", "memory_history", "briefs", "plans"]) {
      const count = async (db: D1Database) => (await db.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
      expect(await count(target)).toBe(await count(reference));
    }
    // FTS indexes follow through the triggers; other settings survive.
    const hits = await target.prepare("SELECT count(*) AS n FROM memory_items_fts WHERE memory_items_fts MATCH 'Thursdays'").first<{ n: number }>();
    expect(hits!.n).toBeGreaterThan(0);
    const items = await target.prepare("SELECT count(*) AS n FROM items_fts WHERE items_fts MATCH 'Dynamic'").first<{ n: number }>();
    expect(items!.n).toBeGreaterThan(0);
    expect(await target.prepare("SELECT key FROM settings WHERE key = 'sync_enabled'").first()).not.toBeNull();
    const views = await readAllMemory(new D1MemoryStore(target, () => NOW));
    expect(views.find((view) => view.target === "user")!.items.length).toBe(5);
  });
});
