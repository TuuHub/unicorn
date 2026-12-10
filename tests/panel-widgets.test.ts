import { describe, expect, it } from "vitest";
import { EMPTY_WIDGETS, NOTES_LIMIT, handleWidgetsPost, inferTermStart, loadWidgetState, mondayOf, parseWidgetState } from "../src/panel-widgets";
import { parseBoard } from "../src/panel-board";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2026-12-10T22:00:00.000Z");
const ZONE = "Australia/Melbourne";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

async function post(db: D1Database, fields: Record<string, string>) {
  const res = await handleWidgetsPost(db, form(fields), NOW, ZONE, async () => "S2 2026");
  return { status: res.status, body: (await res.json()) as { ok: boolean; error?: string; widgets?: { notes: string; term: { start: string | null; source: string | null; weeks: number; breakAfter: number | null; name: string | null } } } };
}

async function addMoodleUnit(db: D1Database, id: string, code: string, startsAt: string) {
  await db
    .prepare("INSERT INTO items (source, item_id, kind, title, timestamp, raw_json, created_at, updated_at) VALUES ('campus-moodle', ?, 'course', ?, ?, '{}', ?, ?)")
    .bind(id, `${code} unit`, startsAt, startsAt, startsAt)
    .run();
  await db
    .prepare("INSERT INTO facets (source, item_id, type, data_json, capabilities_json) VALUES ('campus-moodle', ?, 'course-identity', ?, '[]')")
    .bind(id, JSON.stringify({ platform: "moodle", code, status: "active" }))
    .run();
}

describe("parseWidgetState", () => {
  it("keeps valid values and drops the rest", () => {
    expect(parseWidgetState({ notes: "hi", term: { start: "2026-07-27", weeks: 12, breakAfter: 6 } }).term).toEqual({ start: "2026-07-27", weeks: 12, breakAfter: 6 });
    expect(parseWidgetState({ term: { start: "2026-02-30", weeks: 99, breakAfter: 40 } }).term).toEqual({ start: null, weeks: 12, breakAfter: null });
    expect(parseWidgetState("nope")).toEqual(EMPTY_WIDGETS);
  });
});

describe("mondayOf", () => {
  it("moves any day to the Monday of its week", () => {
    expect(mondayOf("2026-07-29")).toBe("2026-07-27");
    expect(mondayOf("2026-07-27")).toBe("2026-07-27");
    expect(mondayOf("2026-08-02")).toBe("2026-07-27");
  });
});

describe("handleWidgetsPost", () => {
  it("saves notes and keeps the term as it was", async () => {
    const db = await createTestDb();
    await post(db, { termStart: "2026-07-27" });
    const { body } = await post(db, { notes: "Room 7.84, bring laptop" });

    expect(body.ok).toBe(true);
    expect(body.widgets?.notes).toBe("Room 7.84, bring laptop");
    const saved = await loadWidgetState(db);
    expect(saved.notes).toBe("Room 7.84, bring laptop");
    expect(saved.notesUpdatedAt).toBe(NOW.toISOString());
    expect(saved.term.start).toBe("2026-07-27");
  });

  it("refuses notes over the limit and saves nothing", async () => {
    const db = await createTestDb();
    const { status } = await post(db, { notes: "x".repeat(NOTES_LIMIT + 1) });

    expect(status).toBe(400);
    expect((await loadWidgetState(db)).notes).toBe("");
  });

  it("snaps the start to its Monday and keeps the break inside the teaching weeks", async () => {
    const db = await createTestDb();
    const { body } = await post(db, { termStart: "2026-07-29", termWeeks: "12", termBreak: "6" });

    expect(body.widgets?.term).toEqual({ start: "2026-07-27", source: "you", weeks: 12, breakAfter: 6, name: "S2 2026" });
    const shorter = await post(db, { termWeeks: "5" });
    expect(shorter.body.widgets?.term.breakAfter).toBeNull();
  });

  it("goes back to Moodle's date when the start is cleared", async () => {
    const db = await createTestDb();
    await addMoodleUnit(db, "course:1", "FIT2004_S2_2026", "2026-07-26T14:00:00.000Z");
    await post(db, { termStart: "2026-08-03" });
    const { body } = await post(db, { termStart: "" });

    expect(body.widgets?.term.start).toBe("2026-07-27");
    expect(body.widgets?.term.source).toBe("moodle");
  });

  it("rejects a date that does not exist", async () => {
    const db = await createTestDb();
    const { status, body } = await post(db, { termStart: "2026-13-01" });

    expect(status).toBe(400);
    expect(body.ok).toBe(false);
  });
});

describe("inferTermStart", () => {
  it("takes the Monday most of this term's Moodle units start on, in the student's zone", async () => {
    const db = await createTestDb();
    // Midnight Monday 27 July in Melbourne is Sunday afternoon in UTC.
    await addMoodleUnit(db, "course:1", "FIT2004_S2_2026", "2026-07-26T14:00:00.000Z");
    await addMoodleUnit(db, "course:2", "FIT3171_S2_2026", "2026-07-26T14:00:00.000Z");
    await addMoodleUnit(db, "course:3", "MAT1830_S2_2026", "2026-07-20T14:00:00.000Z");
    // Last semester's unit starts months earlier and does not count.
    await addMoodleUnit(db, "course:4", "FIT1008_S1_2026", "2026-03-01T13:00:00.000Z");

    expect(await inferTermStart(db, ZONE)).toBe("2026-07-27");
  });

  it("is null without Moodle units", async () => {
    const db = await createTestDb();
    expect(await inferTermStart(db, ZONE)).toBeNull();
  });
});

describe("board sizes", () => {
  it("accepts the compact size and the new widgets", () => {
    expect(parseBoard([{ id: "clock", size: "xs" }, { id: "notes", size: "xs" }, { id: "calendar", size: "s" }])).toEqual([
      { id: "clock", size: "xs" },
      { id: "notes", size: "xs" },
      { id: "calendar", size: "s" },
    ]);
  });
});
