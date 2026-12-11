import { describe, expect, it } from "vitest";
import { EMPTY_WIDGETS, NOTES_LIMIT, handleWidgetsPost, inferTermStart, loadWidgetState, mondayOf, parseWidgetState, resolveTerm, type TermView } from "../src/panel-widgets";
import { loadTimetable } from "../src/timetable";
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
  const res = await handleWidgetsPost(db, form(fields), NOW, async (state) => resolveTerm(db, state, await loadTimetable(db), ZONE, NOW, "S2 2026"));
  return { status: res.status, body: (await res.json()) as { ok: boolean; error?: string; widgets?: { notes: string; term: TermView } } };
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
    expect(parseWidgetState({ notes: "hi", term: { start: "2026-07-27", weeks: 13, breaks: [{ after: 9, weeks: 2 }, { after: 40, weeks: 1 }], swotWeeks: 1, examWeeks: 3 } }).term).toEqual({
      start: "2026-07-27",
      weeks: 13,
      breaks: [{ after: 9, weeks: 2 }],
      swotWeeks: 1,
      examWeeks: 3,
    });
    expect(parseWidgetState({ term: { start: "2026-02-30", weeks: 99, breaks: "x", examWeeks: 9 } }).term).toEqual({ start: null, weeks: null, breaks: null, swotWeeks: null, examWeeks: null });
    expect(parseWidgetState("nope")).toEqual(EMPTY_WIDGETS);
  });

  it("reads the first version's one-week break", () => {
    expect(parseWidgetState({ term: { start: "2026-07-27", weeks: 12, breakAfter: 6 } }).term).toMatchObject({ weeks: null, breaks: [{ after: 6, weeks: 1 }] });
    expect(parseWidgetState({ term: { start: null, weeks: 12, breakAfter: null } }).term).toMatchObject({ weeks: null, breaks: null });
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

  it("snaps the start to its Monday and keeps breaks inside the teaching weeks", async () => {
    const db = await createTestDb();
    const { body } = await post(db, { termStart: "2026-07-29", termWeeks: "12", termBreaks: JSON.stringify([{ after: 9, weeks: 2 }, { after: 6, weeks: 1 }]) });

    expect(body.widgets?.term).toMatchObject({ start: "2026-07-27", source: "you", weeks: 12, breaks: [{ after: 6, weeks: 1 }, { after: 9, weeks: 2 }], name: "S2 2026" });
    const shorter = await post(db, { termWeeks: "8" });
    expect(shorter.body.widgets?.term.breaks).toEqual([{ after: 6, weeks: 1 }]);
  });

  it("keeps worked-out values until the student sets them, and forgets all of them on reset", async () => {
    const db = await createTestDb();
    const first = await post(db, { termStart: "2026-07-27" });
    expect(first.body.widgets?.term).toMatchObject({ weeks: 12, breaks: [], swotWeeks: 1, examWeeks: 3 });
    expect(first.body.widgets?.term.set).toEqual({ start: true, weeks: false, breaks: false, swotWeeks: false, examWeeks: false });

    const exams = await post(db, { termExams: "2", termSwot: "0" });
    expect(exams.body.widgets?.term).toMatchObject({ swotWeeks: 0, examWeeks: 2 });

    const reset = await post(db, { termReset: "1" });
    expect(reset.body.widgets?.term).toMatchObject({ start: null, source: null, swotWeeks: 1, examWeeks: 3 });
  });

  it("rejects teaching weeks out of range and breaks that are not JSON", async () => {
    const db = await createTestDb();
    expect((await post(db, { termWeeks: "40" })).status).toBe(400);
    expect((await post(db, { termBreaks: "after 9" })).status).toBe(400);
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

describe("widget options", () => {
  it("saves one widget's options at a time and drops anything that isn't a short flat value", async () => {
    const db = await createTestDb();
    await post(db, { prefsFor: "clock", prefs: JSON.stringify({ hour12: false, seconds: true }) });
    await post(db, { prefsFor: "focus", prefs: JSON.stringify({ breakMin: 10, nested: { no: 1 }, "bad key": 1 }) });

    expect((await loadWidgetState(db)).prefs).toEqual({ clock: { hour12: false, seconds: true }, focus: { breakMin: 10 } });
    await post(db, { prefsFor: "clock", prefs: "{}" });
    expect((await loadWidgetState(db)).prefs).toEqual({ focus: { breakMin: 10 } });
    expect((await post(db, { prefsFor: "clock", prefs: "nope" })).status).toBe(400);
  });
});

describe("resolveTerm", () => {
  it("prefers the timetable's weeks and breaks to Moodle's start date", async () => {
    const db = await createTestDb();
    await addMoodleUnit(db, "course:1", "FIT2004_S2_2026", "2026-07-19T14:00:00.000Z");
    const classes = [];
    // Twelve teaching weeks from 27 July with a week off after week 9.
    for (let i = 0; i < 13; i++) {
      if (i === 9) continue;
      const day = new Date(Date.parse("2026-07-28T00:00:00.000Z") + i * 7 * 86_400_000).toISOString();
      classes.push({ id: String(i), title: "FIT2004 Lecture", unit: "FIT2004", kind: "Lecture", start: day, end: day, location: null });
    }
    const term = await resolveTerm(db, EMPTY_WIDGETS, { source: { kind: "demo" }, importedAt: NOW.toISOString(), classes }, ZONE, new Date("2026-08-20T00:00:00Z"), null);

    expect(term).toMatchObject({ start: "2026-07-27", source: "timetable", weeks: 12, breaks: [{ after: 9, weeks: 1 }] });
  });

  it("falls back to Moodle when there is no timetable", async () => {
    const db = await createTestDb();
    await addMoodleUnit(db, "course:1", "FIT2004_S2_2026", "2026-07-26T14:00:00.000Z");
    expect(await resolveTerm(db, EMPTY_WIDGETS, null, ZONE, NOW, null)).toMatchObject({ start: "2026-07-27", source: "moodle", weeks: 12, breaks: [] });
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
