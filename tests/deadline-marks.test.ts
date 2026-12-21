import { describe, expect, it } from "vitest";
import { handleDeadlineMarkPost, loadDeadlineMarks, saveDeadlineMark, studentDeadlines } from "../src/deadline-marks";
import { createTestDb } from "./support/sqlite-d1";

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
  it("count a done deadline as handed in and keep an ignored one aside", async () => {
    const db = await createTestDb();
    await saveDeadlineMark(db, "moodle", "1", "done", NOW);
    await saveDeadlineMark(db, "moodle", "2", "ignored", NOW);
    const { shown, hidden } = await studentDeadlines(db, items);
    expect(shown.map((item) => item.itemId)).toEqual(["1", "3"]);
    expect(shown[0]).toMatchObject({ state: "done", markedBy: "done" });
    expect(shown[1]!.markedBy).toBeUndefined();
    expect(hidden).toEqual([items[1]]);
  });

  it("clears a mark and forgets marks older than half a year", async () => {
    const db = await createTestDb();
    await saveDeadlineMark(db, "moodle", "1", "done", new Date("2026-01-01T00:00:00Z"));
    await saveDeadlineMark(db, "moodle", "2", "done", NOW);
    await handleDeadlineMarkPost(db, form({ source: "moodle", itemId: "2", mark: "clear" }), NOW);
    expect(await loadDeadlineMarks(db)).toEqual({});
  });

  it("rejects an unknown mark", async () => {
    const response = await handleDeadlineMarkPost(await createTestDb(), form({ source: "moodle", itemId: "1", mark: "delete" }), NOW);
    expect(response.status).toBe(400);
  });
});
