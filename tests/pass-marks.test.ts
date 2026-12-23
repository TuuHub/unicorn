import { beforeEach, describe, expect, it, vi } from "vitest";
import { KeptLists } from "../src/pass/lists";
import { lost, withMarkers } from "../src/pass/marks";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2027-03-02T01:00:00Z");
const assignment = (id: number, grade: string, more: object = {}) => ({ id, name: `A${id}`, type: "assign", grade, range: "0–10", ...more });
const grades = (items: object[]) => ({ grades: [{ code: "FIT2004", items }], returned: items.length });

let db: D1Database;
beforeEach(async () => {
  db = await createTestDb();
});

const items = (answer: unknown) => (answer as { grades: Array<{ items: Array<{ id: number; marker?: unknown }> }> }).grades[0]!.items;
const known = (answer: unknown) => items(answer).filter((item) => item.marker).map((item) => item.id);

describe("what the marker left", () => {
  it("looks up a few a page, those that lost the most first, and never the same twice", async () => {
    const list = grades([...Array.from({ length: 12 }, (_, index) => assignment(index + 1, (9 - index * 0.5).toFixed(2))), assignment(20, "10.00"), assignment(21, "-"), { ...assignment(22, "3.00"), type: "quiz" }]);
    const read = vi.fn(async (id: number) => ({ comments: `about ${id}`, files: [], criteria: [] }));
    const open = () => withMarkers(list, { db, read, now: () => NOW });
    const first = await open();
    expect(read).toHaveBeenCalledTimes(5);
    expect(known(first)).toEqual([8, 9, 10, 11, 12]);
    expect(known(await open())).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(known(await open())).toHaveLength(12);
    await open();
    expect(read).toHaveBeenCalledTimes(12);
    expect(new Set(read.mock.calls.map(([id]) => id)).size).toBe(12);
  });

  it("asks again when the mark changed, after a week, or when the page is asked for fresh", async () => {
    const read = vi.fn(async (_id: number) => ({ comments: "x" }));
    const open = (grade: string, more: object = {}) => withMarkers(grades([assignment(1, grade)]), { db, read, now: () => NOW, ...more });
    await open("5.00");
    await open("5.00");
    expect(read).toHaveBeenCalledTimes(1);
    await open("6.00");
    expect(read).toHaveBeenCalledTimes(2);
    await open("6.00", { live: true });
    expect(read).toHaveBeenCalledTimes(3);
    await open("6.00", { now: () => new Date(NOW.getTime() + 8 * 86_400_000) });
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("doesn't hold the page up when Moodle is slow, and leaves out what it could not read", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const slow = withMarkers(grades([assignment(1, "5.00")]), { db, read: () => new Promise((resolve) => (answer = resolve)), now: () => NOW, waitMs: 20 });
    expect(known(await slow)).toEqual([]);
    // What arrives late is there for the next page.
    answer({ comments: "late" });
    await vi.waitFor(async () => expect(known(await withMarkers(grades([assignment(1, "5.00")]), { db, read: async () => undefined, now: () => NOW }))).toEqual([1]));
    expect(known(await withMarkers(grades([assignment(2, "5.00")]), { db, read: () => Promise.reject(new Error("timeout")), now: () => NOW }))).toEqual([]);
  });

  it("goes with the sign-in", async () => {
    await withMarkers(grades([assignment(1, "5.00")]), { db, read: async () => ({ comments: "x" }), now: () => NOW });
    await new KeptLists(db, () => NOW).forget("moodle");
    expect((await db.prepare("SELECT COUNT(*) AS n FROM kept_lists").first<{ n: number }>())?.n).toBe(0);
  });

  it("knows how much of a mark was lost", () => {
    expect(lost({ grade: "10.00", range: "0–10" })).toBe(0);
    expect(lost({ grade: "7.50", range: "0–10" })).toBe(0.25);
    expect(lost({ grade: "-", range: "0–10" })).toBe(0);
    expect(lost({ grade: "Credit" })).toBe(1);
  });
});
