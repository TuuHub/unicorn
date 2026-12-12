// ADR-0057: memory as atomic entries — ids, metadata, scored retrieval, and evidence-driven
// staleness, exercised through the door the way a client agent sees them.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { applyDraftOperations, MEMORY_TARGETS, rankNotes, readAllMemory, renderMemorySnapshot, writeMemory } from "../src/agent-memory";
import { D1BriefStore } from "../src/briefs";
import { D1MemoryStore, type MemoryItem } from "../src/memory";
import { createDoorMcpServer } from "../src/mcp/door";
import { D1DoorRepository } from "../src/mcp/door-repository";
import { D1SettingsRepository } from "../src/settings";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2026-11-06T09:00:00.000Z");

function text(result: unknown): string {
  return ((result as { content: Array<{ text: string }> }).content)[0]!.text;
}

describe("operations by id", () => {
  const spec = MEMORY_TARGETS.notes;
  const drafts = [
    { id: "m_00000001", content: "FIT2004 exam is closed book", course: "FIT2004", pinned: true },
    { id: "m_00000002", content: "Studies with Alex on Tuesdays", course: null, pinned: false },
  ];

  it("patches text or only metadata, removes and confirms by id", () => {
    let next = applyDraftOperations(spec, drafts, [{ action: "patch", id: "m_00000002", content: "Studies with Alex on Wednesdays" }], "2026-11-06");
    expect(next[1]).toMatchObject({ id: "m_00000002", content: "Studies with Alex on Wednesdays" });
    next = applyDraftOperations(spec, next, [{ action: "patch", id: "m_00000001", expires: "2026-11-20" }], "2026-11-06");
    expect(next[0]).toMatchObject({ content: "FIT2004 exam is closed book", pinned: true, expiresAt: "2026-11-20" });
    next = applyDraftOperations(spec, next, [{ action: "confirm", id: "m_00000001" }, { action: "remove", id: "m_00000002" }], "2026-11-06");
    expect(next).toEqual([expect.objectContaining({ id: "m_00000001", confirm: true })]);
  });

  it("rejects unknown ids and malformed metadata", () => {
    expect(() => applyDraftOperations(spec, drafts, [{ action: "remove", id: "m_ffffffff" }], "x")).toThrow(/No notes entry has id/);
    expect(() => applyDraftOperations(spec, drafts, [{ action: "add", content: "Brand new fact", course: "Databases" }], "x")).toThrow(/unit code/);
    expect(() => applyDraftOperations(spec, drafts, [{ action: "add", content: "Brand new fact", expires: "next week" }], "x")).toThrow(/YYYY-MM-DD/);
    expect(() => applyDraftOperations(spec, drafts, [{ action: "add", content: "Brand new fact", evidence: "not an item" }], "x")).toThrow(/item reference/);
  });

  it("lets only the user pin: an agent's pin is refused, the panel's is kept", () => {
    expect(() => applyDraftOperations(spec, drafts, [{ action: "patch", id: "m_00000002", pinned: true }], "x")).toThrow(/Only the user can pin/);
    const next = applyDraftOperations(spec, drafts, [{ action: "patch", id: "m_00000002", pinned: true }], "x", { trusted: true });
    expect(next[1]).toMatchObject({ id: "m_00000002", pinned: true });
    const merged = applyDraftOperations(spec, drafts, [{ action: "merge", id: "m_00000002", drop_ids: ["m_00000001"] }], "x");
    expect(merged).toEqual([expect.objectContaining({ id: "m_00000002", pinned: true })]);
  });

  it("names the existing id when an add duplicates it", () => {
    expect(() => applyDraftOperations(spec, drafts, [{ action: "add", content: "FIT2004 exam is closed book" }], "x")).toThrow(/as m_00000001/);
  });
});

describe("the snapshot", () => {
  const note = (id: string, content: string, extra: Partial<MemoryItem> = {}): MemoryItem => ({
    id,
    store: "notes",
    content,
    course: null,
    pinned: false,
    expiresAt: null,
    evidence: null,
    stale: null,
    position: Number(id.slice(-1)),
    author: "agent",
    actor: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    lastUsedAt: null,
    useCount: 0,
    ...extra,
  });

  it("ranks notes about units due soon first, fits a budget, and holds back expired follow-ups", () => {
    const items = [
      note("m_00000001", "Likes long walks"),
      note("m_00000002", "MAT1830 tutor marks on effort", { course: "MAT1830" }),
      note("m_00000003", "Ask about FIT3171 extension", { expiresAt: "2026-11-01" }),
      note("m_00000004", "FIT2004 exam closed book", { course: "FIT2004", pinned: true }),
    ];
    const ranked = rankNotes(items, NOW, 32, { focus: ["MAT1830"] });
    expect(ranked.shown.map((item) => item.id)).toEqual(["m_00000002", "m_00000004"]);
    expect(ranked.hidden).toBe(1);
    expect(ranked.expired.map((item) => item.id)).toEqual(["m_00000003"]);
  });

  it("shows every live note while they fit the default budget", () => {
    const items = Array.from({ length: 190 }, (_, index) =>
      note(`m_${String(index + 10).padStart(8, "0")}`, `Standing preference number ${index}: keeps lecture notes in Obsidian, one vault per unit`),
    );
    const ranked = rankNotes(items, NOW, MEMORY_TARGETS.notes.snapshotTokens!);
    expect(ranked.hidden).toBe(0);
    expect(ranked.shown).toHaveLength(190);
  });

  it("past the budget, keeps live follow-ups and undated preferences over old dated trivia", () => {
    const old = { updatedAt: "2026-08-01T00:00:00.000Z", createdAt: "2026-08-01T00:00:00.000Z" };
    const items = [
      note("m_00000001", "2026-08-01: printer on level 2 was broken", old),
      note("m_00000002", "Writes MAT1830 work in LaTeX on Overleaf", old),
      note("m_00000003", "Waiting on special consideration reply", { expiresAt: "2026-12-20" }),
    ];
    const ranked = rankNotes(items, NOW, 36);
    expect(ranked.shown.map((item) => item.id)).toEqual(["m_00000002", "m_00000003"]);
    expect(ranked.hidden).toBe(1);
  });
});

describe("door, against D1", () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  async function connect(db: D1Database) {
    const server = await createDoorMcpServer({
      briefs: new D1BriefStore(db),
      memory: new D1MemoryStore(db, () => NOW),
      repo: new D1DoorRepository(db),
      settings: new D1SettingsRepository(db),
      schedulerStatus: async () => ({ running: true }),
      now: () => NOW,
      caller: { actor: "Claude", via: "oauth", userAgent: "Claude-User" },
    });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    closers.push(async () => {
      await client.close();
      await server.close();
    });
    return client;
  }

  it("adds with metadata, lists similar entries, patches by id, and searches with score parts", async () => {
    const db = await createTestDb();
    const client = await connect(db);

    const first = await client.callTool({
      name: "memory",
      arguments: { target: "notes", operations: [{ action: "add", content: "FIT2004 final exam is closed book, 2 hours", evidence: "[campus-moodle:assessment:9]" }] },
    });
    expect(first.isError).toBeFalsy();
    const id = (first.structuredContent as { touched: string[] }).touched[0]!;
    expect(text(first)).toMatch(new RegExp(`\\[${id}\\] FIT2004 final exam is closed book, 2 hours \\(FIT2004 · from \\[campus-moodle:assessment:9\\]\\)`));

    const second = await client.callTool({ name: "memory", arguments: { target: "notes", operations: [{ action: "add", content: "FIT2004 final exam is closed book" }] } });
    expect(second.isError).toBe(true);
    const third = await client.callTool({ name: "memory", arguments: { target: "notes", operations: [{ action: "add", content: "FIT2004 final exam: closed book, two hours" }] } });
    expect(text(third)).toContain(`resembles [${id}]`);

    const patched = await client.callTool({ name: "memory", arguments: { target: "notes", operations: [{ action: "patch", id, content: "FIT2004 final exam is closed book, 3 hours" }] } });
    expect(text(patched)).toContain(`[${id}] FIT2004 final exam is closed book, 3 hours`);

    const found = await client.callTool({ name: "memory_search", arguments: { query: "closed book", limit: 5 } });
    expect(text(found)).toMatch(new RegExp(`\\[${id}\\].*score 0\\.86 = 0\\.72\\*1\\.00 \\+ 0\\.14\\*1\\.00 \\+ 0\\.14\\*0\\.00`));
    const row = await db.prepare("SELECT use_count FROM memory_items WHERE id = ?").bind(id).first<{ use_count: number }>();
    expect(row?.use_count).toBe(1);
  });

  it("marks an entry MAY BE STALE when its evidence item changes, in the instructions and get_memory", async () => {
    const db = await createTestDb();
    const memory = new D1MemoryStore(db, () => NOW);
    await writeMemory(memory, "notes", [{ action: "add", content: "FIT3171 A3 due Friday", evidence: "campus-moodle:assessment:7" }], { now: NOW });
    await db
      .prepare("INSERT INTO changes (type, source, item_id, kind, title, created_at) VALUES ('deadline.changed', 'campus-moodle', 'assessment:7', 'assessment', 'A3', '2026-11-06T10:00:00.000Z')")
      .run();

    const snapshot = renderMemorySnapshot(await readAllMemory(memory), NOW);
    expect(snapshot).toContain("MAY BE STALE: its source changed (deadline changed, 2026-11-06: \"A3\")");
    const client = await connect(db);
    expect(text(await client.callTool({ name: "get_memory", arguments: {} }))).toContain("MAY BE STALE");
  });

  it("course() lists every note about the unit, also when the unit has no synced data", async () => {
    const db = await createTestDb();
    const memory = new D1MemoryStore(db, () => NOW);
    const operations = [
      { action: "add" as const, content: "FIT3171 group meets Friday 8pm on Discord" },
      { action: "add" as const, content: "FIT3171 tutor wants ERDs drawn in draw.io" },
      { action: "add" as const, content: "FIT3171 A3 partner is Alex" },
      { action: "add" as const, content: "FIT3171 lab 5 solutions are on the shared drive" },
      { action: "add" as const, content: "MAT1830 work goes in LaTeX on Overleaf" },
    ];
    await writeMemory(memory, "notes", operations, { now: NOW });
    const client = await connect(db);
    const course = text(await client.callTool({ name: "course", arguments: { code: "fit3171" } }));
    expect(course).toContain('No course matches "fit3171"');
    expect(course).toContain("## Relevant memory (all 4 for FIT3171)");
    expect(course).toContain("Friday 8pm");
    expect(course).not.toContain("Overleaf");
  });

  it("feeds the consolidate playbook stale entries, expired follow-ups and look-alike clusters", async () => {
    const db = await createTestDb();
    const memory = new D1MemoryStore(db, () => NOW);
    await writeMemory(
      memory,
      "notes",
      [
        { action: "add", content: "Waiting on tutor reply about the FIT3175 A2 extension" },
        { action: "add", content: "Waiting on tutor reply about FIT3175 A2 extension request" },
        { action: "add", content: "Email the unit chair about MAT1830", expires: "2026-10-30" },
      ],
      { now: NOW },
    );
    const client = await connect(db);
    const run = await client.callTool({ name: "run_playbook", arguments: { name: "consolidate" } });
    const data = JSON.parse(text(run).split("```json\n")[1]!.split("\n```")[0]!) as { clusters: string[][]; expired: Array<{ content: string }>; entries: unknown[] };
    expect(data.entries).toHaveLength(3);
    expect(data.clusters).toHaveLength(1);
    expect(data.clusters[0]).toHaveLength(2);
    expect(data.expired.map((entry) => entry.content)).toEqual(["Email the unit chair about MAT1830"]);
  });
});

describe("whole-store rewrites keep ids honest (v5 fixes)", () => {
  it("a rule remember adds does not inherit the id, unit or evidence of the rule it pushed out", async () => {
    const { D1MemoryStore: Store } = await import("../src/memory");
    const { recordCorrection } = await import("../src/corrections");
    const { createTestDb } = await import("./support/sqlite-d1");
    const db = await createTestDb();
    const store = new Store(db, () => new Date("2026-12-09T05:00:00.000Z"));
    // Fill CORRECTIONS close to its 1,400-character share.
    for (let index = 0; index < 9; index += 1) {
      await recordCorrection(store, `FIT2004 rule number ${index}: ${"keep this wording exactly as the student said it ".repeat(3)}`, new Date(`2026-11-0${index + 1}T00:00:00.000Z`));
    }
    const before = await store.items("corrections");
    const oldest = before[0]!;
    const moved: string[] = [];
    await expect(recordCorrection(store, `COMP1511 labs are optional; ${"only the weekly quizzes in COMP1511 are practice and never count ".repeat(2)}`, new Date("2026-12-09T05:00:00.000Z"), { onMoved: (rules) => moved.push(...rules) })).resolves.toBe("saved");

    const after = await store.items("corrections");
    const added = after.find((item) => item.content.includes("COMP1511 labs are optional"))!;
    expect(before.map((item) => item.id)).not.toContain(added.id);
    expect(added.course).toBe("COMP1511");
    expect(after.map((item) => item.id)).not.toContain(oldest.id);

    // The pushed-out rule is not lost: it is a pinned note now.
    expect(moved.length).toBeGreaterThan(0);
    const notes = await store.items("notes");
    const rescued = notes.find((item) => item.content.includes("FIT2004 rule number 0"))!;
    expect(rescued.pinned).toBe(true);
    expect(rescued.content).toMatch(/^Standing rule \(said 2026-11-01, moved from CORRECTIONS/);
  });

  it("an edited entry keeps its id only while most of its words survive", async () => {
    const { matchDrafts } = await import("../src/memory");
    const item = (id: string, content: string, position: number) => ({ id, content, position }) as never;
    const current = [item("a", "FIT2004 Algorithms and data structures, S2 2026, active", 0), item("b", "MAT1830 Discrete mathematics, S2 2026, active", 1)];
    expect(matchDrafts(current, ["FIT2004 Algorithms and data structures, S2 2026, finished", "FIT3171 Databases, S2 2026, active"])).toEqual([
      { id: "a", content: "FIT2004 Algorithms and data structures, S2 2026, finished" },
      { content: "FIT3171 Databases, S2 2026, active" },
    ]);
  });
});
