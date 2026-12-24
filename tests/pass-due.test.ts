import { describe, expect, it } from "vitest";
import type { EdClient } from "edstem-cli/core";
import type { MoodleGateway } from "moodle-cli/core";
import type { OnTrackService } from "ontrack/core";
import { labelStructure } from "../src/kernel/courses";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { Kernel } from "../src/kernel/kernel";
import type { ItemInput } from "../src/kernel/types";
import { passTreeDeps, type PassDeps } from "../src/pass/server";
import { fetchPath } from "../src/pass/tree";
import { Upstream } from "../src/pass/upstream";
import { D1SourceCredentialStore } from "../src/sources";
import { createTestDb } from "./support/sqlite-d1";

const task = (abbreviation: string, deadline: string | null, status = "not_started", target = "Pass") => ({
  abbreviation,
  name: `Task ${abbreviation}`,
  status,
  status_label: status.replaceAll("_", " "),
  target_grade_label: target,
  due_date: deadline,
  deadline,
});

const TASKS: Record<number, unknown[]> = {
  1: [
    task("1.1P", "2027-03-01"),
    task("2.1P", "2027-03-10", "working_on_it"),
    task("2.2C", "2027-03-09", "complete", "Credit"),
    task("9.9H", "2027-06-01"),
    task("3.1P", null),
    task("0.9P", "2027-02-26", "fix_and_resubmit"),
  ],
  2: [task("P1", "2027-03-05")],
};
const UNITS = [
  { id: 1, unit: { code: "FIT2004", active: true } },
  { id: 2, unit: { code: "FIT2099", active: true } },
  { id: 3, unit: { code: "FIT1008", active: false } },
];

const todo = (id: number, name: string, at: string, more: Record<string, unknown> = {}) => ({
  id,
  name: `${name} is due`,
  activity_name: name,
  modname: "assign",
  course_id: 7,
  due_at: Date.parse(at) / 1000,
  overdue: false,
  actionable: true,
  url: `https://learning.monash.edu/mod/assign/view.php?id=${id}`,
  event_type: "due",
  ...more,
});

const moodleWith = (items: unknown[]) => async () =>
  ({
    listCourses: async () => [{ id: 7, shortname: "FIT2004_S1_2027", fullname: "Algorithms" }],
    getUser: async () => ({ id: 1, timezone: "Australia/Melbourne" }),
    getOverview: async () => ({ user: { id: 1, timezone: "Australia/Melbourne" }, courses: [{ id: 7, shortname: "FIT2004_S1_2027", fullname: "Algorithms" }], todo: items, errors: [] }),
    getDue: async () => items,
  }) as unknown as MoodleGateway;

async function setup(options: { broken?: number[]; moodle?: unknown[] } = {}) {
  const db = await createTestDb();
  const read: number[] = [];
  const ontrack = async () =>
    ({
      projects: async () => UNITS,
      resolveProject: async (unit: string) => {
        const match = UNITS.find((project) => project.unit.code === unit);
        if (!match) throw new Error(`No unit matches ${unit}. Your units: FIT2004, FIT2099, FIT1008. Use \`ontrack units list --include-inactive\` for project IDs.`);
        return match.id;
      },
      tasks: async (project: number) => {
        read.push(project);
        if (options.broken?.includes(project)) throw new Error("OnTrack took too long.");
        return TASKS[project] ?? [];
      },
    }) as unknown as OnTrackService;
  const lesson = (id: number, title: string, dueAt: string, status = "unattempted") => ({ id, courseId: 70, moduleId: 1, title, status, dueAt, availableAt: "", slides: [] });
  const ed = async () =>
    ({
      fetchUser: async () => ({ user: {}, courses: [{ id: 70, code: "FIT2004 S1", name: "Algorithms", status: "active" }] }),
      fetchLessons: async () => ({
        modules: [],
        lessons: [
          lesson(501, "Week 2 quiz", "2027-03-07T12:55:00Z", "attempted"),
          lesson(502, "Week 1 quiz", "2027-02-27T12:55:00Z"),
          lesson(503, "Orientation", "2027-01-05T12:55:00Z"),
          lesson(504, "Week 1 reading", "2027-03-03T12:55:00Z", "completed"),
          lesson(505, "No date", ""),
        ],
      }),
    }) as unknown as EdClient;
  const deps: PassDeps = {
    db,
    env: {},
    credentials: new D1SourceCredentialStore(db, "admin-secret-admin-secret-0000"),
    origin: "https://unicorn.example",
    timeZone: "Australia/Melbourne",
    disabledSources: [],
    configuredSources: [...(options.moodle ? (["moodle"] as const) : []), "ontrack", "ed"],
    caller: { actor: "Claude", via: "oauth" },
    contexts: { ontrack, ed, ...(options.moodle ? { moodle: moodleWith(options.moodle) } : {}) },
    now: () => new Date("2027-03-02T01:00:00Z"),
  };
  const tree = passTreeDeps(deps, new Upstream(deps), async () => ({ content: [], isError: true }));
  const readPath = async (path: string, days?: number) => {
    const result = await fetchPath({ path, ...(days ? { options: { days } } : {}) }, tree);
    return { result, text: result.content.map((entry) => String(entry.text)).join("\n") };
  };
  return { fetch: readPath, read, db };
}

describe("what is due", () => {
  it("lists open work on every site, soonest first, with the path that opens it", async () => {
    const { fetch, read } = await setup();
    const { text } = await fetch("/due");
    const lines = text.split("\n").filter((line) => /^- [A-Z][a-z]{2} \d/.test(line));
    expect(lines).toEqual([
      "- Sat 27 Feb 2027 23:55 (overdue) FIT2004 Week 1 quiz. unattempted. /ed/lessons/502",
      "- Mon 1 Mar 2027 (overdue) FIT2004 1.1P Task 1.1P. not started. Pass task. /FIT2004/ontrack/1.1P",
      "- Fri 5 Mar 2027 FIT2099 P1 Task P1. not started. Pass task. /FIT2099/ontrack/P1",
      "- Sun 7 Mar 2027 23:55 FIT2004 Week 2 quiz. attempted. /ed/lessons/501",
      "- Wed 10 Mar 2027 FIT2004 2.1P Task 2.1P. working on it. Pass task. /FIT2004/ontrack/2.1P",
    ]);
    // The tutor has seen it and wants changes: listed apart, because the old day is not the limit.
    expect(text).toMatch(/Sent back by the tutor to fix\..*\n- FIT2004 0\.9P Task 0\.9P\. fix and resubmit\. Pass task\. \/FIT2004\/ontrack\/0\.9P/);
    // A unit from a past semester is not read at all.
    expect(read.sort()).toEqual([1, 2]);
    // Moodle isn't signed in: the answer says so rather than leaving it out.
    expect(text).toContain("Moodle is not signed in on unicorn yet");
  });

  it("reads Moodle the same way, past its usual first 20", async () => {
    const items = [
      todo(41, "Assignment 1", "2027-03-05T12:55:00Z"),
      todo(42, "Week 1 quiz", "2027-03-01T12:55:00Z", { event_type: "close", overdue: true }),
      ...Array.from({ length: 24 }, (_, index) => todo(100 + index, `Lab ${index + 1}`, "2027-03-08T12:55:00Z", { event_type: "expectcompletionon" })),
    ];
    const { text } = await (await setup({ moodle: items })).fetch("/due");
    expect(text).toContain("- Mon 1 Mar 2027 23:55 (overdue) FIT2004 Week 1 quiz (closes). /moodle/items/42\n");
    expect(text).toContain("- Fri 5 Mar 2027 23:55 FIT2004 Assignment 1. /moodle/items/41\n");
    expect(text).toContain("FIT2004 Lab 24. /moodle/items/123");
  });

  it("says a unit is not on OnTrack without quoting a command line at the reader", async () => {
    const { text } = await (await setup()).fetch("/FIT3171/due");
    expect(text).toContain("FIT3171 is not on OnTrack. The student's units there: FIT2004, FIT2099, FIT1008.");
    expect(text).not.toContain("--include-inactive");
  });

  it("names the staff posts of the last days, where a date may be that no list has", async () => {
    const { fetch, db } = await setup();
    const post = (id: number, title: string, at: string, course = 70, role = "admin"): ItemInput => ({
      id: `thread:${id}`, source: "campus-ed", kind: "thread", title, timestamp: at, url: `https://edstem.org/au/courses/${course}/discussion/${id}`, body: "Hello", raw: {},
      facets: [
        { type: "course-membership", data: { course: `course:${course}` }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        { type: "author", data: { actor: "ed-user:9", authorRole: role }, capabilities: [{ name: "has-author", primitive: "actor", field: "actor" }] },
      ],
    });
    const unit = (id: number, code: string): ItemInput => ({ id: `course:${id}`, source: "campus-ed", kind: "course", title: code, timestamp: "2027-02-20T00:00:00.000Z", raw: {}, facets: [{ type: "course-identity", data: { platform: "ed", platformId: String(id), code, status: "active" }, capabilities: [] }] });
    const units = [unit(70, "FIT2004"), unit(71, "FIT2099")];
    await new Kernel(new D1ItemStore(db), () => new Date("2027-02-20T00:00:00Z")).ingest(units);
    await new Kernel(new D1ItemStore(db), () => new Date("2027-03-02T00:00:00Z")).ingest([
      ...units,
      post(1, "Welcome", "2027-02-10T00:00:00.000Z"),
      post(2, "Test in week 2", "2027-02-22T00:00:00.000Z"),
      post(3, "Lab moved", "2027-03-01T00:00:00.000Z", 71),
      post(4, "help", "2027-03-01T00:00:00.000Z", 70, "student"),
    ]);
    await labelStructure(db);
    const posts = async (path: string) => (await fetch(path)).text.split("\n").filter((line) => line.includes("/ed/threads/"));
    const [lab, test] = ["- Mon 1 Mar 11:00 FIT2099 ⟪Lab moved⟫. /ed/threads/3", "- Mon 22 Feb 11:00 FIT2004 ⟪Test in week 2⟫. /ed/threads/2"];
    expect(await posts("/due")).toEqual([lab, test]);
    expect((await fetch("/due")).text).toContain("A date that staff gave only in a post, such as an extension or a test in class, is not in the list above.");
    expect(await posts("/FIT2004/due")).toEqual([test]);
    // The front page looks back a week.
    expect(await posts("/")).toEqual([lab]);
  });

  it("looks further when asked, and at one unit on its own page", async () => {
    const { fetch } = await setup();
    expect((await fetch("/due", 120)).text).toContain("/FIT2004/ontrack/9.9H");
    const unit = (await fetch("/fit2004/due")).text;
    expect(unit).toContain("/FIT2004/ontrack/2.1P");
    expect(unit).toContain("/ed/lessons/501");
    expect(unit).not.toContain("FIT2099");
  });

  it("names a unit it could not read, and fails only when none could be", async () => {
    const one = await setup({ broken: [2] });
    const { text } = await one.fetch("/due");
    expect(text).toContain("/FIT2004/ontrack/2.1P");
    expect(text).toContain("FIT2099 could not be read: OnTrack took too long.");
    const all = await setup({ broken: [1, 2] });
    expect((await all.fetch("/due")).text).toContain("\nOnTrack: OnTrack took too long.");
  });
});
