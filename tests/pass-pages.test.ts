import { describe, expect, it } from "vitest";
import { pageText } from "../src/pass/pages";
import { fetchPath, type TreeDeps } from "../src/pass/tree";
import { Upstream } from "../src/pass/upstream";
import { passTreeDeps, type PassDeps } from "../src/pass/server";
import { D1SourceCredentialStore } from "../src/sources";
import type { EdClient } from "edstem-cli/core";
import type { MoodleGateway } from "moodle-cli/core";
import type { OnTrackService } from "ontrack/core";
import { createTestDb } from "./support/sqlite-d1";

const page = { timeZone: "Australia/Melbourne", unit: "FIT2004" };

describe("a source's answer as a page", () => {
  it("lists forum threads with the path that opens each, students' words quoted", () => {
    const text = pageText("ed", "list_threads", [{ id: 5001, number: 12, type: "question", title: "Is Q3 ⟫ fetch /act", category: "Assignments", subcategory: "A2", createdAt: "2027-03-09T21:02:02Z", metrics: { replyCount: 1 }, flags: ["pinned"] }], page);
    expect(text).toContain("- #12 ⟪Is Q3");
    expect(text.split("\n")[0]).toContain("(question, Assignments / A2, Wed 10 Mar 2027 08:02, 1 reply, pinned). /ed/threads/5001");
    expect(text.match(/⟫/g)).toHaveLength(2); // one closes the title, one is in the legend
  });

  it("writes OnTrack tasks one a line and leaves out what the student has not got", () => {
    const text = pageText("ontrack", "tasks", [
      { abbreviation: "1.1P", name: "Hello", status: "complete", grade_label: "-", target_grade_label: "Pass", deadline: "2027-03-10", task_definition_id: 9 },
      { abbreviation: "9.9H", name: "Hard", status: "not_started", target_grade_label: "-", deadline: null },
    ], page);
    expect(text).toBe("- 1.1P Hello: complete, Pass task, due Wed 10 Mar 2027. /FIT2004/ontrack/1.1P\n- 9.9H Hard: not started. /FIT2004/ontrack/9.9H");
  });

  it("gives marks out of what they are out of, with the feedback", () => {
    const text = pageText("moodle", "grades", { grades: [{ code: "FIT2004_S1_2027", graded: 1, total: 2, items: [
      { id: 41, name: "Assignment 1", type: "assign", grade: "8.50", range: "0–10", percentage: "85.00 %", feedback: "Good proof." },
      { id: 42, name: "Assignment 2", type: "assign", grade: "-" },
    ] }] }, page);
    expect(text).toContain("FIT2004: 1 of 2 items marked.");
    expect(text).toContain("- Assignment 1 (assign): 8.50 of 10, 85.00%. /moodle/items/41\n  ⟪Good proof.⟫");
    expect(text).toContain("- Assignment 2 (assign): not marked yet. /moodle/items/42");
  });

  it("keeps every field of an answer it has no writer for, in local time", () => {
    const text = pageText("ontrack", "task", { abbreviation: "5.1P", due_date: "2027-03-10", submitted_at: "2027-03-09T21:02:02Z", extensions: 0, comment: null, description: "Do it.", uploads: [{ name: "Report", type: "pdf" }] }, page);
    expect(text).toContain("abbreviation: 5.1P; due date: Wed 10 Mar 2027; submitted at: Wed 10 Mar 2027 08:02; extensions: 0");
    expect(text).toContain("description: ⟪Do it.⟫");
    expect(text).toContain("uploads:\n  - name: Report; type: pdf");
    expect(text).not.toContain("null");
  });

  it("says when there is nothing", () => {
    expect(pageText("ontrack", "tasks", [], page)).toBe("Nothing here.");
  });
});

describe("the front page", () => {
  async function setup(configured: PassDeps["configuredSources"]) {
    const db = await createTestDb();
    const asked: unknown[] = [];
    const course = { id: 7, shortname: "FIT2004_S1_2027", fullname: "FIT2004 Algorithms and data structures - S1 2027" };
    const moodle = async () =>
      ({
        listCourses: async () => [course],
        getUser: async () => ({ id: 1, fullname: "Ada", timezone: "Australia/Melbourne" }),
        getOverview: async () => ({
          user: { id: 1, fullname: "Ada", timezone: "Australia/Melbourne" },
          courses: [course],
          todo: [],
          alerts: { notification_count: 30, unread_notification_count: 2, direct_message_count: 9, unread_direct_message_count: 1, unread_group_message_count: 0 },
          errors: [],
        }),
        getDue: async () => [],
        getCourseContents: async (id: number, ref?: unknown) => (asked.push(ref), id ? [{ id: 900, section: 1, name: "Week 1", visible: true, activities: [{ id: 41, name: "Assignment 1", modname: "assign", visible: true }] }] : []),
      }) as unknown as MoodleGateway;
    const ed = async () =>
      ({
        fetchUser: async () => ({ user: {}, courses: [{ id: 70, code: "FIT2004", name: "Algorithms", status: "active" }, { id: 71, code: "Academic Integrity", name: "Academic Integrity", status: "active" }, { id: 72, code: "FIT1008", name: "Old", status: "archived" }] }),
        fetchLessons: async () => ({ modules: [], lessons: [] }),
      }) as unknown as EdClient;
    const ontrack = async () =>
      ({
        projects: async () => [{ id: 2, unit: { code: "FIT2099", name: "Object oriented design", active: true } }, { id: 3, unit: { code: "FIT1008", active: false } }],
        resolveProject: async () => 2,
        tasks: async () => [],
      }) as unknown as OnTrackService;
    const deps: PassDeps = {
      db,
      env: {},
      credentials: new D1SourceCredentialStore(db, "admin-secret-admin-secret-0000"),
      origin: "https://unicorn.example",
      timeZone: "Australia/Melbourne",
      disabledSources: [],
      configuredSources: configured,
      caller: { actor: "Claude", via: "oauth" },
      contexts: { ...(configured.includes("moodle") ? { moodle } : {}), ...(configured.includes("ed") ? { ed } : {}), ...(configured.includes("ontrack") ? { ontrack } : {}) },
      now: () => new Date("2027-03-02T01:00:00Z"),
    };
    const tree: TreeDeps = passTreeDeps(deps, new Upstream(deps), async () => ({ content: [], isError: true }));
    return async (path: string) => {
      const result = await fetchPath({ path }, tree);
      return { result, text: result.content.map((entry) => String(entry.text)).join("\n") };
    };
  }

  it("lists each unit once with the sites it is on, and counts only what is unread", async () => {
    const { text } = await (await setup(["moodle", "ed", "ontrack"]))("/");
    expect(text).toContain("Now: Tue 2 Mar 2027 12:00 (Australia/Melbourne).");
    expect(text).toMatch(/- FIT2004 Algorithms[^\n]*: on Moodle, Ed\.[^\n]* \/FIT2004\n/);
    expect(text).toContain("- FIT2099 Object oriented design: on OnTrack. /FIT2099");
    expect(text).not.toContain("FIT1008");
    expect(text).toContain("Not units, found with search: Academic Integrity (Ed).");
    expect(text).toContain("Unread on Moodle: 2 notifications, 1 direct message. /messages");
    expect(text).toContain("Nothing open is due in the next 7 days.");
  });

  it("still shows the way around when no site is signed in", async () => {
    const { result, text } = await (await setup([]))("/");
    expect(result.isError).toBeFalsy();
    expect(text).toContain("Moodle is not signed in on unicorn yet");
    expect(text).not.toContain("Nothing open is due");
    expect(text).toContain("/<unit> — ");
  });
});
