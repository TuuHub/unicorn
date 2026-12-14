import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { D1ActivityLog } from "../src/activity";
import { memoryNudge, readAllMemory, renderMemorySnapshot, writeMemory } from "../src/agent-memory";
import { D1BriefStore } from "../src/briefs";
import { labelStructure } from "../src/kernel/courses";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { Kernel } from "../src/kernel/kernel";
import type { ItemInput, StoredItem } from "../src/kernel/types";
import { D1MemoryStore } from "../src/memory";
import { buildInstructions, COLD_START_LINE, sourcesFirstLine, createDoorMcpServer, PLAYBOOK_GUIDE, handleDoorStatelessRequest, type DoorDeps } from "../src/mcp/door";
import type { CourseView } from "../src/mcp/door-contracts";
import { D1DoorRepository } from "../src/mcp/door-repository";
import { createAdminMcpServer, type McpRepository } from "../src/mcp/server";
import { PLAYBOOKS } from "../src/playbooks";
import { CanvasPlugin } from "../src/plugins/campus/canvas-plugin";
import { DeclarativePlugin, parsePluginManifest } from "../src/plugins/declarative/plugin";
import { D1SettingsRepository } from "../src/settings";
import { D1UserToolStore, renderRows } from "../src/tools/user-tools";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2026-09-20T08:00:00.000Z");

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function callStateless(deps: DoorDeps, method: string, params: Record<string, unknown> = {}) {
  const req = new Request("https://unicorn.example/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
  });
  const res = await handleDoorStatelessRequest(req, { jsonrpc: "2.0", id: 1, method, params }, deps);
  if (!res) throw new Error(`Expected fast-path response for ${method}`);
  return (await res.json()) as { result: Record<string, unknown> };
}

async function seedRichWorld() {
  const db = await createTestDb();
  const store = new D1ItemStore(db);
  const kernel = new Kernel(store, () => NOW);

  const longSpec =
    "Assignment 1 Specification — Dynamic Programming & Graph Algorithms. ".repeat(35) +
    "Submission deadline: Friday 23:55 AEST via Moodle. Weight: 25%. Late penalty: 10% per day.";
  const longThreadBody =
    "Hi everyone, I am stuck on Question 3 part (b) when handling negative edges in the DAG relaxation step. " +
    "for u in topo_order: relax(u, v) ... ".repeat(35);

  const items: ItemInput[] = [
    {
      id: "course:fit2004",
      source: "campus-moodle",
      kind: "course",
      title: "FIT2004 Algorithms and data structures",
      url: "https://learning.example.edu/course/2004",
      timestamp: "2026-07-20T00:00:00.000Z",
      raw: null,
      facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S2 2026", status: "active" }, capabilities: [] }],
    },
    {
      id: "course:ed-fit2004",
      source: "campus-ed",
      kind: "course",
      title: "FIT2004 S2 2026",
      url: "https://edstem.org/courses/2004",
      timestamp: "2026-07-20T00:00:00.000Z",
      raw: null,
      facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S2 2026", status: "active" }, capabilities: [] }],
    },
    {
      id: "assessment:1",
      source: "campus-moodle",
      kind: "assessment",
      title: "Assignment 1",
      body: longSpec,
      url: "https://learning.example.edu/mod/assign/1",
      timestamp: "2026-08-01T00:00:00.000Z",
      raw: null,
      facets: [
        { type: "course-membership", data: { course: "course:fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        { type: "deadline", data: { dueAt: "2026-09-25T13:55:00.000Z" }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
        { type: "submission", data: { status: "not submitted" }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
      ],
    },
    {
      id: "assessment:2",
      source: "campus-moodle",
      kind: "assessment",
      title: "Final Exam",
      body: "FIT2004 Final Exam — 2 hours, closed book, 50% weighting, 45% hurdle.",
      url: "https://learning.example.edu/mod/assign/2",
      timestamp: "2026-08-05T00:00:00.000Z",
      raw: null,
      facets: [
        { type: "course-membership", data: { course: "course:fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        { type: "deadline", data: { dueAt: "2026-11-10T01:00:00.000Z" }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
      ],
    },
    {
      id: "thread:staff-1",
      source: "campus-ed",
      kind: "thread",
      title: "Exam revision & past paper guide",
      body: "Past exam papers for 2023-2025 are now uploaded. Focus on DP recurrences and max-flow reductions.",
      url: "https://edstem.org/courses/2004/discussion/1",
      timestamp: "2026-09-18T05:00:00.000Z",
      raw: null,
      facets: [
        { type: "course-membership", data: { course: "course:ed-fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        { type: "author", data: { actor: "ed-user:1", authorRole: "staff" }, capabilities: [{ name: "has-author", primitive: "actor", field: "actor" }] },
        { type: "ed-thread", data: { type: "announcement", category: "Final Exam" }, capabilities: [] },
      ],
    },
  ];

  // 25 student threads in Assignment 1 and General so summary bounding kicks in.
  for (let i = 1; i <= 25; i += 1) {
    items.push({
      id: `thread:student-${i}`,
      source: "campus-ed",
      kind: "thread",
      title: i % 5 === 0 ? `Exam practice test question #${i}` : `Student question #${i}`,
      body: `${longThreadBody} [post #${i}]`,
      url: `https://edstem.org/courses/2004/discussion/${100 + i}`,
      timestamp: new Date(NOW.getTime() - i * 3_600_000).toISOString(),
      raw: null,
      facets: [
        { type: "course-membership", data: { course: "course:ed-fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        { type: "author", data: { actor: `ed-user:${10 + i}`, authorRole: "student" }, capabilities: [{ name: "has-author", primitive: "actor", field: "actor" }] },
        { type: "ed-thread", data: { type: "question", category: i <= 15 ? "Assignment 1" : "General" }, capabilities: [] },
      ],
    });
  }

  await kernel.ingest(items);
  await labelStructure(db);

  // Edit longSpec so a content.changed + deadline.changed event exists.
  await kernel.ingest([
    {
      ...items.find((item) => item.id === "assessment:1")!,
      body: longSpec.replace("Weight: 25%.", "Weight: 30%. Bonus 5% for O(V log V)."),
      facets: [
        { type: "course-membership", data: { course: "course:fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        { type: "deadline", data: { dueAt: "2026-09-27T13:55:00.000Z" }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
        { type: "submission", data: { status: "not submitted" }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
      ],
    },
  ]);

  const memory = new D1MemoryStore(db, () => NOW);
  await writeMemory(memory, "user", [{ action: "add", content: "Year 3 CS at Monash, aims for HD in FIT2004." }]);
  await writeMemory(memory, "notes", [
    { action: "add", content: "2026-09-18: waiting on tutor reply re FIT2004 A1." },
    { action: "add", content: "2026-09-16: study group Tuesdays 14:00." },
  ]);
  await memory.save("term", "FIT2004 Algorithms and data structures (S2 2026)");

  const briefs = new D1BriefStore(db, () => NOW);
  const deps: DoorDeps = {
    briefs,
    memory,
    repo: new D1DoorRepository(db),
    settings: new D1SettingsRepository(db),
    schedulerStatus: async () => ({ running: true }),
    now: () => NOW,
    db,
    activity: new D1ActivityLog(db, () => NOW),
  };

  return { db, deps, briefs, memory };
}

describe("token efficiency optimizations", () => {
  it("keeps initialize instructions KV-cache-stable across minutes, with the clock and unread brief count in the last line", async () => {
    const { deps, briefs } = await seedRichWorld();
    const res1 = await callStateless({ ...deps, now: () => NOW }, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    const res2 = await callStateless({ ...deps, now: () => new Date(NOW.getTime() + 180_000) }, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });

    const instr1 = res1.result.instructions as string;
    const instr2 = res2.result.instructions as string;
    // Only the last line (session clock + unread count) may differ between sessions on one day.
    const prefix = (text: string) => text.slice(0, text.lastIndexOf("\n\n"));
    expect(prefix(instr1)).toBe(prefix(instr2));
    expect(instr1).not.toBe(instr2);
    expect(instr1).toContain("Unread briefs: 0");

    await briefs.insert({ id: "b-1", kind: "digest", subject: "2026-09-20", title: "Daily digest", body: "Updates." });
    const res3 = await callStateless({ ...deps, now: () => NOW }, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    const instr3 = res3.result.instructions as string;
    expect(instr3).toContain("Unread briefs: 1");
    // Prefix up to the memory snapshot stays identical even when unread count changes.
    expect(instr3.slice(0, instr3.indexOf("Unread briefs:"))).toBe(instr1.slice(0, instr1.indexOf("Unread briefs:")));
  });

  it("emits no memory nudge when memory is healthy, and omits duplicated purpose in snapshot", async () => {
    const { memory } = await seedRichWorld();
    const views = await readAllMemory(memory);
    expect(memoryNudge(views, NOW)).toBe("");

    const snapshot = renderMemorySnapshot(views, NOW);
    expect(snapshot).toContain("USER PROFILE [");
    expect(snapshot).not.toContain("who this user is and how they like to work");
    const later = new Date(NOW.getTime() + 600_000);
    expect(buildInstructions(views, later)).not.toContain(later.toISOString().slice(0, 16));
  });

  it("puts the cold-start rule inside the first 2,048 characters only while the profile is empty", async () => {
    const { memory } = await seedRichWorld();
    const known = await readAllMemory(memory);
    expect(buildInstructions(known, NOW)).not.toContain(COLD_START_LINE);
    const cold = known.map((view) => (view.target === "user" ? { ...view, entries: [], items: [] } : view));
    const instructions = buildInstructions(cold, NOW);
    expect(instructions.slice(0, 2048)).toContain(COLD_START_LINE);
    expect(memoryNudge(cold, NOW)).toMatch(/run_playbook\(\{name:"onboard"\}\)/);
  });

  it("names only the sources set up for this student in the sources line", async () => {
    const all = sourcesFirstLine(["Ed Discussion", "Moodle", "Canvas", "Gmail"]);
    expect(all).toContain("this student's Ed, Moodle, Canvas and email (Gmail), synced hourly");
    const moodleOnly = sourcesFirstLine(["Moodle"]);
    expect(moodleOnly).toContain("this student's Moodle, synced hourly");
    expect(moodleOnly).not.toMatch(/Canvas|Ed\b|email|Gmail/);
    expect(sourcesFirstLine([])).toContain("No campus source is connected");
    expect(sourcesFirstLine(undefined)).not.toMatch(/Moodle|Canvas|Ed\b|Gmail/);

    const { memory } = await seedRichWorld();
    const views = await readAllMemory(memory);
    expect(buildInstructions(views, NOW, [], { sources: ["Canvas"] })).toContain(sourcesFirstLine(["Canvas"]));
    for (const line of [all, moodleOnly]) expect(line).toContain("upcoming (deadlines), changes_since, course, search, memory, plan, briefs, notes, settings, run_playbook");
  });

  it("keeps the date, memory, cold-start rule and every playbook inside the 2,048 characters Claude Code keeps", async () => {
    const { memory } = await seedRichWorld();
    const known = await readAllMemory(memory);
    const cold = known.map((view) => (view.target === "user" ? { ...view, entries: [], items: [] } : view));
    // The longest header: a cold start and a long time zone name.
    const longDay = new Date("2026-09-30T02:00:00Z");
    for (const views of [known, cold]) {
      for (const timeZone of ["UTC", "America/Argentina/ComodRivadavia", "Australia/Melbourne"]) {
        // Every source set up: the longest sources line.
        const sources = ["Ed Discussion", "Moodle", "Canvas", "Gmail"];
        const head = buildInstructions(views, longDay, [], { timeZone, userInstructions: "x".repeat(2000), sources }).slice(0, 2048);
        expect(head).toMatch(/^Today is \w{3} 2026-09-(29|30) /);
        expect(head).toContain("memory({snapshot:true})");
        expect(head).toContain(sourcesFirstLine(sources));
        expect(head).toContain(PLAYBOOK_GUIDE);
        if (views === cold) expect(head).toContain(COLD_START_LINE);
      }
    }
    for (const playbook of PLAYBOOKS) expect(PLAYBOOK_GUIDE).toContain(`- ${playbook.id}: `);
  });

  it("strips $schema from inputSchema across Door fast path, Door McpServer, User Tools, and Admin MCP", async () => {
    const { db, deps } = await seedRichWorld();
    await new D1UserToolStore(db, () => NOW).define({
      name: "fit_items",
      description: "Items for FIT2004",
      inputSchema: {},
      sql: "SELECT title, body FROM v_items WHERE course = 'FIT2004' LIMIT 5",
    });

    const fastList = await callStateless(deps, "tools/list", {});
    const fastTools = fastList.result.tools as Array<{ name: string; inputSchema: Record<string, unknown> }>;
    expect(fastTools.map((t) => t.name).slice(0, 10)).toEqual(["upcoming", "changes_since", "course", "search", "memory", "plan", "briefs", "notes", "settings", "run_playbook"]);
    expect(fastTools.every((t) => !("$schema" in t.inputSchema))).toBe(true);

    const doorServer = await createDoorMcpServer(deps);
    const doorClient = new Client({ name: "c1", version: "0" });
    const [a1, b1] = InMemoryTransport.createLinkedPair();
    await doorServer.connect(b1);
    await doorClient.connect(a1);
    closers.push(async () => {
      await doorClient.close();
      await doorServer.close();
    });
    const sdkDoorTools = (await doorClient.listTools()).tools;
    expect(sdkDoorTools.every((t) => !("$schema" in (t.inputSchema as Record<string, unknown>)))).toBe(true);

    const adminServer = createAdminMcpServer({} as McpRepository, { db });
    const adminClient = new Client({ name: "c2", version: "0" });
    const [a2, b2] = InMemoryTransport.createLinkedPair();
    await adminServer.connect(b2);
    await adminClient.connect(a2);
    closers.push(async () => {
      await adminClient.close();
      await adminServer.close();
    });
    const adminTools = (await adminClient.listTools()).tools;
    expect(adminTools.every((t) => !("$schema" in (t.inputSchema as Record<string, unknown>)))).toBe(true);
  });

  it("focuses content.changed diffs in changes_since while preserving exact scalar diffs", async () => {
    const { deps } = await seedRichWorld();
    const res = await callStateless(deps, "tools/call", {
      name: "changes_since",
      arguments: { cursor: "0", limit: 200, types: ["content.changed", "deadline.changed"] },
    });
    const text = (res.result.content as Array<{ text: string }>)[0]!.text;
    // Exact scalar diff preserved
    expect(text).toContain('before: "2026-09-25T13:55:00.000Z" → after: "2026-09-27T13:55:00.000Z"');
    // Focused content.changed diff preserves the exact weight edit without dumping 2x 2.5KB bodies
    expect(text).toContain("Weight: 25%.");
    expect(text).toContain("Weight: 30%. Bonus 5% for O(V log V).");
    expect(text).toContain("(+25 chars)");
    expect(text).not.toContain('title: "Assignment 1"');
    expect(text.length).toBeLessThan(1200);
  });

  it("deduplicates run_playbook prefetches, renders compact JSON, and fixes catch-up noCursor limit", async () => {
    const { deps } = await seedRichWorld();

    // forum-brief filters types & renders compact JSON (no 2-space indent) with focused diff
    const forumRes = await callStateless(deps, "tools/call", { name: "run_playbook", arguments: { name: "forum-brief" } });
    const forumText = (forumRes.result.content as Array<{ text: string }>)[0]!.text;
    const forumData = (forumRes.result.structuredContent as { data: { events: Array<{ type: string }> } }).data;
    expect(forumData.events.every((e) => e.type === "notice.posted" || e.type === "content.changed")).toBe(true);
    expect(forumText).not.toContain('\n  "cursor"');
    expect(forumText.length).toBeLessThan(5500);

    // exam-prep deduplicates examItems & upcoming already present in course
    const examRes = await callStateless(deps, "tools/call", { name: "run_playbook", arguments: { name: "exam-prep", course: "FIT2004" } });
    const examData = (examRes.result.structuredContent as {
      data: {
        examItems: Array<{ ref?: string; itemId?: string }>;
        upcoming: Array<{ ref?: string; itemId?: string }>;
      };
    }).data;
    expect(examData.examItems.some((entry) => entry.ref === "campus-moodle:assessment:2")).toBe(true);
    expect(examData.upcoming.every((entry) => typeof entry.ref === "string")).toBe(true);

    // onboard drops duplicated memory dump (already in instructions)
    const onboardRes = await callStateless(deps, "tools/call", { name: "run_playbook", arguments: { name: "onboard" } });
    const onboardData = (onboardRes.result.structuredContent as { data: Record<string, unknown> }).data;
    expect(onboardData).not.toHaveProperty("memory");
    expect(onboardData).toHaveProperty("term");

    // catch-up without prior cursor returns >20 events (not silently capped to 20!)
    const catchUpRes = await callStateless(deps, "tools/call", { name: "run_playbook", arguments: { name: "catch-up" } });
    const catchUpData = (catchUpRes.result.structuredContent as { data: { events: unknown[] } }).data;
    expect(catchUpData.events.length).toBeGreaterThan(20);

    // weekly-plan playbook no longer calls redundant upcoming({ days: 7 })
    const weekly = PLAYBOOKS.find((p) => p.id === "weekly-plan")!;
    expect(weekly.procedure).not.toContain("days: 7");
  });

  it("bounds noisy course buckets in summary mode, preserves all assessments/staff, and expands in full mode", async () => {
    const { deps } = await seedRichWorld();
    const summaryRes = await callStateless(deps, "tools/call", { name: "course", arguments: { code: "FIT2004" } });
    const summaryView = summaryRes.result.structuredContent as CourseView;
    const summaryText = (summaryRes.result.content as Array<{ text: string }>)[0]!.text;

    expect(summaryView.matches).toBeUndefined();
    const general = summaryView.buckets.find((b) => b.bucket === "course/FIT2004/general")!;
    expect(general.items.length).toBeLessThanOrEqual(12);
    expect(general.omittedCount).toBeGreaterThan(0);
    // Assessment & staff post ALWAYS kept with snippets
    const a1 = summaryView.buckets.find((b) => b.bucket === "course/FIT2004/assignment-1")!;
    const a1Item = a1.items.find((i) => i.itemId === "assessment:1")!;
    expect(a1Item.snippet).toBeTruthy();
    const staffPost = summaryView.buckets.flatMap((b) => b.items).find((i) => i.itemId === "thread:staff-1")!;
    expect(staffPost.staff).toBe(true);
    expect(staffPost.snippet).toContain("Past exam papers");
    // Bucket string not repeated on item lines inside a bucket section
    expect(summaryText).not.toContain("— course/FIT2004/general");
    expect(summaryText).not.toContain("— course/FIT2004/assignment-1");
    expect(summaryText).toContain('detail:"full"');

    // Full mode returns every item
    const fullRes = await callStateless(deps, "tools/call", { name: "course", arguments: { code: "FIT2004", detail: "full" } });
    const fullView = fullRes.result.structuredContent as CourseView;
    const generalFull = fullView.buckets.find((b) => b.bucket === "course/FIT2004/general")!;
    expect(generalFull.items.length).toBe(general.items.length + (general.omittedCount ?? 0));
    expect(generalFull.omittedCount).toBeUndefined();
  });

  it("supports get_briefs summaryOnly & kind filters, upcoming limit, and stops echoing large save_plan/memory payloads", async () => {
    const { deps, briefs } = await seedRichWorld();
    const bigBody = "Line of detailed summary.\n".repeat(120);
    await briefs.insert({ id: "b-digest", kind: "digest", subject: "2026-09-20", title: "Digest", body: bigBody });
    await briefs.insert({ id: "b-forum", kind: "forum-brief", subject: "all", title: "Forum", body: bigBody });

    const summaryBriefs = await callStateless(deps, "tools/call", {
      name: "get_briefs",
      arguments: { unreadOnly: true, kind: "digest", summaryOnly: true },
    });
    const summaryText = (summaryBriefs.result.content as Array<{ text: string }>)[0]!.text;
    const summaryList = summaryBriefs.result.structuredContent as { briefs: Array<{ id: string; body: string }> };
    expect(summaryList.briefs.map((b) => b.id)).toEqual(["b-digest"]);
    expect(summaryList.briefs[0]!.body).toBe("");
    expect(summaryText.length).toBeLessThan(350);

    // upcoming honors explicit limit
    const up = await callStateless(deps, "tools/call", { name: "upcoming", arguments: { days: 120, limit: 1 } });
    expect((up.result.structuredContent as { items: unknown[] }).items).toHaveLength(1);

    // save_plan does not echo 8KB content in text, keeps structuredContent intact
    const bigPlan = "- [ ] Study DP recurrences\n".repeat(300);
    const saved = await callStateless(deps, "tools/call", {
      name: "save_plan",
      arguments: { kind: "weekly", subject: "2026-W39", content: bigPlan },
    });
    const savedText = (saved.result.content as Array<{ text: string }>)[0]!.text;
    expect(savedText.length).toBeLessThan(250);
    expect(savedText).not.toContain("Study DP recurrences");
    expect((saved.result.structuredContent as { plan: { content: string } }).plan.content).toBe(bigPlan);

    // memory add returns concise stats without re-dumping all existing entries
    const mem = await callStateless(deps, "tools/call", {
      name: "memory",
      arguments: { target: "notes", operations: [{ action: "add", content: "2026-09-20: booked room" }] },
    });
    const memText = (mem.result.content as Array<{ text: string }>)[0]!.text;
    expect(memText.length).toBeLessThan(220);
    expect(memText).not.toContain("waiting on tutor reply");
  });

  it("keeps user-tools structuredContent.rows lossless under safety cap, strips HTML in RSS feeds, and clips admin describe_schema/get_item", async () => {
    // 1. user-tools keeps machine-readable values lossless while clipping markdown table cells & flagging giant blobs
    const longUrl = `https://learning.example.edu/mod/assign/view.php?id=12345&token=${"a".repeat(320)}`;
    const lossless = renderRows([{ title: "Thread 1", url: longUrl, count: 42 }]);
    expect(lossless.rows[0]!.url).toBe(longUrl);
    expect(lossless.truncated).toBe(false);
    expect(lossless.clippedColumns).toBeUndefined();
    expect(lossless.text).not.toContain(longUrl); // markdown table cell still clipped at 200 chars

    const hugeBody = "A".repeat(3000);
    const clipped = renderRows([{ title: "Thread 1", body: hugeBody, count: 42 }]);
    expect((clipped.rows[0]!.body as string).length).toBeLessThanOrEqual(2048);
    expect(clipped.truncated).toBe(true);
    expect(clipped.clippedColumns).toEqual(["body"]);
    expect(clipped.text).toContain("cells clipped in body");
    expect(clipped.rows[0]!.count).toBe(42);

    // 2. RSS HTML stripping
    const manifest = parsePluginManifest({
      version: 1,
      id: "campus-news",
      name: "Campus News",
      format: "rss",
      url: "https://example.edu/feed.xml",
      mapping: {
        id: { path: "guid" },
        kind: { value: "announcement" },
        title: { path: "title" },
        body: { path: "description" },
        timestamp: { path: "publishedAt" },
      },
    });
    const rssXml = `<?xml version="1.0"?><rss version="2.0"><channel><item>
      <guid>g1</guid>
      <title>Week 8 &amp; Lab Updates</title>
      <pubDate>Sun, 20 Sep 2026 08:00:00 GMT</pubDate>
      <description><![CDATA[<div class="post"><script>alert(1)</script><p>Bring your &quot;laptop&quot; &amp; charger.</p></div>]]></description>
    </item></channel></rss>`;
    const plugin = new DeclarativePlugin(manifest, {}, vi.fn<typeof fetch>().mockResolvedValue(new Response(rssXml)));
    const pulled = await plugin.pull();
    expect(pulled[0]!.title).toBe("Week 8 & Lab Updates");
    expect(pulled[0]!.body).toBe('Bring your "laptop" & charger.');

    // 3. Admin describe_schema clips long example strings & get_item omits raw by default
    const { db } = await seedRichWorld();
    const storedItem: StoredItem = {
      source: "campus-moodle",
      id: "assessment:1",
      kind: "assessment",
      title: "Assignment 1",
      body: "spec",
      timestamp: NOW.toISOString(),
      raw: { huge: "X".repeat(5000) },
      facets: [{ type: "deadline", data: { dueAt: NOW.toISOString() }, capabilities: [] }],
      contentHash: "abc",
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    };
    const adminServer = createAdminMcpServer(
      { find: vi.fn().mockResolvedValue(storedItem) } as unknown as McpRepository,
      { db },
    );
    const adminClient = new Client({ name: "c-admin", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await adminServer.connect(b);
    await adminClient.connect(a);
    closers.push(async () => {
      await adminClient.close();
      await adminServer.close();
    });

    const schemaRes = await adminClient.callTool({ name: "describe_schema", arguments: {} });
    const schema = JSON.parse((schemaRes.content as Array<{ text: string }>)[0]!.text) as Record<
      string,
      { example: Record<string, unknown> | null }
    >;
    const vItemsBody = schema.v_items!.example?.body;
    if (typeof vItemsBody === "string") {
      expect(vItemsBody.length).toBeLessThanOrEqual(120);
    }

    const itemDefault = await adminClient.callTool({ name: "get_item", arguments: { source: "campus-moodle", itemId: "assessment:1" } });
    const parsedDefault = JSON.parse((itemDefault.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown>;
    expect(parsedDefault).not.toHaveProperty("raw");
    expect(parsedDefault).toHaveProperty("facets");

    const itemWithRaw = await adminClient.callTool({
      name: "get_item",
      arguments: { source: "campus-moodle", itemId: "assessment:1", includeRaw: true, includeFacets: false },
    });
    const parsedWithRaw = JSON.parse((itemWithRaw.content as Array<{ text: string }>)[0]!.text) as Record<string, unknown>;
    expect(parsedWithRaw).toHaveProperty("raw");
    expect(parsedWithRaw).not.toHaveProperty("facets");
  });

  // --- Adversarial review regression tests (all 8 fixes) ---

  it("partitions SQL bucket limits per bucket so a noisy bucket never starves later buckets or assessments", async () => {
    const db = await createTestDb();
    const store = new D1ItemStore(db);
    const kernel = new Kernel(store, () => NOW);
    const items: ItemInput[] = [
      {
        id: "course:fit2004",
        source: "campus-moodle",
        kind: "course",
        title: "FIT2004",
        timestamp: "2026-07-20T00:00:00.000Z",
        raw: null,
        facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S2 2026", status: "active" }, capabilities: [] }],
      },
      {
        id: "course:ed-fit2004",
        source: "campus-ed",
        kind: "course",
        title: "FIT2004",
        timestamp: "2026-07-20T00:00:00.000Z",
        raw: null,
        facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S2 2026", status: "active" }, capabilities: [] }],
      },
      {
        id: "assessment:z-exam",
        source: "campus-moodle",
        kind: "assessment",
        title: "Z Final Exam",
        body: "Exam spec",
        timestamp: "2026-08-01T00:00:00.000Z",
        raw: null,
        facets: [
          { type: "course-membership", data: { course: "course:fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "deadline", data: { dueAt: "2026-11-10T01:00:00.000Z" }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
        ],
      },
    ];
    // 520 student threads in an alphabetically earlier bucket ("course/FIT2004/general")
    for (let i = 1; i <= 520; i += 1) {
      items.push({
        id: `thread:s-${i}`,
        source: "campus-ed",
        kind: "thread",
        title: `Student chatter #${i}`,
        body: `Body ${i}`,
        timestamp: new Date(NOW.getTime() - i * 60_000).toISOString(),
        raw: null,
        facets: [
          { type: "course-membership", data: { course: "course:ed-fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        ],
      });
    }
    await kernel.ingest(items);
    await labelStructure(db);

    const repo = new D1DoorRepository(db);
    const view = await repo.course("FIT2004");
    const zBucket = view.buckets.find((b) => b.bucket === "course/FIT2004/z-final-exam");
    expect(zBucket).toBeDefined();
    expect(zBucket!.items.map((i) => i.itemId)).toEqual(["assessment:z-exam"]);
    const general = view.buckets.find((b) => b.bucket === "course/FIT2004/general")!;
    expect(general.items).toHaveLength(12);
    expect(general.omittedCount).toBe(510); // 520 threads + 2 course items - 12 kept

    // Life buckets also partition independently (>300 in life/admin never starves life/other)
    const lifeInputs: ItemInput[] = [];
    for (let i = 1; i <= 310; i += 1) {
      lifeInputs.push({
        id: `email:admin-${i}`,
        source: "gmail",
        kind: "email",
        title: `Admin notice #${i}`,
        timestamp: new Date(NOW.getTime() - i * 60_000).toISOString(),
        raw: null,
        facets: [],
      });
    }
    lifeInputs.push({
      id: "email:other-1",
      source: "gmail",
      kind: "email",
      title: "Club meetup",
      timestamp: "2026-08-01T00:00:00.000Z",
      raw: null,
      facets: [],
    });
    await kernel.ingest(lifeInputs);
    await db.prepare("UPDATE items SET bucket = 'life/admin' WHERE source = 'gmail' AND item_id LIKE 'email:admin-%'").run();
    await db.prepare("UPDATE items SET bucket = 'life/other' WHERE source = 'gmail' AND item_id = 'email:other-1'").run();
    const lifeView = await repo.life();
    const adminBucket = lifeView.buckets.find((b) => b.bucket === "life/admin")!;
    const otherBucket = lifeView.buckets.find((b) => b.bucket === "life/other")!;
    expect(adminBucket.items).toHaveLength(12);
    expect(adminBucket.omittedCount).toBe(298);
    expect(otherBucket.items.map((i) => i.itemId)).toEqual(["email:other-1"]);
  });

  it("keeps dueAt items and non-staff announcements ahead of student chatter in both summary and bounded full modes", async () => {
    const db = await createTestDb();
    const store = new D1ItemStore(db);
    const kernel = new Kernel(store, () => NOW);
    const items: ItemInput[] = [
      {
        id: "course:fit2004",
        source: "campus-moodle",
        kind: "course",
        title: "FIT2004",
        timestamp: "2026-07-20T00:00:00.000Z",
        raw: null,
        facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S2 2026", status: "active" }, capabilities: [] }],
      },
      {
        id: "ann:old",
        source: "campus-moodle",
        kind: "announcement",
        title: "Old non-staff announcement",
        body: "Important schedule update.",
        timestamp: "2026-08-01T00:00:00.000Z",
        raw: null,
        facets: [
          { type: "course-membership", data: { course: "course:fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        ],
      },
      {
        id: "dated:old",
        source: "campus-moodle",
        kind: "thread",
        title: "Old dated workshop signup",
        body: "Sign up by Friday.",
        timestamp: "2026-08-02T00:00:00.000Z",
        raw: null,
        facets: [
          { type: "course-membership", data: { course: "course:fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "deadline", data: { dueAt: "2026-10-01T00:00:00.000Z" }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
        ],
      },
    ];
    for (let i = 1; i <= 20; i += 1) {
      items.push({
        id: `thread:new-${i}`,
        source: "campus-moodle",
        kind: "thread",
        title: `Newer chatter #${i}`,
        body: `Chatter ${i}`,
        timestamp: new Date(NOW.getTime() - i * 60_000).toISOString(),
        raw: null,
        facets: [
          { type: "course-membership", data: { course: "course:fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        ],
      });
    }
    await kernel.ingest(items);
    await labelStructure(db);

    const repo = new D1DoorRepository(db);
    const summary = await repo.course("FIT2004", { detail: "summary", limitPerBucket: 5 });
    const sumItems = summary.buckets.find((b) => b.bucket === "course/FIT2004/general")!.items;
    expect(sumItems.slice(0, 2).map((i) => i.itemId).sort()).toEqual(["ann:old", "dated:old"]);
    expect(sumItems.every((i) => !["ann:old", "dated:old"].includes(i.itemId) || Boolean(i.snippet))).toBe(true);

    const fullBounded = await repo.course("FIT2004", { detail: "full", limitPerBucket: 5 });
    const fullItems = fullBounded.buckets.find((b) => b.bucket === "course/FIT2004/general")!.items;
    expect(fullItems).toHaveLength(5);
    expect(fullItems.slice(0, 2).map((i) => i.itemId).sort()).toEqual(["ann:old", "dated:old"]);
  });

  it("preserves multi-hunk edits, non-{title,body} fallbacks, and UTF-16 surrogate pairs when clipping/diffing", async () => {
    const hasLoneSurrogate = (s: string) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

    const middle = "Lorem ipsum specification detail paragraph. ".repeat(50);
    const beforeSpec = `Intro Weight: 20%. ${middle} Final Room: A101.`;
    const afterSpec = `Intro Weight: 35%. ${middle} Final Room: B205.`;
    const emojiBefore = `${"😀".repeat(145)} old ${"🚀".repeat(145)}`;
    const emojiAfter = `${"😀".repeat(145)} new ${"🚀".repeat(145)}`;

    const events = [
      {
        cursor: "1",
        type: "content.changed",
        at: NOW.toISOString(),
        source: "campus-moodle",
        itemId: "a1",
        kind: "assessment",
        title: "Assignment 1",
        url: null,
        course: "FIT2004",
        bucket: null,
        topic: null,
        field: null,
        before: { title: "Assignment 1", body: beforeSpec },
        after: { title: "Assignment 1", body: afterSpec },
      },
      {
        cursor: "2",
        type: "content.changed",
        at: NOW.toISOString(),
        source: "campus-ed",
        itemId: "t1",
        kind: "thread",
        title: "Legacy string change",
        url: null,
        course: "FIT2004",
        bucket: null,
        topic: null,
        field: null,
        before: "legacy before body",
        after: "legacy after body",
      },
      {
        cursor: "3",
        type: "content.changed",
        at: NOW.toISOString(),
        source: "campus-ed",
        itemId: "t2",
        kind: "thread",
        title: "Object fallback",
        url: null,
        course: "FIT2004",
        bucket: null,
        topic: null,
        field: null,
        before: { url: "https://old.example" },
        after: { url: "https://new.example" },
      },
      {
        cursor: "4",
        type: "content.changed",
        at: NOW.toISOString(),
        source: "campus-ed",
        itemId: "t3",
        kind: "thread",
        title: "Emoji body",
        url: null,
        course: "FIT2004",
        bucket: null,
        topic: null,
        field: null,
        before: { title: "Emoji body", body: emojiBefore },
        after: { title: "Emoji body", body: emojiAfter },
      },
    ];
    const repo = {
      changesSince: vi.fn().mockResolvedValue({ events, nextCursor: "4", hasMore: false, counts: { "content.changed": 4 } }),
    } as unknown as D1DoorRepository;
    const { deps } = await seedRichWorld();
    const res = await callStateless({ ...deps, repo }, "tools/call", {
      name: "changes_since",
      arguments: { cursor: "0" },
    });
    const text = (res.result.content as Array<{ text: string }>)[0]!.text;
    // Both hunks (start AND end) appear!
    expect(text).toContain("Weight: 20%");
    expect(text).toContain("Weight: 35%");
    expect(text).toContain("Room: A101");
    expect(text).toContain("Room: B205");
    // Legacy string and non-{title,body} object fallbacks appear!
    expect(text).toContain("legacy before body");
    expect(text).toContain("legacy after body");
    expect(text).toContain("https://old.example");
    expect(text).toContain("https://new.example");
    // Surrogate-safe slicing produces ZERO lone surrogates!
    expect(hasLoneSurrogate(text)).toBe(false);

    // Surrogate-safe clipping in user-tools renderRows as well (199 + emoji lands right on surrogate half)
    const awkwardEmoji = `x${"😀".repeat(150)}`;
    const rendered = renderRows([{ body: awkwardEmoji }]);
    expect(hasLoneSurrogate(rendered.text)).toBe(false);
    expect(hasLoneSurrogate(rendered.rows[0]!.body as string)).toBe(false);
  });

  it("catch-up scans ascending with accurate hasMore without a cursor and honors explicit older since over newer brief cursor", async () => {
    const db = await createTestDb();
    const briefs = new D1BriefStore(db, () => NOW);
    const memory = new D1MemoryStore(db, () => NOW);
    const repo = new D1DoorRepository(db);
    // Insert 315 change rows over the last 10 days directly so cursor 1..315 exist
    const stmts: D1PreparedStatement[] = [];
    for (let i = 1; i <= 315; i += 1) {
      const at = new Date(NOW.getTime() - (316 - i) * 30 * 60_000).toISOString();
      stmts.push(
        db
          .prepare(
            `INSERT INTO changes (type, source, item_id, kind, title, created_at)
             VALUES ('item.added', 'campus-ed', ?, 'thread', ?, ?)`,
          )
          .bind(`t:${i}`, `Post ${i}`, at),
      );
    }
    await db.batch(stmts);
    const deps: DoorDeps = {
      briefs,
      memory,
      repo,
      settings: new D1SettingsRepository(db),
      schedulerStatus: async () => ({ running: true }),
      now: () => NOW,
      db,
    };

    // 1. No prior catch-up brief: returns oldest events ASC starting at seq 1, bounded within
    //    the payload byte budget with accurate nextCursor and hasMore: true.
    const noCursorRes = await callStateless(deps, "tools/call", { name: "run_playbook", arguments: { name: "catch-up" } });
    const noCursorText = (noCursorRes.result.content as Array<{ text: string }>)[0]!.text;
    const noCursorData = (noCursorRes.result.structuredContent as {
      data: { events: Array<{ cursor: string }>; hasMore: boolean; nextCursor: string };
    }).data;
    expect(noCursorData.events.length).toBeGreaterThan(20);
    expect(noCursorData.events.length).toBeLessThanOrEqual(300);
    expect(noCursorData.events[0]!.cursor).toBe("1");
    expect(noCursorData.events[noCursorData.events.length - 1]!.cursor).toBe(String(noCursorData.events.length));
    expect(noCursorData.hasMore).toBe(true);
    expect(noCursorData.nextCursor).toBe(String(noCursorData.events.length));
    expect(noCursorText.length).toBeLessThan(30_000);

    // 2. Newer catch-up brief exists at cursor 310, but user passes an older explicit `since`:
    await briefs.insert({ id: "routine:catch-up:recent", kind: "catch-up", subject: "recent", title: "Catch up", body: "Done\n\ncursor: 310" });
    const explicitSince = new Date(NOW.getTime() - 10 * 86_400_000).toISOString().slice(0, 10);
    const sinceRes = await callStateless(deps, "tools/call", {
      name: "run_playbook",
      arguments: { name: "catch-up", since: explicitSince },
    });
    const sinceData = (sinceRes.result.structuredContent as { data: { events: Array<{ cursor: string }>; hasMore: boolean } }).data;
    expect(sinceData.events[0]!.cursor).toBe("1");
    expect(sinceData.events.length).toBe(noCursorData.events.length);
    expect(sinceData.hasMore).toBe(true);
  });

  it("scopes forum-brief cursor lookup by subject so single-course runs never pollute all-courses or other units", async () => {
    const db = await createTestDb();
    const briefs = new D1BriefStore(db, () => NOW);
    await briefs.insert({ id: "fb-all", kind: "forum-brief", subject: "all", title: "All", body: "Summary\n\ncursor: 50", createdAt: "2026-09-18T00:00:00.000Z" });
    await briefs.insert({ id: "fb-2004", kind: "forum-brief", subject: "FIT2004", title: "FIT2004", body: "Summary\n\ncursor: 200", createdAt: "2026-09-19T00:00:00.000Z" });
    await briefs.insert({ id: "fb-3175", kind: "forum-brief", subject: "FIT3175", title: "FIT3175", body: "Summary\n\ncursor: 999", createdAt: "2026-09-20T00:00:00.000Z" });

    const changesSince = vi.fn().mockResolvedValue({ events: [], nextCursor: "999", hasMore: false, counts: {} });
    const { deps } = await seedRichWorld();
    const scopedDeps = { ...deps, briefs, repo: { ...deps.repo, changesSince } as unknown as D1DoorRepository };

    await callStateless(scopedDeps, "tools/call", { name: "run_playbook", arguments: { name: "forum-brief" } });
    expect(changesSince).toHaveBeenLastCalledWith({ cursor: "50", limit: 200, types: ["notice.posted", "content.changed"] });

    await callStateless(scopedDeps, "tools/call", { name: "run_playbook", arguments: { name: "forum-brief", course: "fit2004" } });
    expect(changesSince).toHaveBeenLastCalledWith({ cursor: "200", limit: 200, types: ["notice.posted", "content.changed"], course: "FIT2004" });

    await callStateless(scopedDeps, "tools/call", { name: "run_playbook", arguments: { name: "forum-brief", course: "COMP1511" } });
    expect(changesSince).toHaveBeenLastCalledWith({ cursor: "0", limit: 200, types: ["notice.posted", "content.changed"], course: "COMP1511" });
  });

  it("preserves exam-prep snippets when course() summary mode stripped a student thread's snippet", async () => {
    const { deps } = await seedRichWorld();
    // In seedRichWorld, thread:student-5 ("Exam practice test question #5") is
    // kept in course/FIT2004/general (index >= 3) with snippet: null in summary mode.
    const courseRes = await callStateless(deps, "tools/call", { name: "course", arguments: { code: "FIT2004" } });
    const courseView = courseRes.result.structuredContent as CourseView;
    const generalItems = courseView.buckets.find((b) => b.bucket === "course/FIT2004/general")!.items;
    const stripped = generalItems.find((i) => i.itemId === "thread:student-5");
    expect(stripped).toBeDefined();
    expect(stripped!.snippet).toBeNull();

    const examRes = await callStateless(deps, "tools/call", { name: "run_playbook", arguments: { name: "exam-prep", course: "FIT2004" } });
    const examData = (examRes.result.structuredContent as {
      data: { examItems: Array<{ ref?: string; snippet?: string | null }> };
    }).data;
    const pointer = examData.examItems.find((entry) => entry.ref === "campus-ed:thread:student-5");
    expect(pointer).toBeDefined();
    expect(pointer!.snippet).toContain("Question 3");
  });

  it("hardens RSS htmlToText against out-of-range numeric entities, code inequalities, and double-unescaping", async () => {
    const manifest = parsePluginManifest({
      version: 1,
      id: "math-feed",
      name: "Math Feed",
      format: "rss",
      url: "https://example.edu/math.xml",
      mapping: {
        id: { path: "guid" },
        kind: { value: "announcement" },
        title: { path: "title" },
        body: { path: "description" },
        timestamp: { path: "publishedAt" },
      },
    });
    const rssXml = `<?xml version="1.0"?><rss version="2.0"><channel><item>
      <guid>m1</guid>
      <title>Complexity: O(n) &lt; O(n^2)</title>
      <pubDate>Sun, 20 Sep 2026 08:00:00 GMT</pubDate>
      <description><![CDATA[<p>Check x < y && y > z, literal &amp;lt;script&amp;gt;, and bad entities &#99999999; &#xD800;.</p>]]></description>
    </item></channel></rss>`;
    const pulled = await new DeclarativePlugin(manifest, {}, vi.fn<typeof fetch>().mockResolvedValue(new Response(rssXml))).pull();
    expect(pulled[0]!.title).toBe("Complexity: O(n) < O(n^2)");
    expect(pulled[0]!.body).toContain("x < y && y > z");
    expect(pulled[0]!.body).toContain("&lt;script&gt;");
    expect(pulled[0]!.body).not.toContain("<script>");
    expect(pulled[0]!.body).toContain("&#99999999;");
    expect(pulled[0]!.body).toContain("&#xD800;");
  });

  it("advances buildInstructions updated timestamp to at least lastPanelEditAt", async () => {
    const { deps, memory } = await seedRichWorld();
    const views = await readAllMemory(memory);
    const panelEditAt = "2026-09-20T09:15:00.000Z";
    const instructions = buildInstructions(views, NOW, [], { unreadBriefs: 0, lastPanelEditAt: panelEditAt });
    expect(instructions).toContain(`updated ${panelEditAt}`);

    // Also verified through initialize with a logged panel memory edit
    await deps.activity!.record({
      kind: "memory",
      name: "notes",
      status: "ok",
      via: "panel",
      detail: { added: [], removed: ["2026-09-16: study group Tuesdays 14:00."] },
    });
    const laterNow = new Date("2026-09-20T09:30:00.000Z");
    const laterActivity = new D1ActivityLog(deps.db!, () => laterNow);
    await laterActivity.record({
      kind: "memory",
      name: "notes",
      status: "ok",
      via: "panel",
      detail: { added: ["panel edit"], removed: [] },
    });
    const initRes = await callStateless({ ...deps, activity: laterActivity, now: () => laterNow }, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(initRes.result.instructions as string).toContain(`updated ${laterNow.toISOString()}`);
  });

  // --- Pre-merge review regression tests (PR #13 findings #12-#15) ---

  it("exposes validated since on changes_since and preserves it across pages and catch-up continuation", async () => {
    const db = await createTestDb();
    const briefs = new D1BriefStore(db, () => NOW);
    const memory = new D1MemoryStore(db, () => NOW);
    const repo = new D1DoorRepository(db);
    // Insert 4 rows: 2 before since cutoff (2026-09-10) and 2 after, interleaving seq order
    // so seq 1 & 3 are old (before 2026-09-10) while seq 2 & 4 are new (on/after 2026-09-10).
    await db.batch([
      db
        .prepare("INSERT INTO changes (type, source, item_id, kind, title, created_at) VALUES ('item.added', 'campus-ed', 'old-1', 'thread', 'Old 1', ?)")
        .bind("2026-09-01T00:00:00.000Z"),
      db
        .prepare("INSERT INTO changes (type, source, item_id, kind, title, created_at) VALUES ('item.added', 'campus-ed', 'new-1', 'thread', 'New 1', ?)")
        .bind("2026-09-12T00:00:00.000Z"),
      db
        .prepare("INSERT INTO changes (type, source, item_id, kind, title, created_at) VALUES ('item.added', 'campus-ed', 'old-2', 'thread', 'Old 2', ?)")
        .bind("2026-09-05T00:00:00.000Z"),
      db
        .prepare("INSERT INTO changes (type, source, item_id, kind, title, created_at) VALUES ('item.added', 'campus-ed', 'new-2', 'thread', 'New 2', ?)")
        .bind("2026-09-15T00:00:00.000Z"),
    ]);
    const deps: DoorDeps = {
      briefs,
      memory,
      repo,
      settings: new D1SettingsRepository(db),
      schedulerStatus: async () => ({ running: true }),
      now: () => NOW,
      db,
    };

    // Page 1 with since="2026-09-10" and limit=1 returns only new-1 and carries normalized since in Next: hint
    const page1 = await callStateless(deps, "tools/call", {
      name: "changes_since",
      arguments: { cursor: "0", limit: 1, since: "2026-09-10" },
    });
    const page1Data = page1.result.structuredContent as { events: Array<{ itemId: string }>; nextCursor: string; hasMore: boolean };
    const page1Text = (page1.result.content as Array<{ text: string }>)[0]!.text;
    expect(page1Data.events.map((e) => e.itemId)).toEqual(["new-1"]);
    expect(page1Data.hasMore).toBe(true);
    expect(page1Text).toContain(`changes_since({cursor:"${page1Data.nextCursor}", since:"2026-09-10T00:00:00.000Z"})`);

    // Page 2 passing cursor + since skips old-2 (seq 3) and returns only new-2 (seq 4)
    const page2 = await callStateless(deps, "tools/call", {
      name: "changes_since",
      arguments: { cursor: page1Data.nextCursor, limit: 5, since: "2026-09-10T00:00:00.000Z" },
    });
    const page2Data = page2.result.structuredContent as { events: Array<{ itemId: string }>; hasMore: boolean };
    expect(page2Data.events.map((e) => e.itemId)).toEqual(["new-2"]);
    expect(page2Data.hasMore).toBe(false);

    // since alone (no cursor) returns the newest in the window and counts the older ones it left out,
    // so one call answers "what's new" without paging from the start of the window.
    const sinceOnly = await callStateless(deps, "tools/call", {
      name: "changes_since",
      arguments: { since: "2026-09-10", limit: 1 },
    });
    const sinceOnlyData = sinceOnly.result.structuredContent as { events: Array<{ itemId: string }>; hasMore: boolean; older?: number };
    const sinceOnlyText = (sinceOnly.result.content as Array<{ text: string }>)[0]!.text;
    expect(sinceOnlyData.events.map((e) => e.itemId)).toEqual(["new-2"]);
    expect(sinceOnlyData.hasMore).toBe(false);
    expect(sinceOnlyData.older).toBe(1);
    expect(sinceOnlyText).toContain("1 older change since 2026-09-10T00:00:00.000Z left out");
    expect(sinceOnlyText).not.toContain("changes_since({cursor");

    // Invalid calendar date / garbage since is rejected on both changes_since and run_playbook(catch-up)
    const badSince = await callStateless(deps, "tools/call", {
      name: "changes_since",
      arguments: { cursor: "0", since: "2026-02-30" },
    });
    expect(badSince.result.isError).toBe(true);
    const badPlaybookSince = await callStateless(deps, "tools/call", {
      name: "run_playbook",
      arguments: { name: "catch-up", since: "2026-02-30" },
    });
    expect(badPlaybookSince.result.isError).toBe(true);

    // catch-up playbook documents passing since across pages
    const catchUp = PLAYBOOKS.find((p) => p.id === "catch-up")!;
    expect(catchUp.procedure).toContain("changes_since({ cursor: nextCursor, limit: 300, since })");
  });

  it("forum-brief matches spaced course briefs and returns canonical scope", async () => {
    const db = await createTestDb();
    const briefs = new D1BriefStore(db, () => NOW);
    // Legacy brief filed with spaced spelling "FIT 2004"
    await briefs.insert({
      id: "fb-spaced",
      kind: "forum-brief",
      subject: "FIT 2004",
      title: "Forum brief — FIT 2004",
      body: "Nothing new.\n\ncursor: 412",
      createdAt: "2026-09-19T00:00:00.000Z",
    });

    const changesSince = vi.fn().mockResolvedValue({ events: [], nextCursor: "412", hasMore: false, counts: {} });
    const { deps } = await seedRichWorld();
    const scopedDeps = { ...deps, briefs, repo: { ...deps.repo, changesSince } as unknown as D1DoorRepository };

    const res = await callStateless(scopedDeps, "tools/call", {
      name: "run_playbook",
      arguments: { name: "forum-brief", course: "FIT 2004" },
    });
    const data = (res.result.structuredContent as { data: { scope: string; cursor: string } }).data;
    expect(data.scope).toBe("FIT2004");
    expect(data.cursor).toBe("412");
    expect(changesSince).toHaveBeenLastCalledWith({
      cursor: "412",
      limit: 200,
      types: ["notice.posted", "content.changed"],
      course: "FIT2004",
    });

    // Also verifies latestByKind normalizes hyphen/space/case directly
    const matched = await briefs.latestByKind("forum-brief", "fit-2004");
    expect(matched?.id).toBe("fb-spaced");

    const forumPlaybook = PLAYBOOKS.find((p) => p.id === "forum-brief")!;
    expect(forumPlaybook.procedure).toContain("subject: scope");
  });

  it("surfaces middle edits in 3-hunk content.changed diffs, flags omitted hunks, and supports fullDiff:true", async () => {
    const filler = Array.from({ length: 18 }, (_, i) => `Unchanged section paragraph line ${i + 1} with detailed policy notes.`).join("\n");
    const before3 = `Line 1 Weight: 20%.\n${filler}\nMiddle Deadline: Oct 10.\n${filler}\nFinal Room: A101.`;
    const after3 = `Line 1 Weight: 35%.\n${filler}\nMiddle Deadline: Oct 14.\n${filler}\nFinal Room: B205.`;

    // 8 distinct changed lines so the compact hunk budget is intentionally exhausted
    const before8Lines: string[] = [];
    const after8Lines: string[] = [];
    for (let i = 1; i <= 8; i += 1) {
      before8Lines.push(`Milestone ${i}: original rubric requirement alpha-${i} covering chapter ${i} deliverables.`);
      after8Lines.push(`Milestone ${i}: revised rubric requirement omega-${i} covering chapter ${i} deliverables and demo.`);
      before8Lines.push(`Shared boilerplate paragraph ${i} that stays identical between versions.`);
      after8Lines.push(`Shared boilerplate paragraph ${i} that stays identical between versions.`);
    }

    const events = [
      {
        cursor: "1",
        type: "content.changed",
        at: NOW.toISOString(),
        source: "campus-moodle",
        itemId: "spec-3hunk",
        kind: "assessment",
        title: "3-Hunk Spec",
        url: null,
        course: "FIT2004",
        bucket: null,
        topic: null,
        field: null,
        before: { title: "3-Hunk Spec", body: before3 },
        after: { title: "3-Hunk Spec", body: after3 },
      },
      {
        cursor: "2",
        type: "content.changed",
        at: NOW.toISOString(),
        source: "campus-moodle",
        itemId: "spec-8hunk",
        kind: "assessment",
        title: "8-Hunk Spec",
        url: null,
        course: "FIT2004",
        bucket: null,
        topic: null,
        field: null,
        before: { title: "8-Hunk Spec", body: before8Lines.join("\n") },
        after: { title: "8-Hunk Spec", body: after8Lines.join("\n") },
      },
    ];
    const repo = {
      changesSince: vi.fn().mockResolvedValue({ events, nextCursor: "2", hasMore: false, counts: { "content.changed": 2 } }),
    } as unknown as D1DoorRepository;
    const { deps } = await seedRichWorld();

    // Compact default: ALL 3 hunks (including the middle edit!) appear for spec-3hunk;
    // spec-8hunk emits initial hunks + explicit omitted-hunk notice.
    const compact = await callStateless({ ...deps, repo }, "tools/call", {
      name: "changes_since",
      arguments: { cursor: "0" },
    });
    const compactText = (compact.result.content as Array<{ text: string }>)[0]!.text;
    expect(compactText).toContain("Weight: 20%");
    expect(compactText).toContain("Weight: 35%");
    expect(compactText).toContain("Middle Deadline: Oct 10.");
    expect(compactText).toContain("Middle Deadline: Oct 14.");
    expect(compactText).toContain("Final Room: A101.");
    expect(compactText).toContain("Final Room: B205.");
    expect(compactText).toMatch(/\(\+\d+ more edit hunks? omitted; pass fullDiff:true to inspect\)/);

    // fullDiff:true surfaces every single edit including Milestone 8 without clipping!
    const full = await callStateless({ ...deps, repo }, "tools/call", {
      name: "changes_since",
      arguments: { cursor: "0", fullDiff: true },
    });
    const fullText = (full.result.content as Array<{ text: string }>)[0]!.text;
    expect(fullText).toContain("alpha-8");
    expect(fullText).toContain("omega-8");
    expect(fullText).not.toContain("more edit hunk");
  });

  it("user SQL tools keep URLs/IDs lossless in structuredContent.rows and explicitly flag clipped giant cells", async () => {
    const hasLoneSurrogate = (s: string) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
    const { db, deps } = await seedRichWorld();
    const longUrl = `https://learning.example.edu/pluginfile.php/99999/mod_assign/introattachment/0/spec.pdf?token=${"z".repeat(320)}`;
    const giantBody = `Start ${"😀".repeat(1200)} end`;
    await db
      .prepare("UPDATE items SET url = ?, body = ? WHERE source = 'campus-moodle' AND item_id = 'assessment:2'")
      .bind(longUrl, giantBody)
      .run();

    const store = new D1UserToolStore(db, () => NOW);
    await store.define({
      name: "url_lookup",
      description: "Fetch exact URL",
      inputSchema: {},
      sql: "SELECT item_id, url FROM v_items WHERE item_id = 'assessment:2'",
    });
    await store.define({
      name: "body_dump",
      description: "Fetch giant body",
      inputSchema: {},
      sql: "SELECT item_id, body FROM v_items WHERE item_id = 'assessment:2'",
    });

    // 400-char URL stays 100% lossless in structuredContent.rows with truncated: false
    const urlRes = await callStateless(deps, "tools/call", { name: "url_lookup", arguments: {} });
    const urlStructured = urlRes.result.structuredContent as {
      rows: Array<{ item_id: string; url: string }>;
      truncated: boolean;
      clippedColumns?: string[];
    };
    expect(urlStructured.rows[0]!.url).toBe(longUrl);
    expect(urlStructured.truncated).toBe(false);
    expect(urlStructured.clippedColumns).toBeUndefined();

    // Giant >2048-char body sets truncated: true + clippedColumns: ["body"] + zero lone surrogates
    const bodyRes = await callStateless(deps, "tools/call", { name: "body_dump", arguments: {} });
    const bodyStructured = bodyRes.result.structuredContent as {
      rows: Array<{ item_id: string; body: string }>;
      truncated: boolean;
      clippedColumns?: string[];
    };
    expect(bodyStructured.truncated).toBe(true);
    expect(bodyStructured.clippedColumns).toEqual(["body"]);
    expect(bodyStructured.rows[0]!.body.length).toBeLessThanOrEqual(2048);
    expect(hasLoneSurrogate(bodyStructured.rows[0]!.body)).toBe(false);
    expect(hasLoneSurrogate((bodyRes.result.content as Array<{ text: string }>)[0]!.text)).toBe(false);
  });

  // --- Round-2 pre-merge review regression tests (PR #13 findings #13-#15) ---

  it("forum-brief keeps offering-scoped cursors strictly distinct (FIT2004_S1_2026 vs FIT2004_S2_2026 vs FIT2004)", async () => {
    const db = await createTestDb();
    const briefs = new D1BriefStore(db, () => NOW);
    await briefs.insert({
      id: "fb-s2",
      kind: "forum-brief",
      subject: "FIT2004_S2_2026",
      title: "Forum brief — FIT2004_S2_2026",
      body: "Updates.\n\ncursor: 42",
      createdAt: "2026-09-18T00:00:00.000Z",
    });
    // Newer brief for a DIFFERENT offering S1 AND a newer base FIT2004 brief must NOT hijack S2!
    await briefs.insert({
      id: "fb-s1",
      kind: "forum-brief",
      subject: "FIT2004_S1_2026",
      title: "Forum brief — FIT2004_S1_2026",
      body: "Old term.\n\ncursor: 999",
      createdAt: "2026-09-19T00:00:00.000Z",
    });
    await briefs.insert({
      id: "fb-base",
      kind: "forum-brief",
      subject: "FIT2004",
      title: "Forum brief — FIT2004",
      body: "Base course.\n\ncursor: 90",
      createdAt: "2026-09-20T00:00:00.000Z",
    });

    const changesSince = vi.fn().mockResolvedValue({ events: [], nextCursor: "42", hasMore: false, counts: {} });
    const { deps } = await seedRichWorld();
    const scopedDeps = { ...deps, briefs, repo: { ...deps.repo, changesSince } as unknown as D1DoorRepository };

    // Running forum-brief for FIT2004_S2_2026 (or spaced "FIT2004 S2 2026") preserves distinct offering scope & cursor 42!
    const resS2 = await callStateless(scopedDeps, "tools/call", {
      name: "run_playbook",
      arguments: { name: "forum-brief", course: "FIT2004 S2 2026" },
    });
    const dataS2 = (resS2.result.structuredContent as { data: { scope: string; cursor: string } }).data;
    expect(dataS2.scope).toBe("FIT2004_S2_2026");
    expect(dataS2.cursor).toBe("42");
    expect(changesSince).toHaveBeenLastCalledWith({
      cursor: "42",
      limit: 200,
      types: ["notice.posted", "content.changed"],
      course: "FIT2004_S2_2026",
    });

    // S1 keeps its own distinct scope & cursor 999
    const resS1 = await callStateless(scopedDeps, "tools/call", {
      name: "run_playbook",
      arguments: { name: "forum-brief", course: "FIT2004_S1_2026" },
    });
    const dataS1 = (resS1.result.structuredContent as { data: { scope: string; cursor: string } }).data;
    expect(dataS1.scope).toBe("FIT2004_S1_2026");
    expect(dataS1.cursor).toBe("999");
    expect(changesSince).toHaveBeenLastCalledWith({
      cursor: "999",
      limit: 200,
      types: ["notice.posted", "content.changed"],
      course: "FIT2004_S1_2026",
    });

    // Base FIT 2004 keeps its own distinct scope & cursor 90
    const resBase = await callStateless(scopedDeps, "tools/call", {
      name: "run_playbook",
      arguments: { name: "forum-brief", course: "FIT 2004" },
    });
    const dataBase = (resBase.result.structuredContent as { data: { scope: string; cursor: string } }).data;
    expect(dataBase.scope).toBe("FIT2004");
    expect(dataBase.cursor).toBe("90");
    expect(changesSince).toHaveBeenLastCalledWith({
      cursor: "90",
      limit: 200,
      types: ["notice.posted", "content.changed"],
      course: "FIT2004",
    });
  });

  it("get_briefs filters by subject so standalone forum-brief never misses an older scope past 5 briefs", async () => {
    const db = await createTestDb();
    const briefs = new D1BriefStore(db, () => NOW);
    // Older "all" brief buried beneath 7 newer per-course briefs
    await briefs.insert({
      id: "fb-all-old",
      kind: "forum-brief",
      subject: "all",
      title: "All courses",
      body: "Summary\n\ncursor: 77",
      createdAt: "2026-09-10T00:00:00.000Z",
    });
    await briefs.insert({
      id: "fb-2004",
      kind: "forum-brief",
      subject: "FIT2004",
      title: "FIT2004",
      body: "Summary\n\ncursor: 88",
      createdAt: "2026-09-11T00:00:00.000Z",
    });
    for (let i = 1; i <= 7; i += 1) {
      await briefs.insert({
        id: `fb-other-${i}`,
        kind: "forum-brief",
        subject: i <= 2 ? "FIT2004A" : `FIT300${i}`,
        title: `Other ${i}`,
        body: `Summary\n\ncursor: ${100 + i}`,
        createdAt: `2026-09-${String(12 + i).padStart(2, "0")}T00:00:00.000Z`,
      });
    }

    const { deps } = await seedRichWorld();
    const scopedDeps = { ...deps, briefs };

    // Subject filter finds "all" at position #9 in a single result
    const allRes = await callStateless(scopedDeps, "tools/call", {
      name: "get_briefs",
      arguments: { unreadOnly: false, kind: "forum-brief", subject: "all", limit: 1 },
    });
    const allBriefs = (allRes.result.structuredContent as { briefs: Array<{ id: string; body: string }> }).briefs;
    expect(allBriefs.map((b) => b.id)).toEqual(["fb-all-old"]);
    expect(allBriefs[0]!.body).toContain("cursor: 77");

    // Subject filter for "FIT2004" skips newer "FIT2004A" rows and returns "fb-2004"
    const fitRes = await callStateless(scopedDeps, "tools/call", {
      name: "get_briefs",
      arguments: { unreadOnly: false, kind: "forum-brief", subject: "FIT2004", limit: 1 },
    });
    const fitBriefs = (fitRes.result.structuredContent as { briefs: Array<{ id: string }> }).briefs;
    expect(fitBriefs.map((b) => b.id)).toEqual(["fb-2004"]);

    const forumPlaybook = PLAYBOOKS.find((p) => p.id === "forum-brief")!;
    expect(forumPlaybook.procedure).toContain('briefs({ unreadOnly: false, kind: "forum-brief", subject: scope, limit: 1 })');
    expect(forumPlaybook.procedure).toContain("do not re-filter or\n   drop returned events by comparing `event.course`");
    expect(forumPlaybook.procedure).not.toContain("(and matching `course` case-insensitively when");
  });

  it("changes_since with fullDiff:true surfaces whitespace/indentation-only edits instead of collapsing them", async () => {
    const events = [
      {
        cursor: "1",
        type: "content.changed",
        at: NOW.toISOString(),
        source: "campus-ed",
        itemId: "code-indent",
        kind: "thread",
        title: "Python indentation fix",
        url: null,
        course: "FIT2004",
        bucket: null,
        topic: null,
        field: null,
        before: { title: "Python indentation fix", body: "def f():\n    return 1" },
        after: { title: "Python indentation fix", body: "def f():\n  return 1" },
      },
    ];
    const repo = {
      changesSince: vi.fn().mockResolvedValue({ events, nextCursor: "1", hasMore: false, counts: { "content.changed": 1 } }),
    } as unknown as D1DoorRepository;
    const { deps } = await seedRichWorld();

    // Compact default reports formatting/whitespace only
    const compact = await callStateless({ ...deps, repo }, "tools/call", {
      name: "changes_since",
      arguments: { cursor: "0" },
    });
    const compactText = (compact.result.content as Array<{ text: string }>)[0]!.text;
    expect(compactText).toContain("body: formatting/whitespace only");

    // fullDiff:true shows exact unnormalized indentation change!
    const full = await callStateless({ ...deps, repo }, "tools/call", {
      name: "changes_since",
      arguments: { cursor: "0", fullDiff: true },
    });
    const fullText = (full.result.content as Array<{ text: string }>)[0]!.text;
    expect(fullText).toContain('"def f():\\n    return 1" → "def f():\\n  return 1"');
    expect(fullText).toContain("(-2 chars)");
    expect(fullText).not.toContain("formatting/whitespace only");
  });

  // --- Round-3 pre-merge review regression test (PR #13 item #7) ---

  it("feed ingestion preserves decoded generics like List<T> in plain RSS titles while stripping HTML only on HTML-typed titles and bodies", async () => {
    const manifest = parsePluginManifest({
      version: 1,
      id: "cs-feed",
      name: "CS Feed",
      format: "rss",
      url: "https://example.edu/cs.xml",
      mapping: {
        id: { path: "guid" },
        kind: { value: "announcement" },
        title: { path: "title" },
        body: { path: "description" },
        timestamp: { path: "publishedAt" },
      },
    });
    const rssXml = `<?xml version="1.0"?><rss version="2.0"><channel><item>
      <guid>g-generics</guid>
      <title>Understanding List&lt;T&gt; &amp; Map&lt;K, V&gt;</title>
      <pubDate>Sun, 20 Sep 2026 08:00:00 GMT</pubDate>
      <description><![CDATA[<p>Generic types tutorial.</p>]]></description>
    </item></channel></rss>`;
    const rssPulled = await new DeclarativePlugin(manifest, {}, vi.fn<typeof fetch>().mockResolvedValue(new Response(rssXml))).pull();
    expect(rssPulled[0]!.title).toBe("Understanding List<T> & Map<K, V>");
    expect(rssPulled[0]!.body).toBe("Generic types tutorial.");

    const atomXml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <id>a-html</id>
        <title type="html">&lt;b&gt;Week 8&lt;/b&gt; &amp;amp; Lab Updates</title>
        <updated>2026-09-20T08:00:00Z</updated>
        <summary type="text">Use List&lt;T&gt; cleanly.</summary>
      </entry>
      <entry>
        <id>a-plain</id>
        <title type="text">Intro to Option&lt;T&gt;</title>
        <updated>2026-09-20T08:00:00Z</updated>
        <summary type="html">&lt;p&gt;Read &lt;em&gt;chapter 4&lt;/em&gt;.&lt;/p&gt;</summary>
      </entry>
    </feed>`;
    const atomPulled = await new DeclarativePlugin(manifest, {}, vi.fn<typeof fetch>().mockResolvedValue(new Response(atomXml))).pull();
    expect(atomPulled[0]!.title).toBe("Week 8 & Lab Updates");
    expect(atomPulled[0]!.body).toBe("Use List<T> cleanly.");
    expect(atomPulled[1]!.title).toBe("Intro to Option<T>");
    expect(atomPulled[1]!.body).toBe("Read chapter 4.");
  });

  // --- Round-4 pre-merge review regression tests (PR #13 items #4 and #5) ---

  it("offering-specific forum-brief and changes_since filter strictly to the requested offering without cross-contaminating other offerings", async () => {
    const db = await createTestDb();
    const kernel = new Kernel(new D1ItemStore(db), () => NOW);
    await kernel.ingest([
      {
        source: "campus-ed",
        id: "course:s1",
        kind: "course",
        title: "FIT2004 Algorithms S1 2026",
        timestamp: "2026-03-01T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT2004 S1 2026", term: "S1 2026", status: "closed" }, capabilities: [] }],
      },
      {
        source: "campus-ed",
        id: "course:s2-clayton",
        kind: "course",
        title: "FIT2004 S2 2026 Clayton and Malaysia",
        timestamp: "2026-08-01T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT2004_S2_2026_CLAYTON", term: "S2 2026", status: "active" }, capabilities: [] }],
      },
      {
        source: "campus-ed",
        id: "course:s2-malaysia",
        kind: "course",
        title: "FIT2004 S2 2026 Clayton and Malaysia",
        timestamp: "2026-08-01T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT2004_S2_2026_MALAYSIA", term: "S2 2026", status: "active" }, capabilities: [] }],
      },
      {
        source: "campus-ed",
        id: "thread:s1-notice",
        kind: "thread",
        title: "S1 Exam Venue Notice",
        body: "Old semester 1 notice.",
        timestamp: "2026-06-01T00:00:00.000Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:s1" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "author", data: { actor: "ed:staff", authorRole: "staff" }, capabilities: [] },
        ],
      },
      {
        source: "campus-ed",
        id: "thread:s2-clayton-notice",
        kind: "thread",
        title: "S2 Clayton Lab Notice",
        body: "Semester 2 Clayton staff notice.",
        timestamp: "2026-09-18T00:00:00.000Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:s2-clayton" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "author", data: { actor: "ed:staff", authorRole: "staff" }, capabilities: [] },
        ],
      },
      {
        source: "campus-ed",
        id: "thread:s2-malaysia-notice",
        kind: "thread",
        title: "S2 Malaysia Lab Notice",
        body: "Semester 2 Malaysia staff notice.",
        timestamp: "2026-09-19T00:00:00.000Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:s2-malaysia" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "author", data: { actor: "ed:staff", authorRole: "staff" }, capabilities: [] },
        ],
      },
    ]);
    await labelStructure(db);

    const deps: DoorDeps = {
      db,
      repo: new D1DoorRepository(db),
      memory: new D1MemoryStore(db),
      activity: new D1ActivityLog(db),
      briefs: new D1BriefStore(db, () => NOW),
      settings: new D1SettingsRepository(db),
      schedulerStatus: async () => ({ running: true }),
      now: () => NOW,
    };

    // FIT2004_S2_2026 returns ONLY S2 notices (ZERO S1 notices!)
    const s2Brief = await callStateless(deps, "tools/call", {
      name: "run_playbook",
      arguments: { name: "forum-brief", course: "FIT2004_S2_2026" },
    });
    const s2Events = (s2Brief.result.structuredContent as { data: { events: Array<{ itemId: string }> } }).data.events;
    expect(s2Events.map((e) => e.itemId)).toEqual(["thread:s2-clayton-notice", "thread:s2-malaysia-notice"]);

    // FIT2004 S1 2026 returns ONLY S1 notice (ZERO S2 notices!)
    const s1Brief = await callStateless(deps, "tools/call", {
      name: "run_playbook",
      arguments: { name: "forum-brief", course: "FIT2004 S1 2026" },
    });
    const s1Events = (s1Brief.result.structuredContent as { data: { events: Array<{ itemId: string }> } }).data.events;
    expect(s1Events.map((e) => e.itemId)).toEqual(["thread:s1-notice"]);

    // Extra qualifier (FIT2004_S2_2026_CLAYTON) isolates Clayton from Malaysia even when BOTH offerings share
    // the identical title "FIT2004 S2 2026 Clayton and Malaysia"!
    const claytonBrief = await callStateless(deps, "tools/call", {
      name: "run_playbook",
      arguments: { name: "forum-brief", course: "FIT2004_S2_2026_CLAYTON" },
    });
    const claytonEvents = (claytonBrief.result.structuredContent as { data: { events: Array<{ itemId: string }> } }).data.events;
    expect(claytonEvents.map((e) => e.itemId)).toEqual(["thread:s2-clayton-notice"]);

    const claytonDirect = await deps.repo.changesSince({ cursor: "0", limit: 200, course: "FIT2004_S2_2026_CLAYTON", types: ["notice.posted"] });
    expect(claytonDirect.events.map((e) => e.itemId)).toEqual(["thread:s2-clayton-notice"]);

    // Direct changes_since paging with course: "FIT2004_S2_2026" matches the exact same offering isolation
    const pagedS2 = await callStateless(deps, "tools/call", {
      name: "changes_since",
      arguments: { cursor: "0", course: "FIT2004_S2_2026", types: ["notice.posted"] },
    });
    const pagedEvents = (pagedS2.result.structuredContent as { events: Array<{ itemId: string }> }).events;
    expect(pagedEvents.map((e) => e.itemId)).toEqual(["thread:s2-clayton-notice", "thread:s2-malaysia-notice"]);

    // Bare FIT2004 still returns all offerings together
    const allFit = await callStateless(deps, "tools/call", {
      name: "run_playbook",
      arguments: { name: "forum-brief", course: "FIT2004" },
    });
    const allFitEvents = (allFit.result.structuredContent as { data: { events: Array<{ itemId: string }> } }).data.events;
    expect(allFitEvents.map((e) => e.itemId)).toEqual(["thread:s1-notice", "thread:s2-clayton-notice", "thread:s2-malaysia-notice"]);

    // Round-6 item #2: Punctuation in term (e.g. "Semester 2, 2026") must not count as a structured
    // qualifier token or suppress fallback to row.title ("FIT2004 S2 2026 Malaysia").
    const dbPunct = await createTestDb();
    const kernelPunct = new Kernel(new D1ItemStore(dbPunct), () => NOW);
    await kernelPunct.ingest([
      {
        source: "campus-canvas",
        id: "course:my-punct",
        kind: "course",
        title: "FIT2004 S2 2026 Malaysia",
        timestamp: "2026-08-01T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT2004", term: "Semester 2, 2026", status: "active" }, capabilities: [] }],
      },
      {
        source: "campus-canvas",
        id: "thread:my-punct-notice",
        kind: "thread",
        title: "Malaysia Punctuated Term Notice",
        body: "Notice for Malaysia cohort.",
        timestamp: "2026-09-19T00:00:00.000Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:my-punct" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "author", data: { actor: "canvas:staff", authorRole: "teacher" }, capabilities: [] },
        ],
      },
    ]);
    await labelStructure(dbPunct);
    const punctPage = await new D1DoorRepository(dbPunct).changesSince({
      cursor: "0",
      limit: 200,
      course: "FIT2004_S2_2026_MALAYSIA",
      types: ["notice.posted"],
    });
    expect(punctPage.events.map((e) => e.itemId)).toEqual(["thread:my-punct-notice"]);
  });

  it("Atom feed ingestion falls back to populated <content> when <summary/> is empty or whitespace-only", async () => {
    const manifest = parsePluginManifest({
      version: 1,
      id: "atom-fallback-feed",
      name: "Atom Feed",
      format: "rss",
      url: "https://example.edu/atom.xml",
      mapping: {
        id: { path: "guid" },
        kind: { value: "announcement" },
        title: { path: "title" },
        body: { path: "description" },
        timestamp: { path: "publishedAt" },
      },
    });
    const atomXml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <id>a-empty-summary</id>
        <title>Self-closing summary</title>
        <updated>2026-09-20T08:00:00Z</updated>
        <summary/>
        <content type="html">&lt;p&gt;Full &lt;strong&gt;HTML&lt;/strong&gt; body preserved.&lt;/p&gt;</content>
      </entry>
      <entry>
        <id>a-ws-summary</id>
        <title>Whitespace summary</title>
        <updated>2026-09-20T09:00:00Z</updated>
        <summary type="text">   </summary>
        <content type="text">Plain List&lt;T&gt; body preserved.</content>
      </entry>
      <entry>
        <id>a-populated-summary</id>
        <title>Populated summary</title>
        <updated>2026-09-20T10:00:00Z</updated>
        <summary>Short summary wins</summary>
        <content>Longer content</content>
      </entry>
      <entry>
        <id>a-atom-default-text</id>
        <title>Generics</title>
        <updated>2026-09-20T11:00:00Z</updated>
        <summary/>
        <content>Use List&lt;T&gt;.</content>
      </entry>
      <entry>
        <id>a-atom-xhtml</id>
        <title type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">Week <b>8</b> &amp; Lab</div></title>
        <updated>2026-09-20T11:30:00Z</updated>
        <summary/>
        <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Read <b>notes</b>.</p></div></content>
      </entry>
      <entry>
        <id>a-atom-comment</id>
        <title>Comment Strip</title>
        <updated>2026-09-20T11:35:00Z</updated>
        <summary/>
        <content>Read<!-- source-only note --> notes.</content>
      </entry>
      <entry>
        <id>a-atom-cdata-comment</id>
        <title>CDATA Comment Literal</title>
        <updated>2026-09-20T11:40:00Z</updated>
        <summary/>
        <content><![CDATA[Keep <!-- literal --> comment.]]></content>
      </entry>
      <entry>
        <id>a-atom-xhtml-gt-attr</id>
        <title>Quoted GT Attr</title>
        <updated>2026-09-20T11:45:00Z</updated>
        <summary/>
        <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Read <a title="1 > 0">notes</a>.</p></div></content>
      </entry>
      <entry>
        <id>a-atom-comment-wrapping-cdata</id>
        <title>Comment Wrapping CDATA</title>
        <updated>2026-09-20T11:50:00Z</updated>
        <summary/>
        <content>Read<!-- <![CDATA[hidden]]> --> notes.</content>
      </entry>
      <entry>
        <id>a-atom-comment-unclosed-cdata</id>
        <title>Comment With Unclosed CDATA Marker</title>
        <updated>2026-09-20T11:52:00Z</updated>
        <summary/>
        <content>Read<!-- example <![CDATA[ --> notes.</content>
      </entry>
      <entry>
        <id>a-atom-xhtml-comment-wrapping-cdata</id>
        <title>XHTML Comment Wrapping CDATA</title>
        <updated>2026-09-20T11:55:00Z</updated>
        <summary/>
        <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Read <!-- <![CDATA[hidden]]> --><a title="1 > 0">notes</a>.</p></div></content>
      </entry>
      <entry>
        <id>a-atom-pi-cdata</id>
        <title>PI With CDATA Marker</title>
        <updated>2026-09-20T11:58:00Z</updated>
        <summary/>
        <content>Read<?format <![CDATA[?> notes. <![CDATA[Keep]]></content>
      </entry>
      <entry>
        <id>a-atom-html-proto-entity</id>
        <title>HTML Proto Entities</title>
        <updated>2026-09-20T11:59:00Z</updated>
        <summary/>
        <content type="html">&lt;p&gt;Safe &amp;constructor; &amp;toString;&lt;/p&gt;</content>
      </entry>
      <entry>
        <id>a-atom-multiline-code</id>
        <title>Indented Code</title>
        <updated>2026-09-20T11:59:30Z</updated>
        <summary/>
        <content>def answer():
    return 42</content>
      </entry>
      <entry>
        <id>a-atom-html-pre</id>
        <title>HTML Preformatted</title>
        <updated>2026-09-20T11:59:40Z</updated>
        <summary/>
        <content type="html">&lt;pre&gt;def answer():
    return 42&lt;/pre&gt;</content>
      </entry>
      <entry>
        <id>a-atom-xhtml-pre</id>
        <title>XHTML Preformatted</title>
        <updated>2026-09-20T11:59:50Z</updated>
        <summary/>
        <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><pre>def answer():
    return 42</pre></div></content>
      </entry>
    </feed>`;
    const pulled = await new DeclarativePlugin(manifest, {}, vi.fn<typeof fetch>().mockResolvedValue(new Response(atomXml))).pull();
    expect(pulled[0]!.body).toBe("Full HTML body preserved.");
    expect(pulled[1]!.body).toBe("Plain List<T> body preserved.");
    expect(pulled[2]!.body).toBe("Short summary wins");
    expect(pulled[3]!.body).toBe("Use List<T>.");
    expect(pulled[4]!.title).toBe("Week 8 & Lab");
    expect(pulled[4]!.body).toBe("Read notes.");
    expect(pulled[5]!.body).toBe("Read notes.");
    expect(pulled[6]!.body).toBe("Keep <!-- literal --> comment.");
    expect(pulled[7]!.body).toBe("Read notes.");
    expect(pulled[8]!.body).toBe("Read notes.");
    expect(pulled[9]!.body).toBe("Read notes.");
    expect(pulled[10]!.body).toBe("Read notes.");
    expect(pulled[11]!.body).toBe("Read notes. Keep");
    expect(pulled[12]!.body).toBe("Safe &constructor; &toString;");
    expect(pulled[13]!.body).toBe("def answer():\n    return 42");
    expect(pulled[14]!.body).toBe("def answer():\n    return 42");
    expect(pulled[15]!.body).toBe("def answer():\n    return 42");

    // Round-9: Declared XML DOCTYPE entities (including `&constructor;`) expand cleanly natively.
    const doctypeXml = `<?xml version="1.0"?>
      <!DOCTYPE feed [
        <!ENTITY course "FIT2086">
        <!ENTITY constructor "literal">
      ]>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <id>a-doctype-entities</id>
          <title>&course; &constructor;</title>
          <updated>2026-09-20T12:00:00Z</updated>
          <summary/>
          <content>&course; &constructor;</content>
        </entry>
      </feed>`;
    const doctypePulled = await new DeclarativePlugin(manifest, {}, vi.fn<typeof fetch>().mockResolvedValue(new Response(doctypeXml))).pull();
    expect(doctypePulled[0]!.title).toBe("FIT2086 literal");
    expect(doctypePulled[0]!.body).toBe("FIT2086 literal");

    // RSS <description> still strips HTML by default while Atom untyped <summary>/<content> defaults to plain text.
    const rssXml = `<?xml version="1.0"?><rss version="2.0"><channel><item>
      <guid>rss-html-default</guid>
      <title>Notice</title>
      <pubDate>Sun, 20 Sep 2026 12:00:00 GMT</pubDate>
      <description>&lt;p&gt;Read &lt;b&gt;notes&lt;/b&gt;.&lt;/p&gt;</description>
    </item></channel></rss>`;
    const rssPulled = await new DeclarativePlugin(manifest, {}, vi.fn<typeof fetch>().mockResolvedValue(new Response(rssXml))).pull();
    expect(rssPulled[0]!.body).toBe("Read notes.");
  });

  // --- Round-7 pre-merge review regression test (PR #13 item #3) ---

  it("catch-up playbook does not cap overdue deadlines at 50 or drop yesterday's missed deadline", async () => {
    const db = await createTestDb();
    const kernel = new Kernel(new D1ItemStore(db), () => NOW);
    const items: ItemInput[] = [];
    // 50 overdue deadlines from ~60 days ago (still within the 90-day overdue window).
    for (let i = 1; i <= 50; i += 1) {
      const dueAt = new Date(NOW.getTime() - (60 * 86_400_000 - i * 60_000)).toISOString();
      items.push({
        source: "campus-moodle",
        id: `assessment:old-${i}`,
        kind: "assessment",
        title: `Old Overdue ${i}`,
        timestamp: "2026-07-01T00:00:00.000Z",
        raw: {},
        facets: [
          { type: "deadline", data: { dueAt }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
        ],
      });
    }
    // 1 overdue deadline from yesterday (would be #51 in ORDER BY due_at ASC!).
    const yesterday = new Date(NOW.getTime() - 86_400_000).toISOString();
    items.push({
      source: "campus-moodle",
      id: "assessment:yesterday",
      kind: "assessment",
      title: "Yesterday's Missed Deadline",
      timestamp: "2026-09-01T00:00:00.000Z",
      raw: {},
      facets: [
        { type: "deadline", data: { dueAt: yesterday }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
      ],
    });
    await kernel.ingest(items);

    const deps: DoorDeps = {
      db,
      repo: new D1DoorRepository(db),
      memory: new D1MemoryStore(db),
      activity: new D1ActivityLog(db),
      briefs: new D1BriefStore(db, () => NOW),
      settings: new D1SettingsRepository(db),
      schedulerStatus: async () => ({ running: true }),
      now: () => NOW,
    };

    const res = await callStateless(deps, "tools/call", { name: "run_playbook", arguments: { name: "catch-up" } });
    const data = (res.result.structuredContent as { data: { overdue: Array<{ itemId: string }> } }).data;
    expect(data.overdue).toHaveLength(51);
    expect(data.overdue.map((item) => item.itemId)).toContain("assessment:yesterday");
  });

  // --- Round-10 pre-merge review regression tests (PR #13 items #2 & #3) ---

  it("offering term filter strips unit code before parseTerm so 'FIT 2004 S2 2026' never reads 2004 as the year", async () => {
    const db = await createTestDb();
    const kernel = new Kernel(new D1ItemStore(db), () => NOW);
    await kernel.ingest([
      {
        source: "campus-ed",
        id: "course:2004",
        kind: "course",
        title: "FIT 2004 S2 2004",
        timestamp: "2004-08-01T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT 2004 S2 2004", term: "", status: "closed" }, capabilities: [] }],
      },
      {
        source: "campus-ed",
        id: "course:2026",
        kind: "course",
        title: "FIT 2004 S2 2026",
        timestamp: "2026-08-01T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT 2004 S2 2026", term: "", status: "active" }, capabilities: [] }],
      },
      {
        source: "campus-ed",
        id: "thread:notice-2004",
        kind: "thread",
        title: "Historic 2004 Notice",
        body: "Old 2004 notice.",
        timestamp: "2004-09-01T00:00:00.000Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "author", data: { actor: "ed:staff", authorRole: "staff" }, capabilities: [] },
        ],
      },
      {
        source: "campus-ed",
        id: "thread:notice-2026",
        kind: "thread",
        title: "Current 2026 Notice",
        body: "Current 2026 notice.",
        timestamp: "2026-09-18T00:00:00.000Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:2026" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "author", data: { actor: "ed:staff", authorRole: "staff" }, capabilities: [] },
        ],
      },
    ]);
    await labelStructure(db);

    const repo = new D1DoorRepository(db);
    const spaced = await repo.changesSince({ cursor: "0", limit: 200, course: "FIT 2004 S2 2026", types: ["notice.posted"] });
    expect(spaced.events.map((e) => e.itemId)).toEqual(["thread:notice-2026"]);

    const canonical = await repo.changesSince({ cursor: "0", limit: 200, course: "FIT2004_S2_2026", types: ["notice.posted"] });
    expect(canonical.events.map((e) => e.itemId)).toEqual(["thread:notice-2026"]);
  });

  it("decompose-assignment playbook still requires a final plan check and atomic ifAbsent:true before saving", async () => {
    const playbook = PLAYBOOKS.find((p) => p.id === "decompose-assignment")!;
    expect(playbook.procedure).not.toMatch(/skip step 3/i);
    expect(playbook.procedure).toContain('call\n   `plan({ kind: "assignment", subject })` right before saving with `plan`');
    expect(playbook.procedure).toContain("ifAbsent: true");

    // Round-11 item #2: Reproduce the race where get_plan returns null, a human saves a plan,
    // and the agent then calls save_plan with ifAbsent: true — the human plan MUST stay untouched.
    const db = await createTestDb();
    const repo = new D1DoorRepository(db);
    const subject = "campus-moodle:assessment:race-1";
    expect(await repo.getPlan("assignment", subject)).toBeNull();

    // Human creates a plan after agent's get_plan check.
    const humanPlan = await repo.savePlan("assignment", subject, "- [ ] Human-authored task");
    expect(humanPlan.content).toBe("- [ ] Human-authored task");

    // Direct repository call with ifAbsent: true preserves human plan untouched.
    const repoResult = await repo.savePlan("assignment", subject, "- [ ] Generated task", { ifAbsent: true });
    expect(repoResult.created).toBe(false);
    expect(repoResult.content).toBe("- [ ] Human-authored task");
    expect((await repo.getPlan("assignment", subject))!.content).toBe("- [ ] Human-authored task");

    // MCP save_plan tool with ifAbsent: true also preserves human plan untouched and reports created: false.
    const deps: DoorDeps = {
      db,
      repo,
      memory: new D1MemoryStore(db),
      activity: new D1ActivityLog(db),
      briefs: new D1BriefStore(db, () => NOW),
      settings: new D1SettingsRepository(db),
      schedulerStatus: async () => ({ running: true }),
      now: () => NOW,
    };
    const conflictRes = await callStateless(deps, "tools/call", {
      name: "save_plan",
      arguments: { kind: "assignment", subject, content: "- [ ] Agent overwrite attempt", ifAbsent: true },
    });
    const conflictStructured = conflictRes.result.structuredContent as { plan: { content: string }; created?: boolean };
    expect(conflictStructured.created).toBe(false);
    expect(conflictStructured.plan.content).toBe("- [ ] Human-authored task");
    expect((conflictRes.result.content as Array<{ text: string }>)[0]!.text).toContain("preserved untouched");

    // Creating a brand-new subject with ifAbsent: true succeeds with created: true.
    const freshSubject = "campus-moodle:assessment:race-2";
    const freshRes = await callStateless(deps, "tools/call", {
      name: "save_plan",
      arguments: { kind: "assignment", subject: freshSubject, content: "- [ ] Fresh generated task", ifAbsent: true },
    });
    const freshStructured = freshRes.result.structuredContent as { plan: { content: string }; created?: boolean };
    expect(freshStructured.created).toBe(true);
    expect(freshStructured.plan.content).toBe("- [ ] Fresh generated task");

    // Normal upsert (without ifAbsent) still replaces as before.
    const updated = await repo.savePlan("assignment", subject, "- [x] Updated explicitly");
    expect(updated.content).toBe("- [x] Updated explicitly");
  });

  // --- Round-12 pre-merge review regression test (PR #13) ---

  it("decompose-assignment excludes submitted and completed assessments from prefetched candidates", async () => {
    const db = await createTestDb();
    const kernel = new Kernel(new D1ItemStore(db), () => NOW);
    const dueInFiveDays = new Date(NOW.getTime() + 5 * 86_400_000).toISOString();
    const makeAssessment = (id: string, status: string | null): ItemInput => ({
      source: "campus-moodle",
      id,
      kind: "assessment",
      title: `Assessment ${id}`,
      timestamp: NOW.toISOString(),
      raw: {},
      facets: [
        { type: "deadline", data: { dueAt: dueInFiveDays }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
        ...(status !== null
          ? [{ type: "submission", data: { status }, capabilities: [{ name: "has-submission-status", primitive: "state" as const, field: "status" }] }]
          : []),
      ],
    });

    await kernel.ingest([
      makeAssessment("a:submitted", "submitted"),
      makeAssessment("a:graded", "Graded"),
      makeAssessment("a:completed", "completed"),
      makeAssessment("a:complete", "complete"),
      makeAssessment("a:marked", "marked"),
      makeAssessment("a:done", "done"),
      makeAssessment("a:turned-in", "turned in"),
      makeAssessment("a:not-started", "not_started"),
      makeAssessment("a:working", "working_on_it"),
      makeAssessment("a:unsubmitted", "unsubmitted"),
      makeAssessment("a:no-state", null),
    ]);

    const deps: DoorDeps = {
      db,
      repo: new D1DoorRepository(db),
      memory: new D1MemoryStore(db),
      activity: new D1ActivityLog(db),
      briefs: new D1BriefStore(db, () => NOW),
      settings: new D1SettingsRepository(db),
      schedulerStatus: async () => ({ running: true }),
      now: () => NOW,
    };

    const res = await callStateless(deps, "tools/call", {
      name: "run_playbook",
      arguments: { name: "decompose-assignment" },
    });
    const candidates = (res.result.structuredContent as { data: { candidates: Array<{ itemId: string }> } }).data.candidates;
    expect(candidates.map((c) => c.itemId).sort()).toEqual(["a:no-state", "a:not-started", "a:unsubmitted", "a:working"]);

    // Round-13: CanvasPlugin emits state "late" for submitted-late assessments (`late: true, missing: false`).
    // Both "late" (submitted late) and "submitted" must be excluded, keeping only "unsubmitted".
    const canvasDb = await createTestDb();
    const canvasKernel = new Kernel(new D1ItemStore(canvasDb), () => NOW);
    const canvasFetcher = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/api/v1/courses?")) {
        return Response.json([{ id: 101, name: "Algorithms", course_code: "FIT2004", workflow_state: "available" }]);
      }
      if (url.includes("/api/v1/courses/101/assignments")) {
        return Response.json([
          {
            id: 1,
            name: "Assignment 1 (late submitted)",
            due_at: dueInFiveDays,
            submission: { workflow_state: "submitted", late: true, missing: false },
          },
          {
            id: 2,
            name: "Assignment 2 (on-time submitted)",
            due_at: dueInFiveDays,
            submission: { workflow_state: "submitted", late: false, missing: false },
          },
          {
            id: 3,
            name: "Assignment 3 (unsubmitted)",
            due_at: dueInFiveDays,
            submission: { workflow_state: "unsubmitted", late: false, missing: false },
          },
        ]);
      }
      return Response.json([]);
    });
    const canvasPlugin = new CanvasPlugin({ baseUrl: "https://canvas.example", token: "tok", fetch: canvasFetcher });
    await canvasKernel.ingest(await canvasPlugin.pull());

    const canvasDeps: DoorDeps = {
      db: canvasDb,
      repo: new D1DoorRepository(canvasDb),
      memory: new D1MemoryStore(canvasDb),
      activity: new D1ActivityLog(canvasDb),
      briefs: new D1BriefStore(canvasDb, () => NOW),
      settings: new D1SettingsRepository(canvasDb),
      schedulerStatus: async () => ({ running: true }),
      now: () => NOW,
    };
    const canvasRes = await callStateless(canvasDeps, "tools/call", {
      name: "run_playbook",
      arguments: { name: "decompose-assignment" },
    });
    const canvasCandidates = (canvasRes.result.structuredContent as { data: { candidates: Array<{ itemId: string }> } }).data.candidates;
    expect(canvasCandidates.map((c) => c.itemId)).toEqual(["assignment:3"]);
  });
});
