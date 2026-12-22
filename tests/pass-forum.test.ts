import { describe, expect, it } from "vitest";
import { keptThreads, namesOf, staffOn } from "../src/pass/forum";
import { labelStructure } from "../src/kernel/courses";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { Kernel } from "../src/kernel/kernel";
import type { Facet, ItemInput } from "../src/kernel/types";
import { searchAll, type TreeDeps } from "../src/pass/tree";
import { createTestDb } from "./support/sqlite-d1";

const member = (id: number): Facet => ({ type: "course-membership", data: { course: `course:${id}` }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] });
const course = (source: string, id: number, code: string): ItemInput => ({
  id: `course:${id}`, source, kind: "course", title: code, timestamp: "2027-03-01T00:00:00.000Z", raw: {},
  facets: [{ type: "course-identity", data: { platform: "x", platformId: String(id), code, status: "active" }, capabilities: [] }],
});
const thread = (id: number, title: string, options: { at?: string; body?: string; role?: string; staffAnswered?: boolean; course?: number } = {}): ItemInput => ({
  id: `thread:${id}`, source: "campus-ed", kind: "thread", title, timestamp: options.at ?? "2027-03-09T00:00:00.000Z", url: `https://edstem.org/au/courses/5/discussion/${id}`,
  body: options.body ?? "Hello", raw: { isStaffAnswered: options.staffAnswered ?? false },
  facets: [member(options.course ?? 5), { type: "author", data: { actor: "ed-user:9", authorRole: options.role ?? "student" }, capabilities: [{ name: "has-author", primitive: "actor", field: "actor" }] }],
});
const work = (source: string, title: string, url: string, id: number): ItemInput => ({
  id: `assessment:${title}`, source, kind: "assessment", title, timestamp: "2027-03-20T00:00:00.000Z", url, raw: {}, facets: [member(id)],
});

describe("what staff said about an assessment", () => {
  it("knows the short names students use", () => {
    const names = namesOf("Assignment 2 (design report) is due");
    for (const text of ["A2 submission - zip?", "assignment 2 due?", "Asgn 02 help", "AT2", "Length of the design report"]) expect(names.test(text), text).toBe(true);
    for (const text of ["Assignment 1", "A20", "Week 2", "Q2 of the quiz", "B-A2x"]) expect(names.test(text), text).toBe(false);
    expect(namesOf("Quiz 5 closes").test("quiz 5 moved")).toBe(true);
    expect(namesOf("Quiz 5 closes").test("Q5 of the assignment")).toBe(false);
    expect(namesOf("3.2C").test("Stuck on 3.2c")).toBe(true);
    expect(namesOf("3.2C").test("13.2C")).toBe(false);
    expect(namesOf("Final Project").test("final  project teams")).toBe(true);
  });

  it("lists the threads staff posted or answered, of this unit and this semester", async () => {
    const db = await createTestDb();
    await new Kernel(new D1ItemStore(db), () => new Date("2027-03-10T00:00:00Z")).ingest([
      course("campus-moodle", 1, "FIT2004"),
      course("campus-ed", 5, "FIT2004"),
      course("campus-ed", 6, "FIT2099"),
      course("campus-ontrack", 9, "FIT2099"),
      work("campus-moodle", "Assignment 2 is due", "https://learning.example.edu/mod/assign/view.php?id=42", 1),
      work("campus-ontrack", "3.2C Sequence diagrams", "https://ontrack.example.edu/#/projects/3/dashboard/3.2C", 9),
      thread(1, "A2 Q1 approach question", { staffAnswered: true }),
      thread(2, "Clarification", { role: "admin", body: "In Assignment 2, ignore Question 4.", at: "2027-03-08T00:00:00.000Z" }),
      thread(3, "A2 extended??"),
      thread(4, "A2 in the other unit", { staffAnswered: true, course: 6 }),
      thread(5, "A2 last year", { staffAnswered: true, at: "2026-03-09T00:00:00.000Z" }),
      thread(6, "Resubmitting 3.2C", { staffAnswered: true, course: 6 }),
    ]);
    await labelStructure(db);
    const read = (path: string) => staffOn(path, { db, timeZone: "Australia/Melbourne", now: () => new Date("2027-03-10T00:00:00Z") });
    expect(await read("/moodle/items/42")).toEqual([
      "- Tue 9 Mar 11:00 ⟪A2 Q1 approach question⟫, a student asked, staff answered. /ed/threads/1",
      "- Mon 8 Mar 11:00 ⟪Clarification⟫, staff post. /ed/threads/2",
    ]);
    expect(await read("/FIT2099/ontrack/3.2C")).toEqual(["- Tue 9 Mar 11:00 ⟪Resubmitting 3.2C⟫, a student asked, staff answered. /ed/threads/6"]);
    expect(await read("/moodle/items/43")).toEqual([]);
    expect(await read("/ed/threads/1")).toEqual([]);
  });

  it("says that a search did not look inside the answers", async () => {
    const deps = { active: ["ed"], upstream: { fail: () => ({ message: "Ed is down." }), ed: async () => { throw new Error("down"); }, timeZone: "Australia/Melbourne" } } as unknown as TreeDeps;
    const text = async (unit?: string) => (await searchAll({ query: "heapq", unit }, deps)).content.map((entry) => String(entry.text)).join("\n");
    expect(await text("FIT2004")).toContain("Only titles and first posts were searched");
    expect(await text()).toContain("Only titles and first posts were searched");
    expect(await text()).toContain("To search all of a unit's threads, give the unit.");
  });

  it("finds words in the kept threads of every unit, newest first", async () => {
    const db = await createTestDb();
    await new Kernel(new D1ItemStore(db)).ingest([
      course("campus-ed", 5, "FIT2004"),
      course("campus-ed", 6, "FIT2099"),
      thread(1, "Heap order", { body: "Is heapq allowed in A2?", staffAnswered: true }),
      thread(2, "Allowed libraries", { role: "admin", body: "heapq is fine.", course: 6, at: "2027-03-10T00:00:00.000Z" }),
      thread(3, "100% heapq"),
    ]);
    await labelStructure(db);
    const find = (query: string) => keptThreads(query, 10, { db, timeZone: "Australia/Melbourne" });
    expect(await find("HEAPQ allowed")).toEqual([
      "- FIT2099 ⟪Allowed libraries⟫ (Wed 10 Mar 11:00, staff post). /ed/threads/2",
      "- FIT2004 ⟪Heap order⟫ (Tue 9 Mar 11:00, staff answered). /ed/threads/1",
    ]);
    expect(await find("100%")).toHaveLength(1);
    expect(await find("  ")).toEqual([]);
  });
});
