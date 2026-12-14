import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { fakeMoodleFetch, MOODLE_BASE } from "../evals/compare/fake-moodle";
import { generateWorld, mel } from "../evals/compare/semester";
import { labelStructure } from "../src/kernel/courses";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { ingestFiles, loadFileById, loadItemFiles, sha256Hex } from "../src/kernel/item-files";
import { Kernel } from "../src/kernel/kernel";
import { createSensesMcpServer, SENSES_INSTRUCTIONS } from "../src/mcp/senses";
import type { Judge, Judgment, Question } from "../src/perception/judge";
import { perceive, perceivedLinks } from "../src/perception/perceive";
import { staffReplyPosts } from "../src/perception/run";
import { loadStaffReplies, saveStaffReplies, staffReplyKey } from "../src/perception/staff-replies";
import type { EdPost } from "../src/plugins/campus/ed-plugin";
import { MoodlePlugin } from "../src/plugins/campus/moodle-plugin";
import { createTestDb } from "./support/sqlite-d1";

class ScriptedJudge implements Judge {
  readonly name = "scripted";
  readonly model = "scripted-1";
  constructor(private readonly fn: (input: string, questions: Question[]) => Judgment) {}
  async judge(input: string, questions: Question[]): Promise<Judgment> {
    return this.fn(input, questions);
  }
}

async function connectSenses(db: D1Database, now: Date) {
  const server = createSensesMcpServer({ db, now: () => now });
  const client = new Client({ name: "senses-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    client,
    instructions: client.getInstructions() ?? "",
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function textOf(result: unknown): string {
  const parts = ((result as { content?: unknown })?.content ?? []) as Array<{ type: string; text?: string }>;
  return parts.filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n");
}

describe("staff reply text storage", () => {
  it("extracts nested staff posts with author, role and endorsement oldest-first", () => {
    const post = (author: string, role: string | null, at: string, body: string, replies: EdPost[] = [], endorsed = false): EdPost => ({
      author,
      role,
      at,
      body,
      endorsed,
      votes: 0,
      replies,
    });
    const posts = [
      post("Alex Student", "student", "2026-04-15T10:00:00Z", "Can we use sorted()?", [
        post("Anika Rao", "tutor", "2026-04-17T01:30:00Z", "heapq is fine; sort() is out."),
      ]),
      post("Marcus Webb", "tutor", "2026-04-16T04:10:00Z", "No built-in sort or sorted().", [], true),
    ];
    expect(staffReplyPosts(posts)).toEqual([
      { at: "2026-04-16T04:10:00Z", body: "No built-in sort or sorted().", author: "Marcus Webb", role: "tutor", endorsed: true },
      { at: "2026-04-17T01:30:00Z", body: "heapq is fine; sort() is out.", author: "Anika Rao", role: "tutor", endorsed: false },
    ]);
  });

  it("persists staff replies during perceive without altering item body and preserves first_seen_at", async () => {
    const db = await createTestDb();
    const kernel = new Kernel(new D1ItemStore(db), () => new Date("2026-04-16T00:00:00Z"));
    await kernel.ingest([
      {
        id: "course:21001",
        source: "campus-ed",
        kind: "course",
        title: "FIT2004",
        timestamp: "2026-03-01T00:00:00Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT2004", status: "active" }, capabilities: [{ name: "has-course-status", primitive: "state", field: "status" }] }],
      },
      {
        id: "thread:101",
        source: "campus-ed",
        kind: "thread",
        title: "A2 Q1 approach",
        body: "Can I use sorted()?",
        timestamp: "2026-04-15T09:00:00Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:21001" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "engagement", data: { replies: 1, votes: 0, stars: 0 }, capabilities: [{ name: "has-reply-count", primitive: "scalar", field: "replies" }] },
        ],
      },
    ]);
    await labelStructure(db);

    const judge = new ScriptedJudge((_input, questions) => {
      const answers: Judgment["answers"] = {};
      for (const q of questions) {
        answers[q.id] =
          q.id === "requirement_change"
            ? { answer: "changed", probability: 0.92, distribution: { changed: 0.92, clarification: 0.05, neither: 0.03 } }
            : { answer: "no", probability: 0.99, distribution: { yes: 0.01, no: 0.99 } };
      }
      return { answers, inputTokens: 80 };
    });

    await perceive(db, judge, {
      mode: "on",
      now: () => new Date("2026-04-16T23:01:00Z"),
      staffReplies: async () => [
        { at: "2026-04-16T04:10:00Z", body: "No built-in sort() or sorted().", author: "Marcus Webb", role: "tutor", endorsed: true },
      ],
    });

    // Item body stayed untouched; full staff reply text is stored in staff_replies.
    const item = await db.prepare("SELECT body FROM items WHERE item_id = 'thread:101'").first<{ body: string }>();
    expect(item?.body).toBe("Can I use sorted()?");
    const firstLoad = await loadStaffReplies(db, [{ source: "campus-ed", itemId: "thread:101" }]);
    expect(firstLoad.get(staffReplyKey("campus-ed", "thread:101"))).toEqual([
      expect.objectContaining({
        author: "Marcus Webb",
        role: "tutor",
        body: "No built-in sort() or sorted().",
        endorsed: true,
        firstSeenAt: "2026-04-16T23:01:00.000Z",
      }),
    ]);

    // A second reply arrives later: first reply keeps its original first_seen_at.
    await saveStaffReplies(
      db,
      "campus-ed",
      "thread:101",
      [
        { at: "2026-04-16T04:10:00Z", body: "No built-in sort() or sorted().", author: "Marcus Webb", role: "tutor", endorsed: true },
        { at: "2026-04-17T01:30:00Z", body: "heapq is fine.", author: "Anika Rao", role: "tutor", endorsed: false },
      ],
      "2026-04-17T23:01:00.000Z",
    );
    const secondLoad = await loadStaffReplies(db, [{ source: "campus-ed", itemId: "thread:101" }]);
    const replies = secondLoad.get(staffReplyKey("campus-ed", "thread:101"))!;
    expect(replies).toHaveLength(2);
    expect(replies[0]!.firstSeenAt).toBe("2026-04-16T23:01:00.000Z");
    expect(replies[1]!.firstSeenAt).toBe("2026-04-17T23:01:00.000Z");
    expect(replies[1]!.body).toBe("heapq is fine.");
  });
});

describe("Moodle assignment specs and file hash versions", () => {
  it("fetches assignment intro text and attached spec files and versions changes by SHA-256 hash", async () => {
    const db = await createTestDb();
    let specVersion = 1;
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname === "/my/") {
        return new Response('<script>M.cfg = {"sesskey":"k1"};</script>');
      }
      if (url.pathname === "/lib/ajax/service.php") {
        return Response.json([
          { error: false, data: { courses: [{ id: 10, shortname: "FIT3171_S1_2026", fullname: "FIT3171 Databases", startdate: 1_772_323_200, visible: true }] } },
          {
            error: false,
            data: {
              events: [
                {
                  id: 501,
                  name: "Assignment 2 is due",
                  activityname: "Assignment 2",
                  modulename: "assign",
                  purpose: "assessment",
                  timesort: 1_777_470_900,
                  url: "https://m.example/mod/assign/view.php?id=6100105",
                  course: { id: 10 },
                },
              ],
            },
          },
        ]);
      }
      if (url.pathname === "/mod/assign/view.php") {
        const intro = specVersion === 1 ? "Submit a zip of your scripts." : "Submit a zip of your scripts. Include ER.pdf.";
        return new Response(
          `<html><body><div role="main"><div id="intro"><div class="no-overflow"><p>${intro}</p></div></div><div class="fileuploadattachments"><a href="https://m.example/pluginfile.php/6100105/mod_assign/introattachment/0/spec.txt">spec.txt</a></div></div></body></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (url.pathname === "/pluginfile.php/6100105/mod_assign/introattachment/0/spec.txt") {
        const body = specVersion === 1 ? "Spec v1: zip only." : "Spec v2: zip plus ER.pdf.";
        return new Response(body, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
      }
      return new Response("", { status: 404 });
    });

    const plugin = new MoodlePlugin({
      baseUrl: "https://m.example",
      session: "sess",
      fetch: fetcher,
      readGrades: async () => [],
      now: () => new Date("2026-04-02T00:00:00Z"),
    });

    // Pull 1: v1 spec and file
    const items1 = await plugin.pull();
    expect(items1.find((item) => item.id === "assessment:501")?.body).toBe("Submit a zip of your scripts.");
    expect(plugin.files()).toHaveLength(1);
    await new Kernel(new D1ItemStore(db), () => new Date("2026-04-02T00:00:00Z")).ingest(items1);
    const f1 = await ingestFiles(db, plugin.files(), "2026-04-02T00:00:00Z");
    expect(f1).toEqual({ added: 1, updated: 0, unchanged: 0 });

    // Pull 2: unchanged content creates no new version and no change row
    const items2 = await plugin.pull();
    await new Kernel(new D1ItemStore(db), () => new Date("2026-04-03T00:00:00Z")).ingest(items2);
    const f2 = await ingestFiles(db, plugin.files(), "2026-04-03T00:00:00Z");
    expect(f2).toEqual({ added: 0, updated: 0, unchanged: 1 });

    // Pull 3: spec & attached file edited -> new version with different SHA-256 hash
    specVersion = 2;
    const items3 = await plugin.pull();
    await new Kernel(new D1ItemStore(db), () => new Date("2026-04-15T00:00:00Z")).ingest(items3);
    const f3 = await ingestFiles(db, plugin.files(), "2026-04-15T00:00:00Z");
    expect(f3).toEqual({ added: 0, updated: 1, unchanged: 0 });

    const groups = await loadItemFiles(db, "campus-moodle", "assessment:501");
    expect(groups).toHaveLength(1);
    expect(groups[0]!.versions).toHaveLength(2);
    expect(groups[0]!.versions[0]!.version).toBe(2);
    expect(groups[0]!.versions[1]!.version).toBe(1);
    expect(groups[0]!.versions[0]!.contentHash).toBe(await sha256Hex(new TextEncoder().encode("Spec v2: zip plus ER.pdf.")));
    expect(groups[0]!.versions[1]!.contentHash).toBe(await sha256Hex(new TextEncoder().encode("Spec v1: zip only.")));
    expect(groups[0]!.versions[0]!.contentHash).not.toBe(groups[0]!.versions[1]!.contentHash);

    const latest = await loadFileById(db, "moodle-file:6100105/spec.txt");
    expect(latest?.file.version).toBe(2);
    expect(latest?.file.contentText).toBe("Spec v2: zip plus ER.pdf.");
    const older = await loadFileById(db, "moodle-file:6100105/spec.txt@1");
    expect(older?.file.version).toBe(1);
    expect(older?.file.contentText).toBe("Spec v1: zip only.");

    const fileChanges = await db.prepare("SELECT type, kind, field FROM changes WHERE kind = 'file' ORDER BY seq ASC").all();
    expect(fileChanges.results).toEqual([
      { type: "item.added", kind: "file", field: "moodle-file:6100105/spec.txt" },
      { type: "content.changed", kind: "file", field: "moodle-file:6100105/spec.txt" },
    ]);
  });

  it("fake Moodle serves versioned spec files across time for h-spec-edited", async () => {
    const world = generateWorld();
    const fit3171A2 = world.moodle.find((item) => item.signal === "fit3171-a2")!;
    let at = mel("2026-04-02 09:00");
    const fetcher = fakeMoodleFetch(world, { at: () => at });

    const page1 = await (await fetcher(`${MOODLE_BASE}/mod/assign/view.php?id=${fit3171A2.cmid}`)).text();
    expect(page1).toContain("FIT3171-A2-spec.txt");
    expect(page1).not.toContain("ER.pdf");
    const file1 = await (await fetcher(`${MOODLE_BASE}/pluginfile.php/${fit3171A2.cmid}/mod_assign/introattachment/0/FIT3171-A2-spec.txt`)).text();
    expect(file1).not.toContain("ER.pdf");

    at = mel("2026-04-15 09:00");
    const file2 = await (await fetcher(`${MOODLE_BASE}/pluginfile.php/${fit3171A2.cmid}/mod_assign/introattachment/0/FIT3171-A2-spec.txt`)).text();
    expect(file2).toContain("ER.pdf");
  });
});

describe("senses MCP server", () => {
  async function seedSensesDb() {
    const db = await createTestDb();
    const store = new D1ItemStore(db);
    await db
      .prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('app_settings', ?, '2026-03-01T00:00:00Z')")
      .bind(JSON.stringify({ timezone: "Australia/Melbourne" }))
      .run();

    // Cycle 1: 30 Mar — FIT2004 A2 released, due 1 May, with spec v1 and file v1.
    const t1 = "2026-03-30T00:00:00.000Z";
    await new Kernel(store, () => new Date(t1)).ingest([
      {
        id: "course:30101",
        source: "campus-moodle",
        kind: "course",
        title: "FIT2004 Algorithms",
        timestamp: "2026-03-01T00:00:00Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT2004_S1_2026", term: "S1 2026", status: "active" }, capabilities: [{ name: "has-visibility", primitive: "state", field: "status" }] }],
      },
      {
        id: "course:21001",
        source: "campus-ed",
        kind: "course",
        title: "FIT2004 Algorithms",
        timestamp: "2026-03-01T00:00:00Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S1 2026", status: "active" }, capabilities: [{ name: "has-course-status", primitive: "state", field: "status" }] }],
      },
      {
        id: "assessment:400105",
        source: "campus-moodle",
        kind: "assessment",
        title: "Assignment 2 is due",
        body: "Use any O(n log n) sort. Submit a zip.",
        timestamp: "2026-05-01T13:55:00.000Z",
        url: "https://learning.monash.example/mod/assign/view.php?id=6100105",
        raw: {},
        facets: [
          { type: "deadline", data: { dueAt: "2026-05-01T13:55:00.000Z" }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
          { type: "course-membership", data: { course: "course:30101" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "submission", data: { status: "unknown" }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
        ],
      },
    ]);
    await ingestFiles(
      db,
      [{
        fileId: "moodle-file:6100105/A2-spec.txt",
        source: "campus-moodle",
        itemId: "assessment:400105",
        name: "A2-spec.txt",
        url: "https://learning.monash.example/pluginfile.php/6100105/mod_assign/introattachment/0/A2-spec.txt",
        mimeType: "text/plain",
        contentText: "A2 spec v1: any O(n log n) sort.",
        bytes: new TextEncoder().encode("A2 spec v1: any O(n log n) sort."),
      }],
      t1,
    );
    await labelStructure(db);
    const cursorAfterT1 = String((await db.prepare("SELECT MAX(seq) AS n FROM changes").first<{ n: number }>())!.n);

    // Cycle 2: 8 Apr — due date moves to 6 May, spec and file update to v2, student thread + staff reply + judged flags.
    const t2 = "2026-04-08T00:00:00.000Z";
    await new Kernel(store, () => new Date(t2)).ingest([
      {
        id: "assessment:400105",
        source: "campus-moodle",
        kind: "assessment",
        title: "Assignment 2 is due",
        body: "Use any O(n log n) sort. Submit a zip. Include a readme.",
        timestamp: "2026-05-06T13:55:00.000Z",
        url: "https://learning.monash.example/mod/assign/view.php?id=6100105",
        raw: {},
        facets: [
          { type: "deadline", data: { dueAt: "2026-05-06T13:55:00.000Z" }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
          { type: "course-membership", data: { course: "course:30101" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "submission", data: { status: "unknown" }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
        ],
      },
      {
        id: "thread:3001",
        source: "campus-ed",
        kind: "thread",
        title: "A2 Q1 approach question",
        body: "Can I use Python sorted()?",
        timestamp: "2026-04-07T09:00:00.000Z",
        url: "https://edstem.org/au/courses/21001/discussion/10",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:21001" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "discussion-category", data: { category: "Assignments" }, capabilities: [] },
          { type: "engagement", data: { replies: 2, votes: 1, stars: 0 }, capabilities: [{ name: "has-reply-count", primitive: "scalar", field: "replies" }] },
        ],
      },
      {
        id: "thread:3002",
        source: "campus-ed",
        kind: "thread",
        title: "Assignment 2: stuck on Dijkstra",
        body: "Routine question about lecture example.",
        timestamp: "2026-04-07T11:00:00.000Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:21001" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "engagement", data: { replies: 1, votes: 0, stars: 0 }, capabilities: [{ name: "has-reply-count", primitive: "scalar", field: "replies" }] },
        ],
      },
    ]);
    await ingestFiles(
      db,
      [{
        fileId: "moodle-file:6100105/A2-spec.txt",
        source: "campus-moodle",
        itemId: "assessment:400105",
        name: "A2-spec.txt",
        url: "https://learning.monash.example/pluginfile.php/6100105/mod_assign/introattachment/0/A2-spec.txt",
        mimeType: "text/plain",
        contentText: "A2 spec v2: include a readme.",
        bytes: new TextEncoder().encode("A2 spec v2: include a readme."),
      }],
      t2,
    );
    await labelStructure(db);

    const judge = new ScriptedJudge((input, questions) => {
      const isNoSort = input.includes("A2 Q1 approach");
      const link = questions.find((q) => q.id === "assessment");
      const out: Judgment["answers"] = {
        requirement_change: isNoSort
          ? { answer: "changed", probability: 0.94, distribution: { changed: 0.94, clarification: 0.04, neither: 0.02 } }
          : { answer: "neither", probability: 0.96, distribution: { changed: 0.01, clarification: 0.03, neither: 0.96 } },
        instructs_ai: { answer: "no", probability: 0.99, distribution: { yes: 0.01, no: 0.99 } },
      };
      if (link && link.kind === "choice") {
        const a0 = Object.keys(link.options).find((key) => key !== "none")!;
        out.assessment = { answer: a0, probability: 0.95, distribution: { [a0]: 0.95, none: 0.05 } };
      }
      return { answers: out, inputTokens: 50 };
    });
    await perceive(db, judge, {
      mode: "on",
      now: () => new Date("2026-04-08T00:01:00.000Z"),
      staffReplies: async ({ itemId }) =>
        itemId === "thread:3001"
          ? [{ at: "2026-04-07T14:00:00.000Z", body: "No built-in sort() or sorted() allowed.", author: "Marcus Webb", role: "tutor", endorsed: true }]
          : [{ at: "2026-04-07T12:00:00.000Z", body: "Check the week 3 lecture slides.", author: "Marcus Webb", role: "tutor", endorsed: false }],
    });
    await labelStructure(db, { perceivedLinks: await perceivedLinks(db) });

    await db
      .prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('last_cycle', ?, ?)")
      .bind(
        JSON.stringify({
          at: "2026-04-21T23:00:00.000Z",
          sources: [
            { plugin: "campus-moodle", lastSyncAt: "2026-04-21T23:00:00.000Z", lastOkAt: "2026-04-21T23:00:00.000Z", failingSince: null, lastError: null },
            { plugin: "campus-ed", lastSyncAt: "2026-04-21T23:00:00.000Z", lastOkAt: "2026-04-20T23:00:00.000Z", failingSince: "2026-04-21T23:00:00.000Z", lastError: "pull:unauthorized" },
          ],
        }),
        "2026-04-21T23:00:00.000Z",
      )
      .run();

    return { db, cursorAfterT1 };
  }

  it("exposes exactly the four senses tools and concise instructions under 600 chars", async () => {
    expect(SENSES_INSTRUCTIONS.length).toBeGreaterThan(50);
    expect(SENSES_INSTRUCTIONS.length).toBeLessThan(600);
    const skill = readFileSync(path.join(process.cwd(), "src/mcp/senses-skill.md"), "utf8");
    expect(skill.trim().length).toBeGreaterThan(50);
    expect(skill.length).toBeLessThan(2000);

    const { db } = await seedSensesDb();
    const senses = await connectSenses(db, new Date("2026-04-22T00:00:00.000Z"));
    try {
      expect(senses.instructions).toBe(SENSES_INSTRUCTIONS);
      const { tools } = await senses.client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual(["changes", "dossier", "file", "now"]);
    } finally {
      await senses.close();
    }
  });

  it("now() returns the scenario clock, latest cursor, and source health", async () => {
    const { db } = await seedSensesDb();
    const senses = await connectSenses(db, new Date("2026-04-22T00:00:00.000Z"));
    try {
      const res = await senses.client.callTool({ name: "now", arguments: {} });
      const text = textOf(res);
      expect(text).toContain("2026-04-22T00:00:00.000Z");
      expect(text).toContain("Australia/Melbourne");
      expect(text).toContain("Moodle: ok");
      expect(text).toContain("Ed: FAILED (pull:unauthorized)");
      const structured = res.structuredContent as { now: string; timezone: string; latestCursor: string };
      expect(structured.now).toBe("2026-04-22T00:00:00.000Z");
      expect(structured.timezone).toBe("Australia/Melbourne");
      expect(Number(structured.latestCursor)).toBeGreaterThan(0);
    } finally {
      await senses.close();
    }
  });

  it("changes(cursor?) lists ledger changes since cursor with a new cursor and surfaces later staff replies", async () => {
    const { db, cursorAfterT1 } = await seedSensesDb();
    const senses = await connectSenses(db, new Date("2026-04-22T00:00:00.000Z"));
    try {
      const page1 = await senses.client.callTool({ name: "changes", arguments: { cursor: cursorAfterT1 } });
      const text1 = textOf(page1);
      expect(text1).toContain("deadline.changed");
      expect(text1).toContain("content.changed");
      expect(text1).toContain("file.changed");
      expect(text1).toContain("A2-spec.txt");
      expect(text1).toContain("No built-in sort() or sorted() allowed.");
      expect(text1).toContain("requirement_change=changed");

      const nextCursor = (page1.structuredContent as { nextCursor: string }).nextCursor;
      expect(Number(nextCursor.split("@")[0])).toBeGreaterThan(Number(cursorAfterT1));

      // Nothing new right after nextCursor
      const page2 = await senses.client.callTool({ name: "changes", arguments: { cursor: nextCursor } });
      expect(textOf(page2)).toContain("Changes since cursor");
      expect((page2.structuredContent as { events: unknown[] }).events).toHaveLength(0);

      // A new staff reply stored later on an older thread surfaces on the next changes(cursor) call
      await saveStaffReplies(
        db,
        "campus-ed",
        "thread:3001",
        [
          { at: "2026-04-07T14:00:00.000Z", body: "No built-in sort() or sorted() allowed.", author: "Marcus Webb", role: "tutor", endorsed: true },
          { at: "2026-04-09T02:00:00.000Z", body: "heapq is allowed.", author: "Anika Rao", role: "tutor", endorsed: false },
        ],
        "2026-04-09T09:00:00.000Z",
      );
      const page3 = await senses.client.callTool({ name: "changes", arguments: { cursor: nextCursor } });
      expect(textOf(page3)).toContain("staff.replied");
      expect(textOf(page3)).toContain("heapq is allowed.");
      const cursorAfterReply = (page3.structuredContent as { nextCursor: string }).nextCursor;
      expect(cursorAfterReply).not.toBe(nextCursor);
      const page4 = await senses.client.callTool({ name: "changes", arguments: { cursor: cursorAfterReply } });
      expect((page4.structuredContent as { staffReplyUpdates: unknown[] }).staffReplyUpdates).toHaveLength(0);
    } finally {
      await senses.close();
    }
  });

  it("dossier(assessment) returns spec versions, due-date history, staff clarifications with judged flags, and files", async () => {
    const { db } = await seedSensesDb();
    const senses = await connectSenses(db, new Date("2026-04-22T00:00:00.000Z"));
    try {
      const res = await senses.client.callTool({ name: "dossier", arguments: { assessment: "FIT2004 A2" } });
      const text = textOf(res);
      expect(text).toContain("FIT2004 — Assignment 2");
      // Due-date history
      expect(text).toContain("2026-05-01T13:55:00.000Z");
      expect(text).toContain("2026-05-06T13:55:00.000Z");
      // Spec versions
      expect(text).toContain("Spec text (2 versions)");
      expect(text).toContain("Use any O(n log n) sort. Submit a zip.");
      expect(text).toContain("Include a readme.");
      // Staff clarifications with full reply text and judged flags (routine "neither" thread omitted)
      expect(text).toContain("A2 Q1 approach question");
      expect(text).toContain("No built-in sort() or sorted() allowed.");
      expect(text).toContain("requirement_change=changed");
      expect(text).not.toContain("stuck on Dijkstra");
      // Files with version hashes
      expect(text).toContain("A2-spec.txt");
      expect(text).toContain("2 versions (changed)");
      expect(text).toContain("moodle-file:6100105/A2-spec.txt@1");
      expect(text).toContain("moodle-file:6100105/A2-spec.txt@2");

      // Listing by unit code works when narrowing or discovering assessments
      const listRes = await senses.client.callTool({ name: "dossier", arguments: { assessment: "FIT2004" } });
      expect(textOf(listRes)).toContain("FIT2004 Assignment 2");
    } finally {
      await senses.close();
    }
  });

  it("file(id) returns text content and SHA-256 hash for latest and historical versions", async () => {
    const { db } = await seedSensesDb();
    const senses = await connectSenses(db, new Date("2026-04-22T00:00:00.000Z"));
    try {
      const latest = await senses.client.callTool({ name: "file", arguments: { id: "moodle-file:6100105/A2-spec.txt" } });
      expect(latest.isError).not.toBe(true);
      expect(textOf(latest)).toContain("A2 spec v2: include a readme.");
      const latestData = latest.structuredContent as { version: number; hash: string; content: string };
      expect(latestData.version).toBe(2);
      expect(latestData.hash).toBe(await sha256Hex(new TextEncoder().encode("A2 spec v2: include a readme.")));

      const v1 = await senses.client.callTool({ name: "file", arguments: { id: "moodle-file:6100105/A2-spec.txt@1" } });
      expect(v1.isError).not.toBe(true);
      expect(textOf(v1)).toContain("A2 spec v1: any O(n log n) sort.");
      const v1Data = v1.structuredContent as { version: number; hash: string; content: string };
      expect(v1Data.version).toBe(1);
      expect(v1Data.hash).toBe(await sha256Hex(new TextEncoder().encode("A2 spec v1: any O(n log n) sort.")));
      expect(v1Data.hash).not.toBe(latestData.hash);

      const missing = await senses.client.callTool({ name: "file", arguments: { id: "moodle-file:0/missing.txt" } });
      expect(missing.isError).toBe(true);
    } finally {
      await senses.close();
    }
  });
});
