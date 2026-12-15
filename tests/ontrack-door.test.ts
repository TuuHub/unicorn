import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { fakeOnTrackFetch, ONTRACK_BASE } from "../evals/compare/fake-ontrack";
import { generateWorld, mel } from "../evals/compare/semester";
import { D1BriefStore } from "../src/briefs";
import { labelStructure } from "../src/kernel/courses";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { Kernel } from "../src/kernel/kernel";
import type { ItemInput } from "../src/kernel/types";
import { createDoorMcpServer } from "../src/mcp/door";
import type { ChangesPage, CourseView, ItemList } from "../src/mcp/door-contracts";
import { D1DoorRepository } from "../src/mcp/door-repository";
import { D1MemoryStore } from "../src/memory";
import { OnTrackPlugin } from "../src/plugins/campus/ontrack-plugin";
import { D1SettingsRepository } from "../src/settings";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date(mel("2026-04-22 10:00"));
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

function textOf(result: unknown): string {
  const content = (result as { content?: unknown }).content;
  const parts = Array.isArray(content) ? (content as Array<{ text?: string }>) : [];
  return parts.map((part) => part.text ?? "").join("\n");
}

async function seedFit2099Door() {
  const db = await createTestDb();
  const settings = new D1SettingsRepository(db);
  await settings.save({ ...(await settings.get()), timezone: "Australia/Melbourne" });

  const world = generateWorld();
  let moment = mel("2026-04-10 09:00");
  const kernel = new Kernel(new D1ItemStore(db), () => new Date(moment));

  // Moodle and Ed courses with S1 2026 term alongside OnTrack (which reports no term string).
  const lmsItems: ItemInput[] = [
    {
      id: "course:30102",
      source: "campus-moodle",
      kind: "course",
      title: "FIT2099 Object-oriented design and implementation",
      timestamp: "2026-03-02T00:00:00.000Z",
      raw: {},
      facets: [{ type: "course-identity", data: { platform: "moodle", code: "FIT2099_S1_2026", term: "S1 2026", status: "active" }, capabilities: [] }],
    },
    {
      id: "course:21002",
      source: "campus-ed",
      kind: "course",
      title: "Object-oriented design and implementation",
      timestamp: "2026-03-02T00:00:00.000Z",
      raw: {},
      facets: [{ type: "course-identity", data: { platform: "ed", code: "FIT2099 S1 2026", term: "S1 2026", status: "active" }, capabilities: [] }],
    },
    {
      id: "assessment:a2",
      source: "campus-moodle",
      kind: "assessment",
      title: "Assignment 2 (design report)",
      timestamp: mel("2026-05-08 23:55"),
      raw: {},
      facets: [
        { type: "course-membership", data: { course: "course:30102" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        { type: "deadline", data: { dueAt: mel("2026-05-08 23:55") }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
        { type: "submission", data: { status: "unknown" }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
      ],
    },
    {
      id: "thread:resubmit",
      source: "campus-ed",
      kind: "thread",
      title: "OnTrack resubmissions",
      body: "Resubmissions for tasks marked Fix and Resubmit in OnTrack close this Friday, 24 April, 23:59.",
      timestamp: mel("2026-04-20 09:30"),
      raw: { type: "announcement" },
      facets: [
        { type: "course-membership", data: { course: "course:21002" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        { type: "author", data: { actor: "ed-user:1", authorRole: "tutor" }, capabilities: [{ name: "has-author", primitive: "actor", field: "actor" }] },
      ],
    },
  ];

  const ontrack = new OnTrackPlugin({
    baseUrl: ONTRACK_BASE,
    username: "srivera",
    token: "eval-token",
    fetch: fakeOnTrackFetch(world, { at: () => moment }),
  });

  await kernel.ingest(lmsItems);
  await kernel.ingest(await ontrack.pull());
  moment = mel("2026-04-22 09:00");
  await kernel.ingest(await ontrack.pull());
  await labelStructure(db);

  const server = await createDoorMcpServer({
    briefs: new D1BriefStore(db, () => NOW),
    memory: new D1MemoryStore(db, () => NOW),
    repo: new D1DoorRepository(db, () => NOW),
    settings,
    schedulerStatus: async () => ({ running: true }),
    now: () => NOW,
    db,
  });
  const client = new Client({ name: "ontrack-door-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  closers.push(async () => {
    await client.close();
    await server.close();
  });

  return { client, db };
}

describe("OnTrack integration in the door", () => {
  it("joins FIT2099 across Moodle, Ed, and OnTrack in course() and renders tasks with feedback and date-only due dates", async () => {
    const { client } = await seedFit2099Door();

    const result = await client.callTool({ name: "course", arguments: { code: "FIT2099" } });
    const structured = result.structuredContent as unknown as CourseView;
    const text = textOf(result);

    expect(structured.ambiguous).toBe(false);
    expect(structured.code).toBe("FIT2099");
    expect(structured.term).toBe("S1 2026");
    expect(structured.sources.sort()).toEqual(["campus-ed", "campus-moodle", "campus-ontrack"]);

    // Open OnTrack tasks and Moodle A2 appear before General; complete tasks appear after General.
    const labels = structured.buckets.map((bucket) => bucket.label);
    const generalIdx = labels.indexOf("General");
    expect(generalIdx).toBeGreaterThan(0);
    expect(labels.indexOf("3.2C Sequence diagrams")).toBeLessThan(generalIdx);
    expect(labels.indexOf("4.1P Interfaces and abstraction")).toBeLessThan(generalIdx);
    expect(labels.indexOf("5.1P Exceptions")).toBeLessThan(generalIdx);
    expect(labels.indexOf("3.1P Class diagrams")).toBeGreaterThan(generalIdx);

    // Date-only OnTrack deadlines omit synthetic times (e.g. "2026-04-24 (Fri)", not "22:00").
    expect(text).toContain("due 2026-04-24 (Fri)");
    expect(text).not.toContain("2026-04-24 (Fri 22:00)");
    expect(text).toContain("fix_and_resubmit");
    expect(text).toContain("missing the return messages from GameMap");
    expect(text).toContain("label your multiplicities on every association");
    expect(text).toContain("OnTrack resubmissions");
  });

  it("includes OnTrack deadlines, open resubmissions, end-of-day-N deadlines, and unlinked staff notices in upcoming()", async () => {
    const { client, db } = await seedFit2099Door();

    // Add a Day-7 23:55 assessment (2026-04-29 23:55 Melbourne, > 7*24h after NOW=2026-04-22 10:00)
    // plus a routine staff post ("neither") and annotate the existing OnTrack resubmissions notice ("clarification").
    const kernel = new Kernel(new D1ItemStore(db), () => NOW);
    await kernel.ingest([
      {
        id: "assessment:day7-late",
        source: "campus-moodle",
        kind: "assessment",
        title: "Day 7 Late Assignment",
        timestamp: mel("2026-04-29 23:55"),
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:30102" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "deadline", data: { dueAt: mel("2026-04-29 23:55") }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
          { type: "submission", data: { status: "unknown" }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
        ],
      },
      {
        id: "thread:routine-notes",
        source: "campus-ed",
        kind: "thread",
        title: "Week 7 notes",
        body: "Lecture slides are up.",
        timestamp: mel("2026-04-20 09:15"),
        raw: { type: "announcement" },
        facets: [
          { type: "course-membership", data: { course: "course:21002" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "author", data: { actor: "ed-user:1", authorRole: "tutor" }, capabilities: [{ name: "has-author", primitive: "actor", field: "actor" }] },
        ],
      },
    ]);
    await labelStructure(db);
    await db
      .prepare(
        `INSERT INTO annotations (source, item_id, question, answer, probability, judge, model, question_version, input_key, observed_at, created_at, checked_at)
         VALUES
           ('campus-ed', 'thread:resubmit', 'assessment', 'none', 0.9, 'gemini', 'test', 'v1', 'k1', ?, ?, ?),
           ('campus-ed', 'thread:resubmit', 'requirement_change', 'clarification', 0.89, 'gemini', 'test', 'v1', 'k1', ?, ?, ?),
           ('campus-ed', 'thread:routine-notes', 'assessment', 'none', 0.99, 'gemini', 'test', 'v1', 'k2', ?, ?, ?),
           ('campus-ed', 'thread:routine-notes', 'requirement_change', 'neither', 0.97, 'gemini', 'test', 'v1', 'k2', ?, ?, ?)`,
      )
      .bind(
        mel("2026-04-20 09:30"), NOW.toISOString(), NOW.toISOString(),
        mel("2026-04-20 09:30"), NOW.toISOString(), NOW.toISOString(),
        mel("2026-04-20 09:15"), NOW.toISOString(), NOW.toISOString(),
        mel("2026-04-20 09:15"), NOW.toISOString(), NOW.toISOString(),
      )
      .run();

    const next7 = await client.callTool({ name: "upcoming", arguments: { days: 7 } });
    const next7Structured = next7.structuredContent as unknown as ItemList & { recentStaffNotices?: ItemList["items"] };
    const next7Titles = next7Structured.items.map((item) => item.title);
    const next7Text = textOf(next7);

    // Includes future OnTrack tasks, open fix_and_resubmit task, and Day 7 23:55 local deadline.
    expect(next7Titles).toEqual(
      expect.arrayContaining(["3.2C Sequence diagrams", "5.1P Exceptions", "5.2C Design by contract", "Day 7 Late Assignment"]),
    );
    expect(next7Titles).not.toContain("4.1P Interfaces and abstraction");
    expect(next7Titles).not.toContain("3.1P Class diagrams");
    expect(next7Text).toContain("due 2026-04-24 (Fri)");
    // Unlinked judged staff notice surfaces; routine "neither" notice stays out.
    expect(next7Structured.recentStaffNotices?.map((item) => item.title)).toEqual(["OnTrack resubmissions"]);
    expect(next7Text).toContain("Recent staff notices");
    expect(next7Text).toContain("OnTrack resubmissions");
    expect(next7Text).not.toContain("Week 7 notes");

    const withOverdue = await client.callTool({ name: "upcoming", arguments: { days: 7, includeOverdue: true } });
    const overdueTitles = (withOverdue.structuredContent as unknown as ItemList).items.map((item) => item.title);
    expect(overdueTitles).toContain("3.2C Sequence diagrams");
    // Submitted/complete tasks are not listed as overdue.
    expect(overdueTitles).not.toContain("4.1P Interfaces and abstraction");
    expect(overdueTitles).not.toContain("3.1P Class diagrams");
  });

  it("finds OnTrack tutor feedback text via search_items()", async () => {
    const { client } = await seedFit2099Door();

    const byFeedback = await client.callTool({ name: "search_items", arguments: { query: "multiplicities", course: "FIT2099" } });
    const hits = (byFeedback.structuredContent as unknown as ItemList).items;
    expect(hits.some((item) => item.source === "campus-ontrack" && item.title === "3.1P Class diagrams")).toBe(true);
    expect(textOf(byFeedback)).toContain("Tessa Moore");
    expect(textOf(byFeedback)).toContain("label your multiplicities on every association");

    const byAbbrev = await client.callTool({ name: "search_items", arguments: { query: "3.1P", course: "FIT2099" } });
    expect((byAbbrev.structuredContent as unknown as ItemList).items[0]?.title).toBe("3.1P Class diagrams");
  });

  it("reports OnTrack status changes and new tutor feedback in changes_since()", async () => {
    const { client } = await seedFit2099Door();

    const result = await client.callTool({ name: "changes_since", arguments: { course: "FIT2099", since: "2026-04-21" } });
    const page = result.structuredContent as unknown as ChangesPage;
    const text = textOf(result);

    expect(page.events.some((event) => event.source === "campus-ontrack" && event.type === "state.changed" && event.after === "fix_and_resubmit")).toBe(true);
    expect(page.events.some((event) => event.source === "campus-ontrack" && event.type === "content.changed" && event.title === "3.2C Sequence diagrams")).toBe(true);
    expect(text).toContain("fix_and_resubmit");
    expect(text).toContain("missing the return messages from GameMap");
  });
});
