import { describe, expect, it } from "vitest";
import { D1MemoryStore, detectCourse, estimateTokens, MemoryCapExceededError, MemoryConflictError, MEMORY_TOKEN_CAP, matchDrafts, type MemoryItem } from "../src/memory";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2026-11-06T09:00:00.000Z");
const agent = { writer: { author: "agent" as const, actor: "Claude", via: "oauth" } };

async function store(now: () => Date = () => NOW) {
  const db = await createTestDb();
  return { db, memory: new D1MemoryStore(db, now) };
}

describe("D1MemoryStore: the whole-note view", () => {
  it("returns an empty note for an empty store", async () => {
    const { memory } = await store();
    await expect(memory.get("notes")).resolves.toMatchObject({ domain: "notes", content: "" });
  });

  it("rejects a note over the token cap", async () => {
    const { memory } = await store();
    const oversized = "x".repeat((MEMORY_TOKEN_CAP + 10) * 4);
    await expect(memory.save("corrections", oversized)).rejects.toBeInstanceOf(MemoryCapExceededError);
  });

  it("rejects a stale rewrite", async () => {
    const { memory } = await store();
    await memory.save("corrections", "- [2026-11-01] a");
    await expect(memory.save("corrections", "- [2026-11-01] b", "2026-07-19T09:00:00.000Z")).rejects.toBeInstanceOf(MemoryConflictError);
  });

  it("rejects an unknown store", async () => {
    const { memory } = await store();
    await expect(memory.save("preferences", "content")).rejects.toThrow(/Unknown memory store/);
  });

  it("keeps the ids of unchanged and edited-in-place entries across a whole-note rewrite", async () => {
    const { memory } = await store();
    await memory.save("term", "- FIT2004 Algorithms\n- FIT3171 Databases\n- MAT1830 Discrete maths");
    const before = await memory.items("term");
    await memory.save("term", "- FIT2004 Algorithms and data structures\n- FIT3171 Databases\n- MAT1830 Discrete maths");
    const after = await memory.items("term");
    expect(after.map((item) => item.id)).toEqual(before.map((item) => item.id));
    expect(after[0]!.content).toBe("- FIT2004 Algorithms and data structures");
    expect(after.map((item) => item.course)).toEqual(["FIT2004", "FIT3171", "MAT1830"]);
  });
});

describe("D1MemoryStore: entries", () => {
  it("adds, edits and soft-deletes by id, with a history row for each step", async () => {
    const { memory } = await store();
    const { items } = await memory.commit("notes", [{ content: "Waiting on tutor re FIT3175 A2 extension" }], agent);
    const id = items[0]!.id;
    expect(id).toMatch(/^m_[0-9a-f]{8}$/);
    expect(items[0]).toMatchObject({ course: "FIT3175", pinned: false, author: "agent", actor: "Claude" });

    await memory.commit("notes", [{ id, content: "FIT3175 A2 extension granted to 14 Nov", expiresAt: "2026-11-14" }], agent);
    await memory.commit("notes", [], { writer: { author: "user", via: "panel", reason: "done" } });

    expect(await memory.items("notes")).toEqual([]);
    const history = await memory.history(id);
    expect(history.map((entry) => [entry.op, entry.author])).toEqual([
      ["add", "agent"],
      ["edit", "agent"],
      ["delete", "user"],
    ]);
    expect(history[1]!.after).toMatchObject({ content: "FIT3175 A2 extension granted to 14 Nov", expiresAt: "2026-11-14" });
  });

  it("restores a deleted entry under the same id", async () => {
    const { memory } = await store();
    const { items } = await memory.commit("user", [{ content: "Second-year IT student" }], agent);
    await memory.commit("user", [], agent);
    await memory.commit("user", [{ id: items[0]!.id, content: "Second-year IT student" }], { writer: { author: "user", via: "panel" } });
    expect((await memory.items("user")).map((item) => item.id)).toEqual([items[0]!.id]);
    expect((await memory.history(items[0]!.id)).at(-1)!.op).toBe("restore");
  });

  it("rejects a write against an older version", async () => {
    const { memory } = await store();
    await memory.commit("notes", [{ content: "a" }], agent);
    await expect(memory.commit("notes", [{ content: "b" }], { ...agent, expectedVersion: null })).rejects.toBeInstanceOf(MemoryConflictError);
  });

  it("flags an entry whose evidence item changed after it was written, until it is confirmed", async () => {
    let now = NOW;
    const { db, memory } = await store(() => now);
    const { items } = await memory.commit("notes", [{ content: "FIT2004 A2 is due 14 Nov", evidence: "campus-moodle:assessment:42" }], agent);
    expect((await memory.items("notes"))[0]!.stale).toBeNull();

    await db
      .prepare("INSERT INTO changes (type, source, item_id, kind, title, created_at) VALUES ('deadline.changed', 'campus-moodle', 'assessment:42', 'assessment', 'Assignment 2', ?)")
      .bind("2026-11-07T00:00:00.000Z")
      .run();
    expect((await memory.items("notes"))[0]!.stale).toEqual({ type: "deadline.changed", title: "Assignment 2", at: "2026-11-07T00:00:00.000Z" });

    now = new Date("2026-11-08T00:00:00.000Z");
    await memory.commit("notes", [{ id: items[0]!.id, content: "FIT2004 A2 is due 14 Nov", confirm: true }], agent);
    expect((await memory.items("notes"))[0]!.stale).toBeNull();
  });
});

describe("D1MemoryStore.search", () => {
  it("ranks by relevance + recency + use (a pin counts in full) and refreshes recency when used", async () => {
    let now = NOW;
    const { memory } = await store(() => now);
    await memory.commit(
      "notes",
      [
        { content: "FIT2004 exam is closed book", pinned: true },
        { content: "FIT2004 tutor is Sam, Thursday 2pm" },
        { content: "Studies with Alex on Tuesdays" },
      ],
      agent,
    );
    now = new Date("2026-12-06T09:00:00.000Z");
    const results = await memory.search("FIT2004 exam");
    expect(results.map((result) => result.item.content)).toEqual(["FIT2004 exam is closed book", "FIT2004 tutor is Sam, Thursday 2pm"]);
    expect(results[0]!.relevance).toBe(1);
    expect(results[0]!.recency).toBeCloseTo(0.226, 2);
    expect(results[0]!.use).toBe(1);
    expect(results[1]!.use).toBe(0);

    await memory.touch([results[1]!.item.id]);
    const again = await memory.search("FIT2004");
    expect(again.find((result) => result.item.id === results[1]!.item.id)!.recency).toBe(1);
  });

  it("finds Chinese entries by a phrase inside them, and two-character words by substring", async () => {
    const { memory } = await store();
    await memory.commit("user", [{ content: "希望用中文回复，回答要简短" }, { content: "Second-year IT student" }], agent);
    expect((await memory.search("用中文回复")).map((result) => result.item.content)).toEqual(["希望用中文回复，回答要简短"]);
    expect((await memory.search("简短")).map((result) => result.item.content)).toEqual(["希望用中文回复，回答要简短"]);
  });

  it("boosts entries about a course and leaves expired follow-ups out", async () => {
    const { memory } = await store();
    await memory.commit(
      "notes",
      [
        { content: "Ask about MAT1830 special consideration", expiresAt: "2026-11-01" },
        { content: "MAT1830 problem sets are marked on effort" },
        { content: "Prefers morning study" },
      ],
      agent,
    );
    const results = await memory.search("", { course: "MAT1830" });
    expect(results[0]!.item.content).toBe("MAT1830 problem sets are marked on effort");
    expect(results.some((result) => result.item.content.startsWith("Ask about"))).toBe(false);
  });
});

describe("helpers", () => {
  it("detects one unit code and ignores entries naming several", () => {
    expect(detectCourse("fit3171 lab is on Mondays")).toBe("FIT3171");
    expect(detectCourse("FIT3171 and FIT2004 clash")).toBeNull();
  });

  it("pairs a whole-note rewrite with live rows: same text first, then in order", () => {
    const item = (id: string, content: string, position: number) => ({ id, content, position }) as MemoryItem;
    expect(matchDrafts([item("a", "one", 0), item("b", "two", 1)], ["two", "one!", "three"])).toEqual([{ id: "b", content: "two" }, { id: "a", content: "one!" }, { content: "three" }]);
  });

  it("approximates tokens, counting CJK more heavily", () => {
    expect(estimateTokens("12345678")).toBe(2);
    expect(estimateTokens("课程作业截止日期")).toBeGreaterThanOrEqual(5);
  });
});
