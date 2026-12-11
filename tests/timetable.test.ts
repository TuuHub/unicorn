import { describe, expect, it } from "vitest";
import { feedUrl, handleTimetablePost, inferTermFromClasses, loadTimetable, parseIcs, refreshTimetableIfStale, timetableView, type TimetableClass } from "../src/timetable";
import { createTestDb } from "./support/sqlite-d1";

const ZONE = "Australia/Melbourne";
const NOW = new Date("2026-08-20T00:00:00.000Z");
const FROM = Date.parse("2026-01-01T00:00:00Z");
const TO = Date.parse("2027-01-01T00:00:00Z");

// The shape Allocate+ and most timetable feeds use: a weekly series in the local zone with a
// week skipped for the break, one class moved and one cancelled.
const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VTIMEZONE",
  "TZID:Australia/Melbourne",
  "BEGIN:STANDARD",
  "DTSTART:19700405T030000",
  "END:STANDARD",
  "END:VTIMEZONE",
  "BEGIN:VEVENT",
  "UID:fit2004-lec",
  "SUMMARY:FIT2004_S2-CL_ON-CAMPUS Lecture 01",
  "LOCATION:CL_33 Innovation Walk\\, LTB/G81",
  "DTSTART;TZID=Australia/Melbourne:20260728T100000",
  "DTEND;TZID=Australia/Melbourne:20260728T115000",
  "RRULE:FREQ=WEEKLY;COUNT=13",
  "EXDATE;TZID=Australia/Melbourne:20260929T100000",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:fit2004-lec",
  "RECURRENCE-ID;TZID=Australia/Melbourne:20260811T100000",
  "SUMMARY:FIT2004_S2-CL_ON-CAMPUS Lecture 01",
  "DTSTART;TZID=Australia/Melbourne:20260812T140000",
  "DTEND;TZID=Australia/Melbourne:20260812T155000",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:mat1830-tut",
  "SUMMARY:MAT1830 Tutorial 04",
  "DTSTART:20260730T030000Z",
  "DURATION:PT1H",
  "RRULE:FREQ=WEEKLY;UNTIL=20261023T000000Z;BYDAY=TH",
  "STATUS:CANCELLED",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:fit3171-wk",
  "SUMMARY:FIT3171 Workshop",
  "DTSTART;TZID=Australia/Melbourne:20260731T090000",
  "DTEND;TZID=Australia/Melbourne:20260731T110000",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

describe("parseIcs", () => {
  const classes = parseIcs(ICS, ZONE, FROM, TO);
  const lectures = classes.filter((c) => c.unit === "FIT2004");

  it("expands a weekly series, skips EXDATE and applies a moved occurrence", () => {
    expect(lectures).toHaveLength(12);
    expect(lectures[0]).toMatchObject({ kind: "Lecture", start: "2026-07-28T00:00:00.000Z", end: "2026-07-28T01:50:00.000Z", location: "CL_33 Innovation Walk, LTB/G81" });
    // 11 August moved to Wednesday 12 August, 2 pm.
    expect(lectures.some((c) => c.start === "2026-08-11T00:00:00.000Z")).toBe(false);
    expect(lectures.some((c) => c.start === "2026-08-12T04:00:00.000Z")).toBe(true);
    // The break week (29 September) is skipped.
    expect(lectures.some((c) => c.start.startsWith("2026-09-29"))).toBe(false);
  });

  it("keeps the wall-clock time across the October daylight-saving change", () => {
    // From 4 October Melbourne is UTC+11, so 10 am is 23:00 UTC the day before.
    expect(lectures.at(-1)!.start).toBe("2026-10-19T23:00:00.000Z");
  });

  it("drops cancelled series and reads single events", () => {
    expect(classes.some((c) => c.unit === "MAT1830")).toBe(false);
    expect(classes.find((c) => c.unit === "FIT3171")).toMatchObject({ kind: "Workshop", start: "2026-07-30T23:00:00.000Z" });
  });
});

describe("inferTermFromClasses", () => {
  it("reads week 1, the teaching weeks and the break off the timetable", () => {
    const classes = parseIcs(ICS, ZONE, FROM, TO);
    expect(inferTermFromClasses(classes, ZONE, "2026-08-20")).toEqual({ start: "2026-07-27", weeks: 12, breaks: [{ after: 9, weeks: 1 }] });
  });

  it("picks the semester around today when the feed holds two", () => {
    const at = (day: string): TimetableClass => ({ id: day, title: "X", unit: null, kind: null, start: `${day}T00:00:00.000Z`, end: `${day}T01:00:00.000Z`, location: null });
    const s1 = ["2026-03-03", "2026-03-10", "2026-03-17", "2026-03-24"];
    const s2 = ["2026-07-28", "2026-08-04", "2026-08-18", "2026-08-25"];
    expect(inferTermFromClasses([...s1, ...s2].map(at), ZONE, "2026-08-20")).toEqual({ start: "2026-07-27", weeks: 4, breaks: [{ after: 2, weeks: 1 }] });
    expect(inferTermFromClasses(s1.map(at), ZONE, "2026-03-20")?.start).toBe("2026-03-02");
  });

  it("is null with too few weeks to go on", () => {
    expect(inferTermFromClasses([], ZONE, "2026-08-20")).toBeNull();
  });
});

describe("feedUrl", () => {
  it("turns webcal into https and refuses plain http", () => {
    expect(feedUrl("webcal://example.edu/feed.ics?token=abc").toString()).toBe("https://example.edu/feed.ics?token=abc");
    expect(() => feedUrl("http://example.edu/feed.ics")).toThrow(/https/);
    expect(() => feedUrl("not a link")).toThrow(/link/);
  });
});

describe("handleTimetablePost", () => {
  const fetcher = (async () => new Response(ICS, { status: 200 })) as unknown as typeof fetch;

  it("imports a linked feed and never sends the link back", async () => {
    const db = await createTestDb();
    const res = await handleTimetablePost(db, form({ url: "webcal://timetable.example.edu/feed/secret-token.ics" }), NOW, ZONE, fetcher);
    const text = await res.text();
    const body = JSON.parse(text) as { ok: boolean; timetable: { source: { kind: string; label: string }; classes: unknown[] } };

    expect(body.ok).toBe(true);
    expect(body.timetable.source).toEqual({ kind: "url", label: "timetable.example.edu" });
    expect(body.timetable.classes.length).toBeGreaterThan(10);
    expect(text).not.toContain("secret-token");
    expect((await loadTimetable(db))?.source).toEqual({ kind: "url", url: "https://timetable.example.edu/feed/secret-token.ics" });
  });

  it("imports a file, and removes the timetable on clear", async () => {
    const db = await createTestDb();
    const res = await handleTimetablePost(db, form({ ics: ICS, name: "timetable.ics" }), NOW, ZONE);
    expect(((await res.json()) as { timetable: { source: unknown } }).timetable.source).toEqual({ kind: "file", label: "timetable.ics" });

    await handleTimetablePost(db, form({ clear: "1" }), NOW, ZONE);
    expect(await loadTimetable(db)).toBeNull();
  });

  it("explains what went wrong instead of saving", async () => {
    const db = await createTestDb();
    const notCalendar = await handleTimetablePost(db, form({ ics: "hello", name: "x.ics" }), NOW, ZONE);
    expect(notCalendar.status).toBe(400);
    const gone = await handleTimetablePost(db, form({ url: "https://x.example/feed" }), NOW, ZONE, (async () => new Response("", { status: 404 })) as unknown as typeof fetch);
    expect(((await gone.json()) as { error: string }).error).toMatch(/404/);
    expect(await loadTimetable(db)).toBeNull();
  });
});

describe("refreshTimetableIfStale", () => {
  it("fetches a linked feed again after 12 hours and keeps the old copy when it fails", async () => {
    const db = await createTestDb();
    const ok = (async () => new Response(ICS)) as unknown as typeof fetch;
    await handleTimetablePost(db, form({ url: "https://x.example/feed.ics" }), NOW, ZONE, ok);

    expect(await refreshTimetableIfStale(db, new Date(NOW.getTime() + 3_600_000), ZONE, ok)).toBe(false);
    const later = new Date(NOW.getTime() + 13 * 3_600_000);
    expect(await refreshTimetableIfStale(db, later, ZONE, (async () => new Response("", { status: 500 })) as unknown as typeof fetch)).toBe(false);
    expect((await loadTimetable(db))?.importedAt).toBe(NOW.toISOString());
    expect(await refreshTimetableIfStale(db, later, ZONE, ok)).toBe(true);
    expect((await loadTimetable(db))?.importedAt).toBe(later.toISOString());
  });
});

describe("timetableView", () => {
  it("is null without a timetable", () => {
    expect(timetableView(null, NOW)).toBeNull();
  });
});
