import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { wrapSqliteD1 } from "../server/sqlite-d1";
import { applyDeadlineMarks, handleDeadlineMarkPost, loadDeadlineMarks, saveDeadlineMark } from "../src/deadline-marks";

const MIGRATIONS_DIR = path.join(import.meta.dirname, "..", "migrations");

function openDb(): D1Database {
  const raw = new DatabaseSync(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    raw.exec(readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
  }
  return wrapSqliteD1(raw);
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const NOW = new Date("2026-12-09T09:00:00Z");
const items = [
  { source: "moodle", itemId: "1", title: "Quiz 8", state: null },
  { source: "moodle", itemId: "2", title: "Attendance", state: null },
  { source: "ed", itemId: "3", title: "Lab 10", state: null },
];

describe("deadline marks", () => {
  it("drops ignored deadlines and counts done ones as handed in", async () => {
    const db = openDb();
    await saveDeadlineMark(db, "moodle", "1", "done", NOW);
    await saveDeadlineMark(db, "moodle", "2", "ignored", NOW);
    const out = applyDeadlineMarks(items, await loadDeadlineMarks(db));
    expect(out.map((i) => i.itemId)).toEqual(["1", "3"]);
    expect(out[0]).toMatchObject({ state: "done", markedBy: "done" });
    expect(out[1].markedBy).toBeUndefined();
  });

  it("clears a mark and forgets marks older than half a year", async () => {
    const db = openDb();
    await saveDeadlineMark(db, "moodle", "1", "done", new Date("2026-01-01T00:00:00Z"));
    await saveDeadlineMark(db, "moodle", "2", "done", NOW);
    await handleDeadlineMarkPost(db, form({ source: "moodle", itemId: "2", mark: "clear" }), NOW);
    expect(await loadDeadlineMarks(db)).toEqual({});
  });

  it("rejects an unknown mark", async () => {
    const res = await handleDeadlineMarkPost(openDb(), form({ source: "moodle", itemId: "1", mark: "delete" }), NOW);
    expect(res.status).toBe(400);
  });
});
