import { describe, expect, it } from "vitest";
import { readAllMemory } from "../src/agent-memory";
import { reseedDemoIfStale, seedDemo } from "../src/demo/seed";
import { D1MemoryStore } from "../src/memory";
import { createTestDb } from "./support/sqlite-d1";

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
  });

  it("reseeds only when the data is a day old", async () => {
    const db = await createTestDb();
    expect(await reseedDemoIfStale(db, NOW)).not.toBeNull();
    expect(await reseedDemoIfStale(db, new Date(NOW.getTime() + 3_600_000))).toBeNull();
    expect(await reseedDemoIfStale(db, new Date(NOW.getTime() + 86_400_000))).not.toBeNull();
  });
});
