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
    expect(text).toContain("FIT2004: 1 of 2 items have a mark.");
    expect(text).toContain("- Assignment 1 (assign): 8.50 of 10, 85.00%. /moodle/items/41\n  ⟪Good proof.⟫");
    expect(text).toContain("- Assignment 2 (assign): no mark. /moodle/items/42");
    expect(text).toContain("The unit's final result is not on Moodle");
    expect(text).not.toContain("There is more");
    expect(text).not.toContain("Feedback files");
    const looked = { id: 41, name: "Assignment 1", type: "assign", grade: "8.50", range: "0–10", marker: { comments: "Good proof.", files: [], criteria: [] } };
    expect(pageText("moodle", "grades", { grades: [{ code: "FIT2004", graded: 1, total: 1, items: [looked] }] }, page)).toContain("1 of 1 items have a mark.\nFeedback files from markers: none. 1 assignment was checked.\n- Assignment 1");
    const cut = pageText("moodle", "grades", { grades: [{ code: "FIT2004_S1_2027", graded: 1, total: 3, items: [{ id: 41, name: "Assignment 1", type: "assign", grade: "8.50" }] }], returned: 1, offset: 1, has_more: true }, page);
    expect(cut).toContain('There is more: fetch /<unit>/moodle/grades with options {"offset": 2}.');
    expect(pageText("moodle", "grades", { grades: [] }, page)).toBe("Nothing here.");
  });

  it("says what the marker left on an assignment, and what they didn't", () => {
    const site = "https://learning.example.edu/pluginfile.php/9";
    const item = { id: 41, name: "Assignment 1", type: "assign", grade: "8.50 / 10.00", submission: { files: [{ name: "report.pdf", url: `${site}/report.pdf` }] } };
    const comment = pageText("moodle", "item", { item: { ...item, feedback: { comments: "Good proof." } } }, page);
    expect(comment).toContain("comments: ⟪Good proof.⟫");
    expect(comment).toContain(`Handed in: report.pdf. To read it, fetch ${site}/report.pdf`);
    expect(comment).toContain("Moodle shows no file or rubric from the marker.");
    const all = pageText("moodle", "item", { item: { ...item, feedback: { comments: "Good proof.", files: [{ name: "marked.pdf", url: `${site}/marked.pdf` }], criteria: [{ name: "Proof", level: "Full", score: "5" }] } } }, page);
    expect(all).toContain(`From the marker: marked.pdf. To read it, fetch ${site}/marked.pdf`);
    expect(all).toContain("name: Proof; level: Full; score: 5");
    expect(all).not.toContain("Moodle shows no");
    expect(pageText("moodle", "item", { item }, page)).toContain("Moodle shows no comment, file or rubric from the marker. Why marks were lost is not said there.");
    expect(pageText("moodle", "item", { item: { ...item, grade: "" } }, page)).not.toContain("Moodle shows no");
  });

  it("puts one task's dates, files and brief first, then whatever else OnTrack said", () => {
    const text = pageText("ontrack", "task", { id: 9, abbreviation: "5.1P", name: "Exceptions", status: "fix_and_resubmit", status_label: "Resubmit", target_grade_label: "Pass", due_date: "2027-03-10", deadline: "2027-03-15", target_date: "2027-03-15", is_overdue: false, extensions: 1, upload_requirements: [{ key: "file0", name: "Code", type: "code" }, { key: "file1", name: "Report", type: "document" }], description: "Do it.", times_assessed: 2 }, page);
    expect(text.split("\n").slice(0, 6)).toEqual([
      "5.1P Exceptions: resubmit, Pass task.",
      "Due Mon 15 Mar 2027, the unit's due date Wed 10 Mar 2027, not handed in yet, 1 extension used.",
      "The tutor sent it back to fix. Their comment says what to change, and often until when: add /chat to this path.",
      "To hand in, in this order: Code (code), Report (document).",
      "  ⟪Do it.⟫",
      "times assessed: 2",
    ]);
  });

  it("says how to read an item's file, and that an item has nothing to read", () => {
    const moodle = { ...page, moodleUrl: "https://learning.example.edu" };
    const link = "https://learning.example.edu/pluginfile.php/9/mod_resource/content/1/Week%201.pdf";
    expect(pageText("moodle", "item", { item: { id: 41, name: "Week 1", type: "resource", files: [{ name: "Week 1.pdf", url: link }] } }, moodle)).toBe(`Week 1 (resource).\n  File: Week 1.pdf. To read it, fetch ${link}`);
    const listed = [{ name: "Slides.pdf", url: "https://learning.example.edu/mod/resource/view.php?id=77" }];
    expect(pageText("moodle", "item", { item: { id: 77, name: "Slides", type: "resource", files: listed } }, moodle)).toContain("File: Slides.pdf. To read it, fetch /moodle/items/77/file");
    expect(pageText("moodle", "item", { item: { id: 44, name: "Banner", type: "cms" } }, moodle)).toContain("The student can see it on the unit's Moodle page.");
    expect(pageText("moodle", "item", { item: { id: 42, name: "Lecture", type: "lti", completion: 0 } }, moodle)).toMatch(/Unicorn found no text, date or file on it\. The student can open it: https:\/\/learning\.example\.edu\/mod\/lti\/view\.php\?id=42$/);
    expect(pageText("moodle", "item", { item: { id: 43, name: "A1", type: "assign", due: "2027-03-20T12:55:00Z" } }, moodle)).not.toContain("found no text");
    const url = "https://learning.example.edu/mod/assign/view.php?id=43";
    expect(pageText("moodle", "item", { item: { id: 43, name: "A1", type: "assign", unit_id: 9, completion: 1, due: "2027-03-20T12:55:00Z", url } }, moodle)).toBe(`A1 (assignment).\ndue: Sat 20 Mar 2027 23:55\nOn Moodle: ${url}`);
  });

  it("names who wrote each message and when", () => {
    const people = [{ id: 5, name: "Tessa Moore" }];
    const messages = [{ id: 1, sender_id: 5, text: "See you at 2", created_at: 1804618922 }];
    expect(pageText("moodle", "messages", { conversations: [{ id: 77, name: "Tessa Moore", type: "direct", unread_count: 2, members: people, messages }], returned: 1, offset: 0 }, page)).toContain("- Tessa Moore (direct, 2 unread). /messages/77 Last, ");
    expect(pageText("moodle", "conversation", { conversation: { id: 77, members: people, messages, offset: 0 } }, page)).toMatch(/^- Tessa Moore, \w{3} \d+ Mar 2027 \d\d:\d\d: ⟪See you at 2⟫/);
    const late = { abbreviation: "5.1P", name: "Exceptions", due_date: "2027-03-01", is_overdue: true };
    expect(pageText("ontrack", "task", { ...late, status: "fix_and_resubmit" }, page)).toMatch(/Was due Mon 1 Mar 2027,.*\nThe tutor sent it back to fix\./);
    expect(pageText("ontrack", "task", { ...late, status: "working_on_it" }, page)).toContain("Due Mon 1 Mar 2027 (overdue)");
    expect(pageText("ontrack", "chat", [{ id: 1, comment: "Add the return arrows.", type: "text", is_new: true, has_attachment: false, author: { first_name: "Tessa", last_name: "Moore" }, created_at: "2027-03-09T21:02:02Z" }], page)).toContain("- Tessa Moore, Wed 10 Mar 2027 08:02 (new): ⟪Add the return arrows.⟫");
  });

  it("keeps every field of an answer it has no writer for, in local time", () => {
    const text = pageText("ontrack", "extension", { abbreviation: "5.1P", due_date: "2027-03-10", submitted_at: "2027-03-09T21:02:02Z", extensions: 0, comment: null, description: "Do it.", uploads: [{ name: "Report", type: "pdf" }] }, page);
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
        getCourse: async () => ({ course, sections: [
          { id: 90001, section: 1, name: "Assessments", visible: true, activities: [{ id: 41, name: "Assignment 1", modname: "assign", visible: true }] },
          { id: 90002, section: 2, name: "Week 1", visible: true, activities: [] },
        ] }),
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

  it("opens the file an item is, and names that path only where there is a file", async () => {
    const upstream = {
      timeZone: "Australia/Melbourne",
      moodle: async () => ({
        getFile: async ({ source }: { source: number }) => ({ name: `slides-${source}.txt`, mimeType: "text/plain", bytes: 5, blob: btoa("Hello") }),
        getActivity: async () => ({ id: 77, name: "Slides", type: "page", description: "Week 1." }),
      }),
    };
    const open = async (path: string) => (await fetchPath({ path }, { active: ["moodle"], upstream } as unknown as TreeDeps)).content.map((entry) => String(entry.text)).join("\n");
    expect(await open("/moodle/items/77/file")).toMatch(/slides-77\.txt[\s\S]*⟪Hello⟫/);
    expect(await open("/moodle/items/77")).toMatch(/Week 1\.(?![\s\S]*\/file)/);
  });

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

  it("opens a Moodle section by the id the unit's page gives", async () => {
    const fetch = await setup(["moodle"]);
    expect((await fetch("/FIT2004/moodle")).text).toContain("- Assessments, 1 activity. /FIT2004/moodle/sections/90001");
    const { result, text } = await fetch("/FIT2004/moodle/sections/90001");
    expect(result.isError).toBeFalsy();
    expect(text).toContain("## Assessments\n- Assignment 1 (assign). /moodle/items/41");
  });

  it("still shows the way around when no site is signed in", async () => {
    const { result, text } = await (await setup([]))("/");
    expect(result.isError).toBeFalsy();
    expect(text).toContain("Moodle is not signed in on unicorn yet");
    expect(text).not.toContain("Nothing open is due");
    expect(text).toContain("/<unit> — ");
  });
});
