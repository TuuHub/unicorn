// ItemReader over the real schema: the unit page's resolver and assignments, search, what is due,
// and moving an item. The data is what the three sources' own readers produce (support/dataset.ts).

import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildFtsQuery, ItemReader, parseGradeSummary } from "../src/items";
import { labelStructure } from "../src/kernel/courses";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { Kernel } from "../src/kernel/kernel";
import type { ItemInput } from "../src/kernel/types";
import { buildMixedDataset } from "./support/dataset";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2026-03-15T10:00:00.000Z");
const DAY = 86_400_000;

async function dataset(...more: ItemInput[]): Promise<D1Database> {
  const db = await createTestDb();
  await new Kernel(new D1ItemStore(db), () => NOW).ingest([...(await buildMixedDataset()), ...more]);
  await labelStructure(db);
  return db;
}

const unit = (source: string, id: string, term: string, status: string): ItemInput => ({
  source,
  id,
  kind: "course",
  title: "Databases",
  timestamp: "2026-03-01T00:00:00.000Z",
  raw: {},
  facets: [{ type: "course-identity", data: { code: "FIT2094", term, status }, capabilities: [] }],
});

describe("course", () => {
  it("joins a unit's Moodle and Ed copies when they are in the same term", async () => {
    const view = await new ItemReader(await dataset()).course("fit 2004");
    expect(view).toMatchObject({ code: "FIT2004", term: "S2 2026", ambiguous: false });
    expect(view.sources.sort()).toEqual(["campus-ed", "campus-moodle"]);
    expect(view.matches).toBeUndefined();
  });

  it("groups the unit's items by assignment: open ones by deadline, then general, then handed in", async () => {
    const view = await new ItemReader(await dataset()).course("FIT2004");
    expect(view.buckets.map((group) => [group.bucket, group.label])).toEqual([
      ["course/FIT2004/assignment-2", "Assignment 2"],
      ["course/FIT2004/general", "General"],
      ["course/FIT2004/assignment-1", "Assignment 1"],
    ]);
    expect(view.buckets[2]!.items.map((item) => item.itemId)).toEqual(["assessment:1", "thread:10"]);
    expect(view.unlabeled).toEqual([]);
  });

  it("reads a unit that only one site has", async () => {
    const view = await new ItemReader(await dataset()).course("FIT1045");
    expect(view).toMatchObject({ code: "FIT1045", sources: ["campus-ontrack"], ambiguous: false });
  });

  it("takes the offering that is running when a unit has been taken twice", async () => {
    const db = await dataset(unit("campus-moodle", "course:1", "2025 S2", "closed"), unit("campus-moodle", "course:2", "2026 S2", "active"));
    expect(await new ItemReader(db).course("FIT2094")).toMatchObject({ ambiguous: false, term: "2026 S2" });
  });

  it("lists every match when none of them is running", async () => {
    const db = await dataset(unit("campus-moodle", "course:1", "2025 S2", "closed"), unit("campus-ed", "course:2", "2026 S2", "closed"));
    const view = await new ItemReader(db).course("FIT2094");
    expect(view.ambiguous).toBe(true);
    expect(view.matches).toHaveLength(2);
  });

  it("joins two offerings that are recorded as the same unit", async () => {
    const db = await dataset(unit("campus-moodle", "course:1", "2025 S2", "closed"), unit("campus-ed", "course:2", "2026 S2", "closed"));
    await db
      .prepare("INSERT INTO relations (id, type, from_source, from_item_id, to_source, to_item_id, metadata_json, confirmed_at) VALUES ('r1', 'same-course', 'campus-moodle', 'course:1', 'campus-ed', 'course:2', '{}', ?)")
      .bind(NOW.toISOString())
      .run();
    const view = await new ItemReader(db).course("FIT2094");
    expect(view.ambiguous).toBe(false);
    expect(view.term).toBeNull(); // the two are in different terms
  });

  it("matches nothing for a unit the student doesn't take", async () => {
    expect(await new ItemReader(await dataset()).course("ZZZ9999")).toMatchObject({ code: null, ambiguous: false, buckets: [] });
  });
});

describe("searchItems", () => {
  it("finds items by word in any case, with their marks", async () => {
    const items = await new ItemReader(await dataset()).searchItems({ query: "ASSIGNMENT", limit: 20 });
    expect(items.map((item) => item.itemId)).toEqual(expect.arrayContaining(["assessment:1", "assessment:2", "thread:10", "thread:12"]));
    expect(items.find((item) => item.itemId === "assessment:1")?.grade).toBe("87");
    expect(items.find((item) => item.itemId === "assessment:2")?.grade).toBeNull();
  });

  it("matches the start of a word and other forms of it", async () => {
    const db = await dataset({ source: "campus-ed", id: "thread:90", kind: "thread", title: "Submitted algorithm notes", timestamp: NOW.toISOString(), raw: {}, facets: [] });
    const reader = new ItemReader(db);
    expect((await reader.searchItems({ query: "algor", limit: 10 })).map((item) => item.itemId)).toContain("thread:90");
    expect((await reader.searchItems({ query: "submitting", limit: 10 })).map((item) => item.itemId)).toContain("thread:90");
  });

  it("keeps to one unit", async () => {
    const items = await new ItemReader(await dataset()).searchItems({ query: "assignment", course: "fit1045", limit: 20 });
    expect(items.every((item) => item.course === "FIT1045")).toBe(true);
  });

  it("quotes every word, so none of the query reaches the index as syntax", () => {
    expect(buildFtsQuery('He said "AND" -x*')).toBe('"He"* "said"* """AND""" "-x*"');
  });

  it.each(['"', "*", "AND", "-x", "NEAR(", "***"])("answers a query made of search syntax: %s", async (query) => {
    expect(Array.isArray(await new ItemReader(await dataset()).searchItems({ query, limit: 20 }))).toBe(true);
  });

  it("finds Chinese phrases through the index, and falls back to a scan for a single character", async () => {
    const db = await createTestDb();
    const kernel = new Kernel(new D1ItemStore(db));
    await kernel.ingest([
      {
        source: "campus-moodle",
        id: "course:fit2004",
        kind: "course",
        title: "FIT2004 Algorithms",
        timestamp: "2026-12-01T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S2 2026", status: "active" }, capabilities: [] }],
      },
      {
        source: "campus-ed",
        id: "thread:cjk-exact",
        kind: "thread",
        title: "FIT2004 期中考试复习指南",
        timestamp: "2026-12-02T00:00:00.000Z",
        body: "请查看第一次作业提交说明",
        raw: {},
        facets: [],
      },
      {
        source: "campus-ed",
        id: "thread:cjk-split",
        kind: "thread",
        title: "期中安排和期末考试通知",
        timestamp: "2026-12-02T01:00:00.000Z",
        body: "期中放假，后面再考试",
        raw: {},
        facets: [],
      },
    ]);

    const cjkRow = await db.prepare("SELECT cjk_text FROM items WHERE item_id = 'thread:cjk-exact'").first<{ cjk_text: string }>();
    expect(cjkRow?.cjk_text).toContain("期中 中考 考试 试复 复习");

    const prepareSpy = vi.spyOn(db, "prepare");
    const reader = new ItemReader(db);

    // Exact contiguous CJK phrase match via FTS5 inverted index (no LIKE scan)
    const exactHits = await reader.searchItems({ query: "期中考试", limit: 10 });
    expect(exactHits.map((item) => item.itemId)).toEqual(["thread:cjk-exact"]);
    expect(prepareSpy.mock.calls.some(([sql]) => String(sql).includes("i.title LIKE"))).toBe(false);

    // Mixed ASCII + CJK query
    const mixedHits = await reader.searchItems({ query: "FIT2004 作业", limit: 10 });
    expect(mixedHits.map((item) => item.itemId)).toEqual(["thread:cjk-exact"]);

    // 1-char CJK falls back cleanly to LIKE
    const singleCharHits = await reader.searchItems({ query: "考", limit: 10 });
    expect(singleCharHits.length).toBeGreaterThanOrEqual(2);
  });

  it("finds a Chinese phrase past the part of a long post that is indexed, even when a short post also matches", async () => {
    const db = await createTestDb();
    const store = new D1ItemStore(db);
    const kernel = new Kernel(store);
    const longPrefix = "课程大纲复习说明与练习题目内容整理".repeat(160); // > 2,500 CJK chars (exceeds 2,000-bigram cap)
    await kernel.ingest([
      {
        source: "campus-ed",
        id: "thread:short-cjk",
        kind: "thread",
        title: "期中考试通知",
        body: "短帖子",
        timestamp: "2026-12-01T00:00:00.000Z",
        raw: {},
        facets: [],
      },
      {
        source: "campus-ed",
        id: "thread:long-cjk-tail",
        kind: "thread",
        title: "完整课程手册",
        body: `${longPrefix}最终重点：期中考试安排在第十周周五。`,
        timestamp: "2026-12-02T00:00:00.000Z",
        raw: {},
        facets: [],
      },
    ]);

    const hits = await new ItemReader(db).searchItems({ query: "期中考试", limit: 10 });
    expect(hits.map((i) => i.itemId)).toEqual(expect.arrayContaining(["thread:short-cjk", "thread:long-cjk-tail"]));
  });

  it("finds a Chinese topic on a post too long to index whole", async () => {
    const db = await createTestDb();
    const kernel = new Kernel(new D1ItemStore(db));
    const longBody = "课程大纲复习说明与练习题目内容整理".repeat(160); // > 2,000 CJK bigrams -> topic pushed past cap
    await kernel.ingest([
      {
        source: "campus-ed",
        id: "thread:short-topic",
        kind: "thread",
        title: "特别加分通知",
        body: "短通知",
        timestamp: "2026-12-01T00:00:00.000Z",
        raw: {},
        facets: [],
      },
      {
        source: "campus-ed",
        id: "thread:overflow-topic",
        kind: "thread",
        title: "长篇文档",
        body: longBody,
        timestamp: "2026-12-02T00:00:00.000Z",
        raw: {},
        facets: [],
      },
    ]);
    await db.prepare("UPDATE items SET topic = '特别加分' WHERE item_id = 'thread:overflow-topic'").run();

    const hits = await new ItemReader(db).searchItems({ query: "特别加分", limit: 10 });
    expect(hits.map((i) => i.itemId)).toEqual(expect.arrayContaining(["thread:short-topic", "thread:overflow-topic"]));
  });
});

describe("upcoming", () => {
  const due = (id: string, days: number): ItemInput => ({
    source: "campus-moodle",
    id,
    kind: "assessment",
    title: `Upcoming ${id}`,
    timestamp: NOW.toISOString(),
    raw: null,
    facets: [{ type: "deadline", data: { dueAt: new Date(NOW.getTime() + days * DAY).toISOString() }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] }],
  });

  it("lists what is due in the window by date, from the given moment on", async () => {
    const db = await createTestDb();
    await new Kernel(new D1ItemStore(db), () => NOW).ingest([due("soon", 3), due("later", 10), due("beyond", 20), due("overdue", -5), due("long-gone", -120)]);
    const reader = new ItemReader(db);
    const ids = async (includeOverdue: boolean) => (await reader.upcoming({ days: 14, includeOverdue, now: NOW })).map((item) => item.itemId);
    expect(await ids(false)).toEqual(["soon", "later"]);
    // Missed deadlines stay for 90 days.
    expect(await ids(true)).toEqual(["overdue", "soon", "later"]);
  });

  it("lists an item by whichever of its dates falls in the window", async () => {
    const db = await createTestDb();
    const kernel = new Kernel(new D1ItemStore(db));
    await kernel.ingest([
      {
        source: "campus-moodle",
        id: "quiz:multi-1",
        kind: "quiz",
        title: "Quiz With Open & Due Dates",
        timestamp: "2026-01-01T00:00:00.000Z",
        raw: {},
        facets: [
          {
            type: "availability",
            data: { opensAt: "2026-01-01T00:00:00.000Z" },
            capabilities: [{ name: "has-open-date", primitive: "temporal", field: "opensAt" }],
          },
          {
            type: "deadline",
            data: { dueAt: "2026-01-10T12:00:00.000Z" },
            capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }],
          },
        ],
      },
      {
        source: "campus-moodle",
        id: "quiz:multi-2",
        kind: "quiz",
        title: "Two Non-Deadline Temporal Facets",
        timestamp: "2026-01-01T00:00:00.000Z",
        raw: {},
        facets: [
          {
            type: "phase-a",
            data: { at: "2026-01-01T00:00:00.000Z" },
            capabilities: [{ name: "phase-a-date", primitive: "temporal", field: "at" }],
          },
          {
            type: "phase-b",
            data: { at: "2026-01-12T12:00:00.000Z" },
            capabilities: [{ name: "phase-b-date", primitive: "temporal", field: "at" }],
          },
        ],
      },
    ]);

    const items = await new ItemReader(db).upcoming({
      days: 14,
      includeOverdue: false,
      now: new Date("2026-01-05T00:00:00.000Z"),
    });
    expect(items.map((i) => ({ id: i.itemId, dueAt: i.dueAt }))).toEqual([
      { id: "quiz:multi-1", dueAt: "2026-01-10T12:00:00.000Z" },
      { id: "quiz:multi-2", dueAt: "2026-01-12T12:00:00.000Z" },
    ]);
  });
});

describe("labelItems", () => {
  let db: D1Database;
  beforeEach(async () => {
    db = await dataset();
  });

  it("files an item under an assignment and says which it could not", async () => {
    const result = await new ItemReader(db).labelItems(
      [
        { source: "campus-ed", itemId: "thread:11", bucket: "course/FIT2004/assignment-2", topic: "extension" },
        { source: "campus-ed", itemId: "thread:12", bucket: "course/ZZZ9999/general" },
        { source: "campus-ed", itemId: "thread:12", bucket: "life/other" },
        { source: "campus-ed", itemId: "missing", bucket: "course/FIT2004/general" },
      ],
      "client",
    );
    expect(result.updated).toBe(1);
    expect(result.unknownItems).toEqual(["campus-ed:missing"]);
    expect(result.invalid.map((entry) => entry.bucket)).toEqual(["course/ZZZ9999/general", "life/other"]);
    expect(await db.prepare("SELECT course, bucket, topic, labeled_by FROM items WHERE item_id = 'thread:11'").first()).toEqual({
      course: "FIT2004",
      bucket: "course/FIT2004/assignment-2",
      topic: "extension",
      labeled_by: "client",
    });
  });

  it("makes a Chinese topic searchable at once", async () => {
    const reader = new ItemReader(db);
    await reader.labelItems([{ source: "campus-ed", itemId: "thread:11", bucket: "course/FIT2004/general", topic: "实验分组" }], "client");
    expect((await reader.searchItems({ query: "实验分组", limit: 10 })).map((item) => item.itemId)).toEqual(["thread:11"]);
  });
});

describe("parseGradeSummary", () => {
  it("reads a mark with its range, and no mark from an empty one", () => {
    expect(parseGradeSummary(JSON.stringify({ grade: 87 }))).toBe("87");
    expect(parseGradeSummary(JSON.stringify({ score: 93 }))).toBe("93");
    expect(parseGradeSummary(JSON.stringify({ grade: "87.00", range: "0–100" }))).toBe("87.00 (0–100)");
    expect(parseGradeSummary(JSON.stringify({ grade: "87%", range: "0–100" }))).toBe("87%");
    expect(parseGradeSummary(JSON.stringify({ grade: "" }))).toBeNull();
    expect(parseGradeSummary(JSON.stringify({ grade: "-" }))).toBeNull();
    expect(parseGradeSummary(null)).toBeNull();
    expect(parseGradeSummary("not-json")).toBeNull();
  });
});
