import { beforeEach, describe, expect, it, vi } from "vitest";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { Kernel } from "../src/kernel/kernel";
import type { ItemInput } from "../src/kernel/types";
import { handbookText, parseHandbook, readHandbook, unitYear } from "../src/pass/handbook";
import { readData } from "../src/pass/catalog-tools";
import { passTreeDeps, type PassDeps } from "../src/pass/server";
import { fetchPath } from "../src/pass/tree";
import { Upstream } from "../src/pass/upstream";
import { D1SourceCredentialStore } from "../src/sources";
import type { MoodleGateway } from "moodle-cli/core";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2027-03-02T01:00:00Z");

/** The shape of handbook.monash.edu's page, with made-up contents. */
const html = (content: Record<string, unknown> = {}) => {
  const page = {
    code: "FIT2004",
    title: "Algorithms",
    credit_points: "6",
    implementation_year: "2027",
    assessments: [
      { number: "3", name: "Final  exam", weight: "60", assessment_type: { label: "Examination", value: "examination" }, hurdle_type: { label: "Threshold", value: "threshold" }, hurdle_supplementary_assessment: "<p>The exam is a hurdle.</p>" },
      { number: "1", name: "Quizzes &amp; labs", weight: "15", assessment_type: { label: "Quiz / Test" }, hurdle_type: { label: null, value: null }, hurdle_supplementary_assessment: "<p> </p>" },
      { number: "2", name: "Report", weight: "25", assessment_type: { label: "Written" }, hurdle_type: null },
    ],
    handbook_assessment_summary: "<p>You need 40% in the exam.<br />You need 50% overall.</p>",
    workload_requirements: "<p>144 hours.</p>",
    special_note_to_students: "",
    unit_learning_outcomes: [{ number: "2", description: "<p>Prove things.</p>" }, { number: "1", description: "<p>Analyse things&#39; cost.</p>" }],
    ...content,
  };
  return `<!DOCTYPE html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { pageContent: page } } })}</script></body></html>`;
};

const course = (source: string, code: string, timestamp: string, term?: string): ItemInput => ({
  id: `course:${source}:${code}:${timestamp}`,
  source,
  kind: "course",
  title: code,
  timestamp,
  raw: {},
  facets: [{ type: "course-identity", data: { platform: "x", platformId: "1", code, status: "active", ...(term ? { term } : {}) }, capabilities: [] }],
});

let db: D1Database;
beforeEach(async () => {
  db = await createTestDb();
});

describe("the handbook", () => {
  it("lists the assessments in order with weights, hurdles and the rules", () => {
    const text = handbookText(parseHandbook(html(), "FIT2004", "2027"));
    expect(text.split("\n").slice(0, 7)).toEqual([
      "FIT2004 Algorithms, handbook 2027, 6 credit points. https://handbook.monash.edu/2027/units/FIT2004",
      "## What each assessment counts for",
      "- ⟪Quizzes & labs⟫ (Quiz / Test): 15%",
      "- ⟪Report⟫ (Written): 25%",
      "- ⟪Final exam⟫ (Examination): 60%. Hurdle: ⟪The exam is a hurdle.⟫",
      "Rules: ⟪You need 40% in the exam.",
      "You need 50% overall.⟫",
    ]);
    expect(text).toContain("1. ⟪Analyse things' cost.⟫\n2. ⟪Prove things.⟫");
    expect(text).toContain("## Workload\n⟪144 hours.⟫");
    expect(text).not.toContain("Note to students");
  });

  it("says when no hurdle is listed and when two ways of assessing stand on one page", () => {
    const plain = [{ number: "1", name: "Essay", weight: "70" }, { number: "2", name: "Exam", weight: "70" }];
    const text = handbookText(parseHandbook(html({ assessments: plain, handbook_assessment_summary: "" }), "FIT2004", "2027"));
    expect(text).toContain("No hurdle is listed.");
    expect(text).toContain("These add up to 140%");
  });

  it("refuses a page it can't read instead of showing half of it", () => {
    expect(() => parseHandbook("<html><title>FIT2004</title></html>", "FIT2004", "2027")).toThrow("can't read it");
    expect(() => parseHandbook(html({ code: "FIT9999" }), "FIT2004", "2027")).toThrow("can't read it");
  });

  it("is read once a week, and an old copy stands in when the site is down", async () => {
    let now = NOW;
    const site = vi.fn(async (_url: unknown) => new Response(html()));
    const read = () => readHandbook("FIT2004", "2027", { db, fetch: site as unknown as typeof fetch, now: () => now });
    expect((await read())?.assessments).toHaveLength(3);
    expect(String(site.mock.calls[0]![0])).toBe("https://handbook.monash.edu/2027/units/FIT2004");
    await read();
    expect(site).toHaveBeenCalledTimes(1);
    now = new Date(NOW.getTime() + 8 * 86_400_000);
    site.mockImplementation(async () => new Response("down", { status: 503 }));
    expect((await read())?.title).toBe("Algorithms");
    expect(site).toHaveBeenCalledTimes(2);
    site.mockImplementation(async () => new Response("", { status: 404 }));
    expect(await readHandbook("FIT2099", "2027", { db, fetch: site as unknown as typeof fetch, now: () => now })).toBeNull();
  });

  it("goes by the year the student takes the unit, not one that hasn't begun", async () => {
    await new Kernel(new D1ItemStore(db), () => NOW).ingest([
      course("campus-moodle", "FIT2004_S2_2025", "2025-07-20T00:00:00.000Z", "S2 2025"),
      course("campus-ed", "FIT2004", "2026-01-01T00:00:00.000Z", "S1 2026"),
      course("campus-moodle", "FIT2004_S1_2028", "2028-02-20T00:00:00.000Z", "S1 2028"),
    ]);
    expect(await unitYear("FIT2004", { db, now: () => NOW })).toBe("2026");
    expect(await unitYear("FIT2099", { db, now: () => NOW })).toBe("2027");
  });
});

describe("the marks page", () => {
  const item = (id: number, feedback: object) => ({ id, name: `Assignment ${id}`, type: "assign", feedback });
  async function open(path: string, options: { site?: () => Promise<Response>; fields?: Record<string, unknown> } = {}) {
    const unit = { id: 7, shortname: "FIT2004_S1_2027", fullname: "FIT2004 Algorithms - S1 2027" };
    const feedback: Record<number, () => object> = {
      41: () => item(41, { comments: "Cite more.", files: [], criteria: [] }),
      42: () => item(42, { comments: "", files: [{ name: "marked.pdf", url: "https://learning.example.edu/pluginfile.php/1/marked.pdf" }], criteria: [{ name: "Proof", level: "Good", score: "4" }] }),
      43: () => {
        throw new Error("timeout");
      },
    };
    const opened: number[] = [];
    const moodle = async () =>
      ({
        listCourses: async () => [unit],
        getUser: async () => ({ id: 1, fullname: "Ada", timezone: "Australia/Melbourne" }),
        getOverview: async () => ({ user: { id: 1 }, courses: [unit], todo: [], errors: [] }),
        getDue: async () => [],
        getGrades: async () => ({ items: [
          { cmid: 41, name: "Assignment 1", modname: "assign", grade: "8.00", range: "0–10", feedback: "Cite more." },
          { cmid: 42, name: "Assignment 2", modname: "assign", grade: "9.00", range: "0–10", feedback: "" },
          { cmid: 43, name: "Assignment 3", modname: "assign", grade: "7.00", range: "0–10", feedback: "" },
          { cmid: null, name: "Interview", modname: "manual", grade: "5.00", range: "0–10", feedback: "" },
          { cmid: 45, name: "Assignment 4", modname: "assign", grade: "-", feedback: "" },
        ] }),
        getActivity: async ({ activityId }: { activityId: number }) => {
          opened.push(activityId);
          return feedback[activityId]!();
        },
      }) as unknown as MoodleGateway;
    const deps: PassDeps = {
      db,
      env: {},
      credentials: new D1SourceCredentialStore(db, "admin-secret-admin-secret-0000"),
      origin: "https://unicorn.example",
      timeZone: "Australia/Melbourne",
      disabledSources: [],
      configuredSources: ["moodle"],
      caller: { actor: "Claude", via: "oauth" },
      contexts: { moodle },
      fetch: (options.site ?? (async () => new Response(html()))) as unknown as typeof fetch,
      now: () => NOW,
    };
    const result = await fetchPath({ path, options: options.fields ?? {} }, passTreeDeps(deps, new Upstream(deps), async () => ({ content: [], isError: true })));
    // The hourly sync reads the same list this way: nineteen lists share fifty calls out.
    const before = opened.length;
    await readData("moodle", "grades", { unit: "FIT2004", mode: "all", include_feedback: true }, new Upstream(deps));
    expect(opened).toHaveLength(before);
    return { result, opened, text: result.content.map((entry) => String(entry.text)).join("\n") };
  }

  it("says what the marker left under each mark, and what each assessment counts for", async () => {
    const { text, opened } = await open("/FIT2004/grades");
    expect(text).toContain("items have a mark.\nFeedback files from markers: on 1 of the 2 assignments checked, below, 1 not yet.\n- Assignment 1");
    expect(text).toContain("Assignment 1 (assign): 8.00 of 10. /moodle/items/41\n  ⟪Cite more.⟫\n  Moodle shows no file or rubric from the marker.");
    expect(text).toContain("  From the marker: marked.pdf. To read it, fetch https://learning.example.edu/pluginfile.php/1/marked.pdf\n  Rubric:\n  - name: Proof; level: Good; score: 4\n  Moodle shows no comment from the marker.");
    expect(text).toContain("Assignment 3 (assign): 7.00 of 10. /moodle/items/43\n  Whether the marker left a comment, a file or a rubric is on its page, not checked yet.");
    expect(text).toContain("Interview (manual): 5.00 of 10.\n  No comment from the marker.");
    expect(text).toContain("Assignment 4 (assign): no mark. /moodle/items/45\n");
    expect(opened.sort()).toEqual([41, 42, 43]);
    expect(text).toContain("## What each assessment counts for, from the 2027 handbook\n- ⟪Quizzes & labs⟫ (Quiz / Test): 15%");
    expect((await open("/FIT2004/moodle/grades")).text).toContain("Rules: ⟪You need 40% in the exam.");
  });

  it("still gives the marks when the handbook can't be read", async () => {
    const { result, text } = await open("/FIT2004/grades", { site: async () => new Response("", { status: 503 }) });
    expect(result.isError).toBeFalsy();
    expect(text).toContain("8.00 of 10");
    expect(text).toContain("The handbook could not be read just now, so what each assessment counts for is not known from here.");
  });

  it("opens the handbook of the unit's year, or of another", async () => {
    const asked: string[] = [];
    const site = (async (url: unknown) => (asked.push(String(url)), new Response(html()))) as unknown as () => Promise<Response>;
    expect((await open("/fit2004/handbook", { site })).text).toContain("FIT2004 Algorithms, handbook 2027");
    await open("/FIT2004/handbook", { site, fields: { year: 2026 } });
    expect(asked).toEqual(["https://handbook.monash.edu/2027/units/FIT2004", "https://handbook.monash.edu/2026/units/FIT2004"]);
    expect((await open("/FIT2004/handbook", { site: async () => new Response("", { status: 404 }), fields: { year: 2025 } })).text).toContain('The 2025 handbook has no FIT2004. For another year, fetch the same path with options {"year": 2024}.');
    expect((await open("/FIT2004/handbook", { fields: { year: "next" } })).result.isError).toBe(true);
  });
});
