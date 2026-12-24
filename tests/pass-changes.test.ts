import { beforeEach, describe, expect, it } from "vitest";
import { ingestFiles, type PulledFile } from "../src/kernel/item-files";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { labelStructure } from "../src/kernel/courses";
import { Kernel } from "../src/kernel/kernel";
import type { Facet, ItemInput } from "../src/kernel/types";
import { changesTo, listChanges } from "../src/pass/changes";
import { createTestDb } from "./support/sqlite-d1";

const MOODLE = "https://learning.example.edu";
const NOW = "2027-03-10T00:00:00.000Z"; // Wed 11:00 in Melbourne

const member = (course: number): Facet => ({ type: "course-membership", data: { course: `course:${course}` }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] });

const course = (source: string, id: number, code: string): ItemInput => ({
  id: `course:${id}`,
  source,
  kind: "course",
  title: `${code} Algorithms`,
  timestamp: "2027-03-01T00:00:00.000Z",
  raw: {},
  facets: [{ type: "course-identity", data: { platform: "x", platformId: String(id), code, status: "active" }, capabilities: [] }],
});

const assignment = (due: string, body = "Write 500 words about graphs.", more: Partial<ItemInput> = {}): ItemInput => ({
  id: "assessment:900",
  source: "campus-moodle",
  kind: "assessment",
  title: "Assignment 1 is due",
  timestamp: due,
  url: `${MOODLE}/mod/assign/view.php?id=42`,
  body,
  raw: {},
  facets: [member(1), { type: "deadline", data: { dueAt: due }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] }],
  ...more,
});

const thread = (id: number, title: string, options: { role?: string; mine?: number; body?: string } = {}): ItemInput => ({
  id: `thread:${id}`,
  source: "campus-ed",
  kind: "thread",
  title,
  timestamp: "2027-03-09T00:00:00.000Z",
  url: `https://edstem.org/au/courses/5/discussion/${id}`,
  body: options.body ?? "Hello",
  raw: {},
  facets: [
    member(5),
    { type: "author", data: { actor: "ed-user:9", ...(options.role ? { authorRole: options.role } : {}) }, capabilities: [{ name: "has-author", primitive: "actor", field: "actor" }] },
    ...(options.mine === undefined ? [] : [{ type: "own-thread", data: { replies: options.mine }, capabilities: [{ name: "has-replies-to-student", primitive: "state" as const, field: "replies" }] }]),
  ],
});

const grade = (mark: string): ItemInput => ({
  id: "grade:77",
  source: "campus-moodle",
  kind: "grade",
  title: "Quiz 1",
  timestamp: "2027-03-01T00:00:00.000Z",
  url: `${MOODLE}/mod/quiz/view.php?id=77`,
  raw: {},
  facets: [member(1), { type: "grade", data: { grade: mark, range: "0–10" }, capabilities: [{ name: "has-grade", primitive: "state", field: "grade" }] }],
});

let db: D1Database;
let clock = NOW;
const ingest = async (at: string, items: ItemInput[]) => {
  clock = at;
  await new Kernel(new D1ItemStore(db), () => new Date(clock)).ingest(items);
  await labelStructure(db);
};
const read = async (cursor?: string, days?: number) => {
  const result = await listChanges(cursor, { db, timeZone: "Australia/Melbourne", now: () => new Date(NOW), signInUrl: (source) => `https://unicorn.example/panel/connect/#${source}` }, days);
  const text = String(result.content[0]!.text);
  return { text, lines: text.split("\n").filter((line) => line.startsWith("- ")), cursor: /cursor[^"]*"(\d+)"/i.exec(text)?.[1] };
};
const synced = (sources: unknown[]) =>
  db.prepare("INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES ('last_cycle', ?, ?)").bind(JSON.stringify({ at: NOW, sources }), NOW).run();

describe("changes", () => {
  beforeEach(async () => {
    db = await createTestDb();
    await synced([{ plugin: "campus-moodle", lastSyncAt: "2027-03-09T23:00:00.000Z", lastError: null }]);
    await ingest("2027-03-08T00:00:00.000Z", [course("campus-moodle", 1, "FIT2004"), course("campus-ed", 5, "FIT2004"), assignment("2027-03-20T12:55:00.000Z"), grade(""), thread(70, "My question", { mine: 0 })]);
  });

  it("gives each change its time, unit and the path that opens it", async () => {
    const first = await read();
    expect(first.text).toContain("Now: Wed 10 Mar 2027 11:00 (Australia/Melbourne).\nLast read: Moodle Wed 10 Mar 10:00.");
    expect(first.lines).toContain("- Mon 8 Mar 11:00 FIT2004 new assessment ⟪Assignment 1⟫, due Sat 20 Mar 2027 23:55. /moodle/items/42");
    // The gradebook lists an unmarked quiz, and a thread of the student's own is not news to them.
    expect(first.text).not.toContain("Quiz 1");

    await ingest("2027-03-09T01:00:00.000Z", [
      assignment("2027-03-27T12:55:00.000Z", "Write 800 words about graphs."),
      grade("8.00"),
      thread(70, "My question", { mine: 1 }),
      thread(71, "Assignment 1 clarified", { role: "admin", body: "Use  Python 3." }),
      thread(72, "help"),
      thread(73, "lost"),
    ]);
    const next = await read(first.cursor);
    expect(next.lines).toEqual([
      // A post keeps the time it was posted, an hour before the check that found it.
      "- Tue 9 Mar 11:00 FIT2004 staff post ⟪Assignment 1 clarified⟫. /ed/threads/71 ⟪Use Python 3.⟫",
      "- Tue 9 Mar 12:00 FIT2004 due date moved ⟪Assignment 1⟫: Sat 20 Mar 2027 23:55 to Sat 27 Mar 2027 23:55. /moodle/items/42",
      "- Tue 9 Mar 12:00 FIT2004 brief edited ⟪Assignment 1⟫. /moodle/items/42 Was ⟪Write 500 words about graphs.⟫, now ⟪Write 800 words about graphs.⟫",
      "- Tue 9 Mar 12:00 FIT2004 new mark ⟪Quiz 1⟫: 8.00 of 10. /moodle/items/77",
      "- Tue 9 Mar 12:00 FIT2004 reply to the student's thread ⟪My question⟫. /ed/threads/70",
    ]);
    // The same changes stand on the thing's own page.
    expect(await changesTo("/moodle/items/42", { db, timeZone: "Australia/Melbourne" })).toEqual([
      "- seen Tue 9 Mar 12:00: due date moved: Sat 20 Mar 2027 23:55 to Sat 27 Mar 2027 23:55",
      "- seen Tue 9 Mar 12:00: brief edited. Was ⟪Write 500 words about graphs.⟫, now ⟪Write 800 words about graphs.⟫",
    ]);
    expect(await changesTo("/ed/threads/71", { db, timeZone: "Australia/Melbourne" })).toEqual([]);
    // Other students' threads are counted, not listed.
    expect(next.text).toContain("Students started threads too: FIT2004 2 (/FIT2004/ed). That is only a count, and it doesn't say whether staff have answered.");
    expect((await read(next.cursor)).text).toContain("Nothing new since your last look");
  });

  it("points at a spec file and the version before it", async () => {
    const file = (text: string): PulledFile => ({ fileId: "moodle-file:42/spec.txt", source: "campus-moodle", itemId: "assessment:900", name: "spec.txt", url: null, mimeType: "text/plain", contentText: text, bytes: new TextEncoder().encode(text) });
    await ingestFiles(db, [file("one")], "2027-03-08T01:00:00.000Z");
    await ingestFiles(db, [file("two")], "2027-03-09T01:00:00.000Z");
    const { lines } = await read();
    expect(lines.slice(-2)).toEqual([
      "- Mon 8 Mar 12:00 FIT2004 new spec file ⟪spec.txt⟫. /files/moodle-file:42/spec.txt",
      "- Tue 9 Mar 12:00 FIT2004 spec file changed ⟪spec.txt⟫. /files/moodle-file:42/spec.txt The one before: /files/moodle-file:42/spec.txt@1",
    ]);
  });

  it("says which site could not be read and where to sign in, and takes an older cursor", async () => {
    await synced([
      { plugin: "campus-moodle", lastSyncAt: "2027-03-09T23:00:00.000Z", lastError: "pull:session_expired" },
      { plugin: "campus-ed", lastSyncAt: "2027-03-09T23:00:00.000Z", lastError: "pull:timeout", lastGoodAt: "2027-03-09T03:00:00.000Z" },
    ]);
    const { text } = await read("0@2027-03-08T00:00:00.000Z");
    expect(text).toContain("Moodle could not be read at the last check (pull:session_expired): changes there may be missing below. The student can sign in again at https://unicorn.example/panel/connect/#moodle.");
    expect(text).toMatch(/Ed was last read Tue 9 Mar 14:00 and could not be read at the last check \(pull:timeout\): changes there may be missing below\.\n/);
    expect(text).toContain("new assessment");
    expect((await read("yesterday")).text).toContain("is not a cursor");
  });

  it("leaves out what was already old when unicorn first saw it", async () => {
    const { cursor } = await read();
    // A unit joined late brings last semester's work and posts with it.
    await ingest("2027-03-09T01:00:00.000Z", [
      { ...assignment("2026-11-02T12:55:00.000Z"), id: "assessment:901", title: "Old report is due" },
      { ...thread(80, "Exam rooms", { role: "admin" }), timestamp: "2026-11-01T00:00:00.000Z" },
      thread(81, "Week 2 quiz", { role: "admin" }),
    ]);
    expect((await read(cursor)).lines).toEqual(["- Tue 9 Mar 11:00 FIT2004 staff post ⟪Week 2 quiz⟫. /ed/threads/81 ⟪Hello⟫"]);
  });

  it("says since when it knows a site that was signed in to days ago", async () => {
    await synced([{ plugin: "campus-ed", lastSyncAt: "2027-03-09T23:00:00.000Z", lastError: null, since: "2027-03-08T00:00:00.000Z" }]);
    expect((await read()).text).toContain("First read: Ed Mon 8 Mar 11:00. What changed before that is not known.");
    await synced([{ plugin: "campus-ed", lastSyncAt: "2027-03-09T23:00:00.000Z", lastError: null, since: "2027-02-08T00:00:00.000Z" }]);
    expect((await read()).text).not.toContain("First read");
  });

  it("does not call it quiet when no site has been read yet", async () => {
    db = await createTestDb();
    const { text } = await read();
    expect(text).toContain("No site has been read yet, so whether anything changed is not known.");
    expect(text).not.toContain("Nothing new");
    expect(text).toContain('Cursor for next time: "0"');
  });

  it("lists staff posts by the day they were posted, also those from before Ed was first read", async () => {
    await ingest("2027-03-09T01:00:00.000Z", [
      { ...thread(80, "Results are out", { role: "admin" }), timestamp: "2027-02-20T00:00:00.000Z" },
      { ...thread(82, "Older", { role: "admin" }), timestamp: "2027-01-20T00:00:00.000Z" },
    ]);
    const month = (await read(undefined, 30)).text;
    expect(month).toContain("- Sat 20 Feb 11:00 FIT2004 staff post ⟪Results are out⟫. /ed/threads/80");
    expect(month).not.toContain("Older");
    expect((await read()).text).not.toContain("Results are out");
  });

  it("shows the newest staff posts of a busy week and says where the rest are", async () => {
    await ingest("2027-03-09T02:00:00.000Z", Array.from({ length: 40 }, (_, index) => ({ ...thread(1000 + index, `Notice ${index}.`, { role: "admin" }), timestamp: `2027-03-09T00:${String(index).padStart(2, "0")}:00.000Z` })));
    const { lines, text } = await read();
    expect(lines.filter((line) => line.includes("Notice"))).toHaveLength(30);
    expect(text).toContain("Notice 39.");
    expect(text).not.toContain("Notice 9.");
    expect(text).toContain("There are older staff posts in these days. Each unit's forum lists them: /<unit>/ed.");
  });

  it("goes on from a cursor when there is more than one page", async () => {
    const start = (await read()).cursor;
    await ingest("2027-03-09T02:00:00.000Z", Array.from({ length: 130 }, (_, index) => thread(1000 + index, `Notice ${index}`, { role: "admin" })));
    const seen: string[] = [];
    let cursor: string | undefined = start;
    for (let page = 0; page < 3; page += 1) {
      const next = await read(cursor);
      seen.push(...next.lines);
      expect(next.text.includes("There is more.")).toBe(page < 2);
      cursor = next.cursor;
    }
    expect(seen.filter((line) => line.includes("Notice"))).toHaveLength(130);
    expect(new Set(seen).size).toBe(seen.length);
  });
});
