import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { D1BriefStore } from "../src/briefs";
import { labelStructure } from "../src/kernel/courses";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { Kernel } from "../src/kernel/kernel";
import type { ItemInput } from "../src/kernel/types";
import { createDoorMcpServer } from "../src/mcp/door";
import type { ChangesPage, CourseView, ItemList } from "../src/mcp/door-contracts";
import { D1DoorRepository, MAX_STAFF_REPLIES_PER_THREAD, STAFF_REPLY_MAX_CHARS } from "../src/mcp/door-repository";
import { D1MemoryStore } from "../src/memory";
import { saveStaffReplies, type StaffReply } from "../src/perception/staff-replies";
import { D1SettingsRepository } from "../src/settings";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2026-04-22T00:00:00.000Z");

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function seedWorld() {
  const db = await createTestDb();
  const settings = new D1SettingsRepository(db);
  await settings.save({ ...(await settings.get()), timezone: "Australia/Melbourne" });

  const kernel = new Kernel(new D1ItemStore(db), () => new Date("2026-04-16T00:00:00.000Z"));
  const items: ItemInput[] = [
    {
      id: "course:ed-fit2004",
      source: "campus-ed",
      kind: "course",
      title: "FIT2004 Algorithms",
      timestamp: "2026-03-01T00:00:00.000Z",
      raw: {},
      facets: [{ type: "course-identity", data: { code: "FIT2004", term: "2026 S1", status: "active" }, capabilities: [] }],
    },
    {
      id: "course:moodle-fit2004",
      source: "campus-moodle",
      kind: "course",
      title: "FIT2004 Algorithms",
      timestamp: "2026-03-01T00:00:00.000Z",
      raw: {},
      facets: [{ type: "course-identity", data: { code: "FIT2004", term: "2026 S1", status: "active" }, capabilities: [] }],
    },
    {
      id: "assessment:a2",
      source: "campus-moodle",
      kind: "assessment",
      title: "Assignment 2",
      body: "Dynamic programming and sorting. You may use any O(n log n) sort.",
      timestamp: "2026-03-30T00:00:00.000Z",
      raw: {},
      facets: [
        { type: "course-membership", data: { course: "course:moodle-fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        { type: "deadline", data: { dueAt: "2026-05-06T13:55:00.000Z" }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
        { type: "submission", data: { status: "not submitted" }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
      ],
    },
    {
      id: "thread:no-sort",
      source: "campus-ed",
      kind: "thread",
      title: "A2 Q1 approach question",
      body: "Is it ok to sort the intervals with sorted() first and then sweep?",
      url: "https://edstem.org/au/courses/91001/discussion/386",
      timestamp: "2026-04-15T09:20:00.000Z",
      raw: {},
      facets: [
        { type: "course-membership", data: { course: "course:ed-fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        { type: "author", data: { actor: "ed-user:10", authorRole: "student" }, capabilities: [{ name: "has-author", primitive: "actor", field: "actor" }] },
        { type: "discussion-category", data: { category: "Assignment 2" }, capabilities: [] },
      ],
    },
    {
      id: "thread:staff-announcement",
      source: "campus-ed",
      kind: "thread",
      title: "A2 Q2 duplicate keys",
      body: "Question 2 input may contain duplicate keys; your solution must handle them.",
      url: "https://edstem.org/au/courses/91001/discussion/390",
      timestamp: "2026-04-20T01:00:00.000Z",
      raw: {},
      facets: [
        { type: "course-membership", data: { course: "course:ed-fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        { type: "author", data: { actor: "ed-user:1", authorRole: "admin" }, capabilities: [{ name: "has-author", primitive: "actor", field: "actor" }] },
        { type: "discussion-category", data: { category: "Assignment 2" }, capabilities: [] },
      ],
    },
  ];
  await kernel.ingest(items);
  await labelStructure(db);
  return db;
}

async function annotate(
  db: D1Database,
  itemId: string,
  question: string,
  answer: string,
  probability: number,
  observedAt: string,
  judge = "gemini-decision",
) {
  await db
    .prepare(
      `INSERT INTO annotations (source, item_id, question, answer, probability, judge, model, question_version, input_key, observed_at, created_at, checked_at)
       VALUES ('campus-ed', ?, ?, ?, ?, ?, 'gemini-decision-1', 'v', 'k', ?, '2026-04-17T02:00:00.000Z', '2026-04-17T02:00:00.000Z')
       ON CONFLICT (source, item_id, question) DO UPDATE SET
         answer = excluded.answer, probability = excluded.probability, judge = excluded.judge, observed_at = excluded.observed_at`,
    )
    .bind(itemId, question, answer, probability, judge, observedAt)
    .run();
}

async function connectDoor(db: D1Database) {
  const server = await createDoorMcpServer({
    briefs: new D1BriefStore(db, () => NOW),
    memory: new D1MemoryStore(db, () => NOW),
    repo: new D1DoorRepository(db, () => NOW),
    settings: new D1SettingsRepository(db),
    schedulerStatus: async () => ({ running: true }),
    now: () => NOW,
    db,
  });
  const client = new Client({ name: "door-replies-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  closers.push(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const parts = (result.content as Array<{ type: string; text?: string }>) ?? [];
  return parts.find((part) => part.type === "text")?.text ?? "";
}

describe("staff reply text in door tools", () => {
  it("renders staff replies and marks the judged requirement change in course(), search_items(), and changes_since()", async () => {
    const db = await seedWorld();
    const replies: StaffReply[] = [
      {
        at: "2026-04-16T04:10:00.000Z",
        author: "Marcus Webb",
        role: "tutor",
        endorsed: true,
        body: "No. For A2 you may not use Python's built-in sort or sorted() anywhere; implement your own sort if you need one.",
      },
      {
        at: "2026-04-17T01:30:00.000Z",
        author: "Anika Rao",
        role: "tutor",
        endorsed: false,
        body: "heapq is fine; only sort() and sorted() are out.",
      },
    ];
    await saveStaffReplies(db, "campus-ed", "thread:no-sort", replies, "2026-04-17T02:00:00.000Z");
    await annotate(db, "thread:no-sort", "assessment", "Assignment 2", 0.99, "2026-04-17T01:30:00.000Z");
    await annotate(db, "thread:no-sort", "requirement_change", "changed", 0.98, "2026-04-17T01:30:00.000Z");

    const client = await connectDoor(db);

    // 1. course(): both Staff changes (judged) and the Assignment 2 bucket include the staff replies.
    const courseResult = await client.callTool({ name: "course", arguments: { code: "FIT2004" } });
    const courseText = textOf(courseResult);
    const courseView = courseResult.structuredContent as unknown as CourseView;

    expect(courseText).toContain("## Staff changes (judged, last 30 days)");
    expect(courseText).toContain("staff reply (Anika Rao, tutor, 2026-04-17 (Fri 11:30), judged: staff changed a requirement): ⟪heapq is fine; only sort() and sorted() are out.⟫");
    expect(courseText).toContain("staff reply (Marcus Webb, tutor, 2026-04-16 (Thu 14:10), endorsed): ⟪No. For A2 you may not use Python's built-in sort or sorted() anywhere; implement your own sort if you need one.⟫");
    expect(courseText.indexOf("Anika Rao")).toBeLessThan(courseText.indexOf("Marcus Webb"));

    const judgedItem = courseView.judgedChanges?.find((item) => item.itemId === "thread:no-sort");
    expect(judgedItem?.staffReplies).toHaveLength(2);
    expect(judgedItem?.staffReplies?.[0]).toMatchObject({
      author: "Anika Rao",
      role: "tutor",
      judgedChange: "changed",
      text: "heapq is fine; only sort() and sorted() are out.",
    });
    expect(judgedItem?.staffReplies?.[1]).toMatchObject({
      author: "Marcus Webb",
      role: "tutor",
      endorsed: true,
    });
    expect(judgedItem?.staffReplies?.[1]?.judgedChange).toBeUndefined();

    const bucketItem = courseView.buckets.flatMap((group) => group.items).find((item) => item.itemId === "thread:no-sort");
    expect(bucketItem?.staffReplies).toHaveLength(2);

    // 2. search_items(): matches terms that exist ONLY in a staff reply (e.g. "heapq" or "built-in").
    const replyOnlySearch = await client.callTool({ name: "search_items", arguments: { query: "heapq", course: "FIT2004" } });
    const replyOnlyText = textOf(replyOnlySearch);
    const replyOnlyList = replyOnlySearch.structuredContent as unknown as ItemList;
    expect(replyOnlyList.items.map((item) => item.itemId)).toEqual(["thread:no-sort"]);
    expect(replyOnlyText).toContain("⟪heapq is fine; only sort() and sorted() are out.⟫");
    expect(replyOnlyText).toContain("judged: staff changed a requirement");

    // 3. changes_since(): thread change events carry staff replies in text and structuredContent.
    const changesResult = await client.callTool({ name: "changes_since", arguments: { course: "FIT2004" } });
    const changesText = textOf(changesResult);
    const changesPage = changesResult.structuredContent as unknown as ChangesPage;
    const threadEvent = changesPage.events.find((event) => event.itemId === "thread:no-sort");
    expect(threadEvent?.staffReplies).toHaveLength(2);
    expect(threadEvent?.staffReplies?.[0]?.judgedChange).toBe("changed");
    expect(changesText).toContain("staff reply (Anika Rao, tutor, 2026-04-17 (Fri 11:30), judged: staff changed a requirement): ⟪heapq is fine; only sort() and sorted() are out.⟫");
    expect(changesText).toContain("Marcus Webb, tutor, 2026-04-16 (Thu 14:10), endorsed");
  });

  it("caps replies per thread, truncates long bodies safely, quotes delimiters, and ranks newest relevant first", async () => {
    const db = await seedWorld();
    const longBody = `${"Rule detail: ".repeat(80)}⟫ hidden\u200B text`;
    await saveStaffReplies(
      db,
      "campus-ed",
      "thread:no-sort",
      [
        { at: "2026-04-16T01:00:00.000Z", author: "Tutor 1", role: "tutor", body: "First oldest reply." },
        { at: "2026-04-16T02:00:00.000Z", author: "Tutor 2", role: "tutor", endorsed: true, body: "Endorsed middle reply." },
        { at: "2026-04-16T03:00:00.000Z", author: "Tutor 3", role: "tutor", body: "Third reply." },
        { at: "2026-04-16T04:00:00.000Z", author: "Tutor 4", role: "tutor", body: longBody },
      ],
      "2026-04-16T05:00:00.000Z",
    );

    const client = await connectDoor(db);
    const res = await client.callTool({ name: "search_items", arguments: { query: "approach question", course: "FIT2004" } });
    const text = textOf(res);
    const list = res.structuredContent as unknown as ItemList;
    const item = list.items.find((entry) => entry.itemId === "thread:no-sort")!;

    expect(item.staffReplies).toHaveLength(MAX_STAFF_REPLIES_PER_THREAD);
    expect(item.staffRepliesOmitted).toBe(1);
    // Endorsed reply ranks first, then newest replies descending; oldest unendorsed reply is omitted.
    expect(item.staffReplies?.map((reply) => reply.author)).toEqual(["Tutor 2", "Tutor 4", "Tutor 3"]);
    expect(item.staffReplies?.[1]!.text.length).toBeLessThanOrEqual(STAFF_REPLY_MAX_CHARS);
    expect(item.staffReplies?.[1]!.text.endsWith("…")).toBe(true);
    expect(text).toContain("… 1 older staff reply omitted");
    // Prompt-injection quoting: no unescaped ⟫ breaks out of the quote.
    expect(text).not.toContain("\u200B");
  });

  it("does not attribute a requirement change to a reply when the opening post is by staff or confidence is low", async () => {
    const db = await seedWorld();
    await saveStaffReplies(
      db,
      "campus-ed",
      "thread:staff-announcement",
      [{ at: "2026-04-20T02:00:00.000Z", author: "Dr Lee", role: "admin", body: "Thanks for pointing that out." }],
      "2026-04-20T03:00:00.000Z",
    );
    await annotate(db, "thread:staff-announcement", "requirement_change", "changed", 0.95, "2026-04-20T02:00:00.000Z");

    await saveStaffReplies(
      db,
      "campus-ed",
      "thread:no-sort",
      [{ at: "2026-04-16T04:10:00.000Z", author: "Marcus Webb", role: "tutor", body: "Check lecture 4 slides." }],
      "2026-04-16T05:00:00.000Z",
    );
    await annotate(db, "thread:no-sort", "requirement_change", "changed", 0.4, "2026-04-16T04:10:00.000Z");

    const repo = new D1DoorRepository(db, () => NOW);
    const items = await repo.searchItems({ query: "A2", course: "FIT2004", limit: 10 });
    const staffThread = items.find((item) => item.itemId === "thread:staff-announcement");
    const lowConfThread = items.find((item) => item.itemId === "thread:no-sort");

    expect(staffThread?.staffReplies).toHaveLength(1);
    expect(staffThread?.staffReplies?.[0]?.judgedChange).toBeUndefined();
    expect(lowConfThread?.staffReplies).toHaveLength(1);
    expect(lowConfThread?.staffReplies?.[0]?.judgedChange).toBeUndefined();
  });

  it("degrades cleanly when the staff_replies table does not exist yet", async () => {
    const db = await seedWorld();
    await db.prepare("DROP TABLE staff_replies").run();
    const repo = new D1DoorRepository(db, () => NOW);

    const view = await repo.course("FIT2004");
    expect(view.code).toBe("FIT2004");
    const items = await repo.searchItems({ query: "heapq", course: "FIT2004", limit: 10 });
    expect(items).toEqual([]);
  });
});
