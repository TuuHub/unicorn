import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { ControlStore } from "../server/control";
import { wrapSqliteD1 } from "../server/sqlite-d1";
import { TenantManager } from "../server/tenants";
import { D1BriefStore } from "../src/briefs";
import { canCacheAcrossRequests, getTenantCache } from "../src/db-cache";
import { loadDigestSections } from "../src/digest";
import { handleDoor } from "../src/index";
import { labelStructure } from "../src/kernel/courses";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { normalizeIsoTimestamp } from "../src/kernel/item-fields";
import { Kernel } from "../src/kernel/kernel";
import type { ItemInput } from "../src/kernel/types";
import { D1McpRepository } from "../src/mcp/d1-repository";
import { buildFtsOrQuery, D1DoorRepository } from "../src/mcp/door-repository";
import { createAdminMcpServer } from "../src/mcp/server";
import { CanvasPlugin, RequestLimiter } from "../src/plugins/campus/canvas-plugin";
import { MoodlePlugin } from "../src/plugins/campus/moodle-plugin";
import { runCycle, syncErrorCode, type Env } from "../src/runtime/cycle";
import { describeSourceError } from "../src/settings";
import { D1SourceCredentialStore } from "../src/sources";
import { D1UserToolStore } from "../src/tools/user-tools";

const MIGRATIONS_DIR = path.resolve(__dirname, "../migrations");
const ORIGIN = "https://unicorn.perf.test";

function openMigratedDb(stopBefore?: string): { raw: DatabaseSync; db: D1Database } {
  const raw = new DatabaseSync(":memory:");
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of files) {
    if (stopBefore && file === stopBefore) break;
    raw.exec(readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
  }
  return { raw, db: wrapSqliteD1(raw) };
}

function makeItem(index: number, overrides: Partial<ItemInput> = {}): ItemInput {
  return {
    source: "campus-moodle",
    id: `assessment:${index}`,
    kind: "assessment",
    title: `Algorithms Assignment ${index}`,
    timestamp: "2026-12-01T00:00:00.000Z",
    url: `https://learning.example/mod/assign/${index}`,
    body: `Submitted details for Algorithms Assignment ${index}. Covers dynamic programming and graph algorithms.`,
    raw: { id: index },
    facets: [
      {
        type: "deadline",
        data: { dueAt: "2026-12-15T12:00:00+02:00" },
        capabilities: [{ name: "deadline", primitive: "temporal", field: "dueAt" }],
      },
      {
        type: "submission",
        data: { status: "not_submitted" },
        capabilities: [{ name: "submission", primitive: "state", field: "status" }],
      },
    ],
    ...overrides,
  };
}

describe("performance optimizations regression suite", () => {
  it("SqliteD1Database caches statements, uses direct write metadata, and preserves batch/RETURNING semantics", async () => {
    const raw = new DatabaseSync(":memory:");
    raw.exec("CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE)");
    const prepareSpy = vi.spyOn(raw, "prepare");
    const db = wrapSqliteD1(raw);

    const inserts = Array.from({ length: 20 }, (_, i) => db.prepare("INSERT INTO t (name) VALUES (?)").bind(`row-${i}`));
    const batchResults = await db.batch(inserts);
    expect(batchResults).toHaveLength(20);
    expect(batchResults[0]!.meta.changes).toBe(1);
    expect(batchResults[19]!.meta.last_row_id).toBe(20);

    for (let i = 0; i < 10; i++) {
      const row = await db.prepare("SELECT id, name FROM t WHERE name = ?").bind(`row-${i}`).first<{ id: number; name: string }>();
      expect(row?.name).toBe(`row-${i}`);
    }

    const preparedSqls = prepareSpy.mock.calls.map(([sql]) => String(sql));
    expect(preparedSqls.some((sql) => /SELECT\s+changes\(\)/i.test(sql))).toBe(false);
    expect(preparedSqls.filter((sql) => sql === "INSERT INTO t (name) VALUES (?)")).toHaveLength(1);
    expect(preparedSqls.filter((sql) => sql === "SELECT id, name FROM t WHERE name = ?")).toHaveLength(1);

    const returning = await db.prepare("INSERT INTO t (name) VALUES (?) RETURNING id, name").bind("ret-row").all<{ id: number; name: string }>();
    expect(returning.results).toEqual([{ id: 21, name: "ret-row" }]);

    // CTE writes with RETURNING must be classified as writes (accurate meta + epoch bump).
    const epochBeforeCte = getTenantCache(db).dataEpoch;
    const cteReturning = await db
      .prepare("WITH seed AS (SELECT 'cte-row' AS n) INSERT INTO t (name) SELECT n FROM seed RETURNING id, name")
      .all<{ id: number; name: string }>();
    expect(cteReturning.results).toEqual([{ id: 22, name: "cte-row" }]);
    expect(cteReturning.meta.changes).toBe(1);
    expect(cteReturning.meta.changed_db).toBe(true);
    expect(getTenantCache(db).dataEpoch).toBeGreaterThan(epochBeforeCte);

    // Cross-request caching is only enabled for local single-process wrapSqliteD1 handles.
    expect(canCacheAcrossRequests(db)).toBe(true);
    expect(canCacheAcrossRequests({} as D1Database)).toBe(false);

    await expect(
      db.batch([
        db.prepare("INSERT INTO t (name) VALUES (?)").bind("atomic-ok"),
        db.prepare("INSERT INTO t (name) VALUES (?)").bind("row-0"),
      ]),
    ).rejects.toThrow();
    expect(await db.prepare("SELECT name FROM t WHERE name = ?").bind("atomic-ok").first()).toBeNull();
  });

  it("ControlStore uses async scrypt and range-bound deleteAccount KV cleanup without touching sibling tenants", async () => {
    const control = new ControlStore(new DatabaseSync(":memory:"), "s".repeat(40));
    const a = await control.createAccount("a@uni.edu", "correct-horse-1");
    const b = await control.createAccount("b@uni.edu", "correct-horse-2");

    expect((await control.verifyLogin("a@uni.edu", "correct-horse-1"))?.id).toBe(a.id);
    expect(await control.verifyLogin("a@uni.edu", "wrong-password")).toBeNull();
    expect(await control.verifyLogin("missing@uni.edu", "correct-horse-1")).toBeNull();

    const kv = control.kv();
    await kv.put(`grant:${a.id}:g1`, "secret-a");
    await kv.put(`token:${a.id}:t1`, "tok-a");
    await kv.put(`grant:${a.id}2:g1`, "sibling-prefix");
    await kv.put(`grant:${b.id}:g1`, "secret-b");

    control.deleteAccount(a.id);

    expect(await kv.get(`grant:${a.id}:g1`)).toBeNull();
    expect(await kv.get(`token:${a.id}:t1`)).toBeNull();
    expect(await kv.get(`grant:${a.id}2:g1`)).toBe("sibling-prefix");
    expect(await kv.get(`grant:${b.id}:g1`)).toBe("secret-b");
  });

  it("TenantManager enforces LRU eviction on file-backed tenants and preserves persisted state", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "unicorn-perf-tenants-"));
    try {
      const control = new ControlStore(new DatabaseSync(":memory:"), "s".repeat(40));
      const a = await control.createAccount("t1@uni.edu", "password-111");
      const b = await control.createAccount("t2@uni.edu", "password-222");
      const c = await control.createAccount("t3@uni.edu", "password-333");
      const manager = new TenantManager(
        DatabaseSync,
        control,
        { dataDir: dir, migrationsDir: MIGRATIONS_DIR, moodleBaseUrl: "https://learning.example", maxOpenTenants: 2 },
        control.kv(),
      );

      await manager.database(a.id).prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('k', '\"v1\"', '2026-12-06T00:00:00Z')").run();
      manager.database(b.id);
      manager.database(c.id);

      const row = await manager.database(a.id).prepare("SELECT value_json FROM settings WHERE key = 'k'").first<{ value_json: string }>();
      expect(row?.value_json).toBe('"v1"');
      manager.closeAll();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("migration 0019 backfills materialized columns, handles 0018->0019 CJK/multi-temporal/non-UTC upgrades, and preserves 0013 view semantics", async () => {
    const { raw, db } = openMigratedDb("0019_perf_indexes_and_fts.sql");
    const futureIso = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
    const futureOffsetIso = futureIso.replace(/\.\d+Z$/, "+00:00");
    raw.exec(`
      INSERT INTO items (source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at, course, bucket)
      VALUES
        ('campus-ed', 'thread:99', 'thread', 'Exam Preparation Guide', '2026-12-01T00:00:00Z', 'https://ed.example/99',
         'Submitted algorithm notes\r\n\tand 期末考试 instructions for dynamic programming.', '{}', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', 'FIT2004', 'course/FIT2004/general'),
        ('campus-ed', 'thread:ann', 'thread', 'Pinned Student Notice', '2026-12-02T00:00:00Z', NULL,
         'Announcement without staff author', '{"type":"announcement"}', '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z', 'FIT2004', 'course/FIT2004/general'),
        ('gmail', 'msg:pre-mention', 'email', 'Offering Mention', '2026-12-03T00:00:00Z', NULL,
         'Check FIT2004_S2_2026', '{}', '2026-12-03T00:00:00Z', '2026-12-03T00:00:00Z', NULL, NULL);
      INSERT INTO facets (source, item_id, type, data_json, capabilities_json)
      VALUES
        ('campus-ed', 'thread:99', 'a-empty-deadline', '{"dueAt":null}', '[{"name":"deadline","primitive":"temporal","field":"dueAt"}]'),
        ('campus-ed', 'thread:99', 'a-empty-state', '{"status":null}', '[{"name":"state","primitive":"state","field":"status"}]'),
        ('campus-ed', 'thread:99', 'deadline', '{"dueAt":"2026-12-20T11:00:00+02:00"}', '[{"name":"deadline","primitive":"temporal","field":"dueAt"}]'),
        ('campus-ed', 'thread:99', 'submission', '{"status":"submitted"}', '[{"name":"submission","primitive":"state","field":"status"}]'),
        ('campus-ed', 'thread:99', 'author', '{"authorRole":"instructor"}', '[]'),
        ('gmail', 'msg:pre-mention', 'course-mention', '{"codes":["FIT2004_S2_2026","fit 2004","COMP1511-T3-2025"]}', '[]');
    `);

    raw.exec(readFileSync(path.join(MIGRATIONS_DIR, "0019_perf_indexes_and_fts.sql"), "utf8"));

    // Dead changes.course column must NOT be added.
    const changeCols = (raw.prepare("PRAGMA table_info(changes)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(changeCols).not.toContain("course");

    const backfilled = await db
      .prepare("SELECT due_at, state, is_staff, snippet FROM items WHERE item_id = 'thread:99'")
      .first<{ due_at: string; state: string; is_staff: number; snippet: string }>();
    expect(backfilled).toEqual({
      due_at: "2026-12-20T09:00:00.000Z",
      state: "submitted",
      is_staff: 1,
      snippet: "Submitted algorithm notes   and 期末考试 instructions for dynamic programming.",
    });

    const mentionBackfilled = await db
      .prepare("SELECT mention_codes FROM items WHERE item_id = 'msg:pre-mention'")
      .first<{ mention_codes: string }>();
    expect(mentionBackfilled?.mention_codes).toBe("|FIT2004|COMP1511|");

    // v_items.staff matches original 0013 author-role semantics (0 for announcement without staff author).
    const vItem = await db.prepare("SELECT due_at, state, staff FROM v_items WHERE item_id = 'thread:99'").first<{ due_at: string; state: string; staff: number }>();
    expect(vItem).toEqual({ due_at: "2026-12-20T09:00:00.000Z", state: "submitted", staff: 1 });
    const vAnn = await db.prepare("SELECT staff FROM v_items WHERE item_id = 'thread:ann'").first<{ staff: number }>();
    expect(vAnn).toEqual({ staff: 0 });

    // Raw SQL insert with content_hash IS NULL still surfaces in v_upcoming and v_buckets.
    raw.exec(`
      INSERT INTO items (source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at, course, bucket)
      VALUES ('campus-moodle', 'raw:upcoming', 'assessment', 'Raw Upcoming', '${futureIso}', NULL, '', '{}', '${futureIso}', '${futureIso}', 'FIT2004', 'course/FIT2004/raw-upcoming');
      INSERT INTO facets (source, item_id, type, data_json, capabilities_json)
      VALUES ('campus-moodle', 'raw:upcoming', 'deadline', '{"dueAt":"${futureOffsetIso}"}', '[{"name":"deadline","primitive":"temporal","field":"dueAt"}]');
    `);
    const vUpcoming = await db.prepare("SELECT item_id, due_at FROM v_upcoming WHERE item_id = 'raw:upcoming'").first<{ item_id: string; due_at: string }>();
    expect(vUpcoming?.item_id).toBe("raw:upcoming");
    const vBucket = await db.prepare("SELECT bucket, next_due FROM v_buckets WHERE bucket = 'course/FIT2004/raw-upcoming'").first<{ bucket: string; next_due: string }>();
    expect(vBucket?.next_due).toBeTruthy();

    // Pre-existing CJK item (cjk_text = NULL after 0018->0019) is immediately recalled via FTS5 without LIKE fallback.
    const prepareSpy = vi.spyOn(db, "prepare");
    const doorRepo = new D1DoorRepository(db);
    const mcpRepo = new D1McpRepository(db);

    expect((await doorRepo.searchItems({ query: "期末考试", limit: 10 })).map((i) => i.itemId)).toContain("thread:99");
    expect(prepareSpy.mock.calls.some(([sql]) => String(sql).includes("i.title LIKE"))).toBe(false);
    expect((await doorRepo.searchItems({ query: "algor", limit: 10 })).map((i) => i.itemId)).toContain("thread:99");
    expect((await doorRepo.searchItems({ query: "submitting", limit: 10 })).map((i) => i.itemId)).toContain("thread:99");
    expect((await doorRepo.searchItems({ query: "FIT2004 prep", limit: 10 })).map((i) => i.itemId)).toContain("thread:99");
    expect((await mcpRepo.searchItems({ query: "algor", limit: 10 })).map((i) => i.id)).toContain("thread:99");
    expect((await mcpRepo.searchItems({ query: "期末考试", limit: 10 })).map((i) => i.id)).toContain("thread:99");

    // Unchanged re-ingest of a pre-existing item with content_hash = '' backfills content_hash & cjk_text with zero events.
    const store = new D1ItemStore(db);
    const kernel = new Kernel(store);
    const existingAnn = await store.find("campus-ed", "thread:ann");
    expect(existingAnn?.contentHash).toBe("");
    const reingest = await kernel.ingest([
      {
        source: existingAnn!.source,
        id: existingAnn!.id,
        kind: existingAnn!.kind,
        title: existingAnn!.title,
        timestamp: existingAnn!.timestamp,
        body: existingAnn!.body,
        raw: existingAnn!.raw,
        facets: existingAnn!.facets,
      },
    ]);
    expect(reingest.unchanged).toBe(1);
    expect(reingest.events).toHaveLength(0);
    const migratedHash = await db.prepare("SELECT content_hash, cjk_text FROM items WHERE item_id = 'thread:ann'").first<{ content_hash: string; cjk_text: string }>();
    expect(migratedHash?.content_hash).toMatch(/^[0-9a-f]{32}$/);
    expect(migratedHash?.cjk_text).toBe("");
  });

  it("D1McpRepository.listUpcoming evaluates each temporal binding accurately and buildFtsOrQuery falls back on 1-char CJK", async () => {
    expect(buildFtsOrQuery(["exam", "考"])).toBeNull();
    expect(buildFtsOrQuery(["exam", "期末"])).toBe('("exam"* OR (cjk_text : "期末"))');

    const { db } = openMigratedDb();
    const kernel = new Kernel(new D1ItemStore(db));
    const pastIso = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString();
    const soonIso = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    await kernel.ingest([
      {
        source: "campus-moodle",
        id: "quiz:multi-temporal",
        kind: "quiz",
        title: "Multi-window Quiz",
        timestamp: pastIso,
        raw: {},
        facets: [
          {
            type: "a-opens",
            data: { opensAt: pastIso },
            capabilities: [{ name: "opens", primitive: "temporal", field: "opensAt" }],
          },
          {
            type: "z-deadline",
            data: { dueAt: soonIso },
            capabilities: [{ name: "deadline", primitive: "temporal", field: "dueAt" }],
          },
        ],
      },
    ]);

    const mcpRepo = new D1McpRepository(db);
    const upcoming = await mcpRepo.listUpcoming({ days: 7, includeOverdue: false, limit: 10 });
    expect(upcoming).toEqual([
      expect.objectContaining({
        itemId: "quiz:multi-temporal",
        facetType: "z-deadline",
        capability: "deadline",
        dueAt: soonIso,
      }),
    ]);
  });

  it("Kernel.ingest uses findHashes fast-path for unchanged items and preserves diff/restore/materialized columns", async () => {
    const { db } = openMigratedDb();
    const store = new D1ItemStore(db);
    const findManySpy = vi.spyOn(store, "findMany");
    const commitBatchSpy = vi.spyOn(store, "commitBatch");
    const kernel = new Kernel(store);
    const items = Array.from({ length: 25 }, (_, i) => makeItem(i));

    const first = await kernel.ingest(items);
    expect(first.created).toBe(25);
    expect(first.events).toHaveLength(25);
    expect(commitBatchSpy).toHaveBeenCalledTimes(1);

    const row = await db.prepare("SELECT due_at, state, content_hash FROM items WHERE item_id = 'assessment:0'").first<{ due_at: string; state: string; content_hash: string }>();
    expect(row?.due_at).toBe("2026-12-15T10:00:00.000Z");
    expect(row?.state).toBe("not_submitted");
    expect(row?.content_hash).toMatch(/^[0-9a-f]{32}$/);

    findManySpy.mockClear();
    commitBatchSpy.mockClear();
    const second = await kernel.ingest(items);
    expect(second.unchanged).toBe(25);
    expect(second.updated).toBe(0);
    expect(second.events).toHaveLength(0);
    expect(findManySpy).not.toHaveBeenCalled();
    expect(commitBatchSpy).not.toHaveBeenCalled();

    const updatedItems = items.map((item, i) =>
      i === 0
        ? makeItem(0, {
            facets: [
              { type: "deadline", data: { dueAt: "2026-12-18T12:00:00Z" }, capabilities: [{ name: "deadline", primitive: "temporal", field: "dueAt" }] },
              { type: "submission", data: { status: "submitted" }, capabilities: [{ name: "submission", primitive: "state", field: "status" }] },
            ],
          })
        : item,
    );
    const third = await kernel.ingest(updatedItems);
    expect(third.unchanged).toBe(24);
    expect(third.updated).toBe(1);
    expect(third.events.map((e) => e.type).sort()).toEqual(["deadline.changed", "state.changed"]);
    const afterRow = await db.prepare("SELECT due_at, state FROM items WHERE item_id = 'assessment:0'").first<{ due_at: string; state: string }>();
    expect(afterRow).toEqual({ due_at: "2026-12-18T12:00:00.000Z", state: "submitted" });
  });

  it("indexes CJK bigrams in items_fts without LIKE fallback and eliminates course() json_each scan via mention_codes", async () => {
    const { db } = openMigratedDb();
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
      {
        source: "gmail",
        id: "msg:mention-1",
        kind: "email",
        title: "Lab partner for FIT2004 and MAT1830",
        timestamp: "2026-12-03T00:00:00.000Z",
        body: "Hi, want to pair on FIT2004?",
        raw: {},
        facets: [{ type: "course-mention", data: { codes: ["fit2004", "MAT1830"] }, capabilities: [] }],
      },
    ]);

    const cjkRow = await db.prepare("SELECT cjk_text FROM items WHERE item_id = 'thread:cjk-exact'").first<{ cjk_text: string }>();
    expect(cjkRow?.cjk_text).toContain("期中 中考 考试 试复 复习");

    const mentionRow = await db.prepare("SELECT mention_codes FROM items WHERE item_id = 'msg:mention-1'").first<{ mention_codes: string }>();
    expect(mentionRow?.mention_codes).toBe("|FIT2004|MAT1830|");

    const prepareSpy = vi.spyOn(db, "prepare");
    const doorRepo = new D1DoorRepository(db);

    const exactHits = await doorRepo.searchItems({ query: "期中考试", limit: 10 });
    expect(exactHits.map((item) => item.itemId)).toEqual(["thread:cjk-exact"]);
    expect(prepareSpy.mock.calls.some(([sql]) => String(sql).includes("i.title LIKE"))).toBe(false);

    const mixedHits = await doorRepo.searchItems({ query: "FIT2004 作业", limit: 10 });
    expect(mixedHits.map((item) => item.itemId)).toEqual(["thread:cjk-exact"]);

    const singleCharHits = await doorRepo.searchItems({ query: "考", limit: 10 });
    expect(singleCharHits.length).toBeGreaterThanOrEqual(2);

    prepareSpy.mockClear();
    const courseView = await doorRepo.course("FIT2004");
    expect(courseView.unlabeled.map((item) => item.itemId)).toContain("msg:mention-1");
    expect(prepareSpy.mock.calls.some(([sql]) => String(sql).includes("json_each"))).toBe(false);

    // labelItems with a CJK topic updates cjk_text so the topic is immediately FTS5-searchable.
    await doorRepo.labelItems(
      [{ source: "gmail", itemId: "msg:mention-1", bucket: "course/FIT2004/general", topic: "实验分组" }],
      "client",
    );
    prepareSpy.mockClear();
    const topicHits = await doorRepo.searchItems({ query: "实验分组", limit: 10 });
    expect(topicHits.map((item) => item.itemId)).toContain("msg:mention-1");
    expect(prepareSpy.mock.calls.some(([sql]) => String(sql).includes("i.title LIKE"))).toBe(false);
  });

  it("refreshes ALL materialized columns when promoting an empty content_hash row (rolling deploy safety)", async () => {
    const { db } = openMigratedDb();
    const store = new D1ItemStore(db);
    const kernel = new Kernel(store);
    const initial = makeItem(1, {
      body: "Fresh spec body after rolling deploy",
      facets: [
        { type: "deadline", data: { dueAt: "2026-12-20T09:00:00Z" }, capabilities: [{ name: "deadline", primitive: "temporal", field: "dueAt" }] },
        { type: "submission", data: { status: "submitted" }, capabilities: [{ name: "submission", primitive: "state", field: "status" }] },
        { type: "course-mention", data: { codes: ["FIT2004"] }, capabilities: [] },
      ],
    });
    await kernel.ingest([initial]);

    // Simulate a pre-0019 / rolling-deploy row whose facets & body match the new
    // ingest (so Kernel marks it backfillOnly) but whose materialized columns are stale.
    await db
      .prepare(
        `UPDATE items
         SET content_hash = '', due_at = '2026-01-01T00:00:00.000Z', state = 'stale',
             snippet = 'old snippet', mention_codes = NULL, is_staff = 0, cjk_text = NULL
         WHERE source = ? AND item_id = ?`,
      )
      .bind(initial.source, initial.id)
      .run();

    await kernel.ingest([initial]);

    const promoted = await db
      .prepare("SELECT due_at, state, snippet, mention_codes, content_hash, cjk_text FROM items WHERE source = ? AND item_id = ?")
      .bind(initial.source, initial.id)
      .first<{ due_at: string; state: string; snippet: string; mention_codes: string; content_hash: string; cjk_text: string }>();
    expect(promoted?.due_at).toBe("2026-12-20T09:00:00.000Z");
    expect(promoted?.state).toBe("submitted");
    expect(promoted?.snippet).toBe("Fresh spec body after rolling deploy");
    expect(promoted?.mention_codes).toBe("|FIT2004|");
    expect(promoted?.content_hash).toMatch(/^[0-9a-f]{32}$/);
    expect(promoted?.cjk_text).toBe("");
  });

  it("never evicts an actively leased tenant SQLite handle under LRU pressure", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "unicorn-tenant-lease-"));
    try {
      const controlDb = new DatabaseSync(path.join(dir, "control.sqlite"));
      const control = new ControlStore(controlDb, "a".repeat(64));
      const a1 = await control.createAccount("t1@example.com", "pw-12345678");
      const a2 = await control.createAccount("t2@example.com", "pw-12345678");
      const a3 = await control.createAccount("t3@example.com", "pw-12345678");
      const tenants = new TenantManager(
        DatabaseSync,
        control,
        { dataDir: dir, migrationsDir: MIGRATIONS_DIR, moodleBaseUrl: "https://m.example", maxOpenTenants: 2 },
        {} as KVNamespace,
      );

      // Acquire a1 (simulates in-flight sync or MCP request)
      const lease1 = tenants.acquire(a1.id);
      // Open a2 and a3 — exceeds maxOpenTenants=2; a2 is idle so it may be evicted,
      // but leased a1 MUST stay open and usable!
      await tenants.database(a2.id).prepare("SELECT 1").first();
      await tenants.database(a3.id).prepare("SELECT 1").first();

      const stillWorks = await lease1.env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
      expect(stillWorks?.ok).toBe(1);

      // Releasing lease1 triggers idle eviction cleanly without errors
      lease1.release();
      tenants.closeAll();
      controlDb.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses conditional CAS updates during CJK backfill so concurrent edits are never overwritten", async () => {
    const { db } = openMigratedDb();
    const store = new D1ItemStore(db);
    const kernel = new Kernel(store);
    await kernel.ingest([
      {
        source: "campus-ed",
        id: "thread:race",
        kind: "thread",
        title: "旧标题",
        body: "旧正文",
        timestamp: "2026-12-01T00:00:00.000Z",
        raw: {},
        facets: [],
      },
    ]);
    await db.prepare("UPDATE items SET cjk_text = NULL WHERE item_id = 'thread:race'").run();

    // Intercept batch() to simulate a concurrent ingest updating the row right
    // after ensureCjkBackfilled's SELECT and before its conditional UPDATE runs.
    const origBatch = db.batch.bind(db);
    let injected = false;
    const batchSpy = vi.spyOn(db, "batch").mockImplementation(async (stmts) => {
      if (!injected) {
        injected = true;
        await db
          .prepare("UPDATE items SET title = '新标题', body = '期末考试', cjk_text = '新标 标题 期末 末考 考试' WHERE item_id = 'thread:race'")
          .run();
      }
      return origBatch(stmts);
    });

    const doorRepo = new D1DoorRepository(db);
    const hits = await doorRepo.searchItems({ query: "期末考试", limit: 10 });
    batchSpy.mockRestore();

    expect(hits.map((h) => h.itemId)).toContain("thread:race");
    const row = await db.prepare("SELECT cjk_text FROM items WHERE item_id = 'thread:race'").first<{ cjk_text: string }>();
    expect(row?.cjk_text).toBe("新标 标题 期末 末考 考试");
  });

  it("detects CTE writes with column lists and [NOT] MATERIALIZED and bumps Hosted epochs across first/all/raw/run", async () => {
    const { db } = openMigratedDb();
    const beforeRun = getTenantCache(db).dataEpoch;
    await db
      .prepare(
        `WITH src(k, v) AS NOT MATERIALIZED (SELECT 'cte_run', '{"ok":true}')
         INSERT INTO settings (key, value_json, updated_at)
         SELECT k, v, '2026-12-01T00:00:00Z' FROM src
         RETURNING key`,
      )
      .first();
    expect(getTenantCache(db).dataEpoch).toBeGreaterThan(beforeRun);

    const beforeAll = getTenantCache(db).dataEpoch;
    await db
      .prepare(
        `WITH src(k, v) AS MATERIALIZED (SELECT 'cte_all', '{"ok":true}')
         INSERT INTO settings (key, value_json, updated_at)
         SELECT k, v, '2026-12-01T00:00:00Z' FROM src
         RETURNING key`,
      )
      .all();
    expect(getTenantCache(db).dataEpoch).toBeGreaterThan(beforeAll);

    const beforeRaw = getTenantCache(db).dataEpoch;
    await db
      .prepare(
        `WITH src(k, v) AS (SELECT 'cte_raw', '{"ok":true}')
         UPDATE settings SET value_json = (SELECT v FROM src) WHERE key = 'cte_all'
         RETURNING key`,
      )
      .raw();
    expect(getTenantCache(db).dataEpoch).toBeGreaterThan(beforeRaw);
  });

  it("preserves original SQLite scalar types on items.state and v_items.state while stringifying in MCP summaries", async () => {
    const { db } = openMigratedDb();
    const kernel = new Kernel(new D1ItemStore(db));
    await kernel.ingest([
      makeItem(77, {
        facets: [
          { type: "grade", data: { score: 91 }, capabilities: [{ name: "has-grade", primitive: "state", field: "score" }] },
        ],
      }),
    ]);

    const viewRow = await db
      .prepare("SELECT state, typeof(state) AS state_type FROM v_items WHERE item_id = 'assessment:77'")
      .first<{ state: number; state_type: string }>();
    expect(viewRow).toEqual({ state: 91, state_type: "integer" });

    // Door MCP summary projection still exposes state as string
    const items = await new D1DoorRepository(db).searchItems({ query: "Algorithms Assignment 77", limit: 5 });
    expect(items[0]!.state).toBe("91");
  });

  it("finds CJK matches past the 2,000-bigram cap in both Door and Admin search even when a shorter doc hits FTS", async () => {
    const { db } = openMigratedDb();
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

    const doorHits = await new D1DoorRepository(db).searchItems({ query: "期中考试", limit: 10 });
    expect(doorHits.map((i) => i.itemId)).toEqual(expect.arrayContaining(["thread:short-cjk", "thread:long-cjk-tail"]));

    const adminHits = await new D1McpRepository(db).searchItems({ query: "期中考试", limit: 10 });
    expect(adminHits.map((i) => i.id)).toEqual(expect.arrayContaining(["thread:short-cjk", "thread:long-cjk-tail"]));
  });

  // --- Round-2 pre-merge review regression tests (PR #9 findings #1-#5) ---

  it("backfillOnly uses CAS predicate so a paused legacy ingest cannot overwrite newer metadata", async () => {
    const { db } = openMigratedDb();
    const store = new D1ItemStore(db);
    const kernel = new Kernel(store);
    const baseItem = makeItem(501, {
      title: "Original Assignment",
      body: "Original spec.",
      facets: [
        { type: "deadline", data: { dueAt: "2026-12-05T10:00:00.000Z" }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
      ],
    });
    await kernel.ingest([baseItem]);
    // Simulate legacy pre-0019 row (empty content_hash)
    await db
      .prepare("UPDATE items SET content_hash = '', due_at = NULL, snippet = NULL WHERE item_id = 'assessment:501'")
      .run();

    // Pause a legacy backfill ingest right after reading the legacy row, while a newer ingest updates the row
    let resumeBackfill!: () => void;
    const backfillPaused = new Promise<void>((resolve) => {
      const origCommitBatch = store.commitBatch.bind(store);
      let intercepted = false;
      vi.spyOn(store, "commitBatch").mockImplementation(async (mutations) => {
        if (!intercepted && mutations.some((m) => m.backfillOnly)) {
          intercepted = true;
          resolve();
          await new Promise<void>((r) => {
            resumeBackfill = r;
          });
        }
        return origCommitBatch(mutations);
      });
    });

    const staleBackfillPromise = kernel.ingest([baseItem]);
    await backfillPaused;

    // Concurrent newer ingest updates the same item's deadline and title
    const freshKernel = new Kernel(new D1ItemStore(db), () => new Date("2026-12-06T00:00:00.000Z"));
    await freshKernel.ingest([
      makeItem(501, {
        title: "Updated Assignment",
        body: "Updated spec with extension.",
        facets: [
          { type: "deadline", data: { dueAt: "2026-12-12T10:00:00.000Z" }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
        ],
      }),
    ]);

    // Resume the stale backfill — CAS must skip overwriting the newer row!
    resumeBackfill();
    await staleBackfillPromise;

    const row = await db
      .prepare("SELECT title, due_at, snippet FROM items WHERE item_id = 'assessment:501'")
      .first<{ title: string; due_at: string; snippet: string }>();
    expect(row).toEqual({
      title: "Updated Assignment",
      due_at: "2026-12-12T10:00:00.000Z",
      snippet: "Updated spec with extension.",
    });
  });

  it("TenantManager.closeAll unlinks pendingDestroy tenant SQLite files during shutdown", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "unicorn-tenant-destroy-"));
    try {
      const controlDb = new DatabaseSync(path.join(dir, "control.sqlite"));
      const control = new ControlStore(controlDb, "a".repeat(64));
      const account = await control.createAccount("destroy-me@example.com", "strong-password-123");
      const mgr = new TenantManager(
        DatabaseSync,
        control,
        { dataDir: dir, migrationsDir: MIGRATIONS_DIR, moodleBaseUrl: "https://moodle.example", maxOpenTenants: 4 },
        {} as KVNamespace,
      );

      const lease = mgr.acquire(account.id);
      const sqlitePath = path.join(dir, "tenants", `${account.id}.sqlite`);
      expect(existsSync(sqlitePath)).toBe(true);

      // Destroy requested while a request/sync lease is still in flight -> deferred via pendingDestroy
      mgr.destroy(account.id);
      expect(existsSync(sqlitePath)).toBe(true);

      // Process shutdown calls closeAll() before the lease finishes -> must close AND unlink files
      mgr.closeAll();
      expect(existsSync(sqlitePath)).toBe(false);
      expect(existsSync(`${sqlitePath}-wal`)).toBe(false);
      expect(existsSync(`${sqlitePath}-shm`)).toBe(false);

      // Late lease release after closeAll() is a safe no-op (must not throw)
      expect(() => lease.release()).not.toThrow();
      controlDb.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("concurrent ingests of the same new item with facets never fail PK constraint or roll back unrelated items", async () => {
    const { db } = openMigratedDb();
    const storeA = new D1ItemStore(db);
    const storeB = new D1ItemStore(db);
    const kernelA = new Kernel(storeA);
    const kernelB = new Kernel(storeB);

    const sharedNew = makeItem(601, { title: "Shared New Item" });
    const unrelatedB = makeItem(602, { title: "Unrelated Item B" });

    // Interleave: both A and B read findHashes() while sharedNew does not yet exist,
    // then A commits first, and B commits [sharedNew, unrelatedB] second!
    let releaseB!: () => void;
    const bPaused = new Promise<void>((resolve) => {
      const origCommit = storeB.commitBatch.bind(storeB);
      vi.spyOn(storeB, "commitBatch").mockImplementation(async (mutations) => {
        resolve();
        await new Promise<void>((r) => {
          releaseB = r;
        });
        return origCommit(mutations);
      });
    });

    const pB = kernelB.ingest([sharedNew, unrelatedB]);
    await bPaused;

    await kernelA.ingest([sharedNew]);
    releaseB();
    await expect(pB).resolves.toMatchObject({ created: 2 });

    const rows = await db
      .prepare("SELECT item_id FROM items WHERE item_id IN ('assessment:601', 'assessment:602') ORDER BY item_id")
      .all<{ item_id: string }>();
    expect(rows.results.map((r) => r.item_id)).toEqual(["assessment:601", "assessment:602"]);
  });

  it("CJK overflow search matches topic in both Door and Admin repositories", async () => {
    const { db } = openMigratedDb();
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

    const doorHits = await new D1DoorRepository(db).searchItems({ query: "特别加分", limit: 10 });
    expect(doorHits.map((i) => i.itemId)).toEqual(expect.arrayContaining(["thread:short-topic", "thread:overflow-topic"]));

    const adminHits = await new D1McpRepository(db).searchItems({ query: "特别加分", limit: 10 });
    expect(adminHits.map((i) => i.id)).toEqual(expect.arrayContaining(["thread:short-topic", "thread:overflow-topic"]));
  });

  it("binds and reads exact signed int64 integers including 2^53 (9007199254740992) as SQLite integer without throwing", async () => {
    const { db } = openMigratedDb();
    const kernel = new Kernel(new D1ItemStore(db));
    const twoTo53 = 9007199254740992;
    await kernel.ingest([
      makeItem(78, {
        facets: [
          { type: "grade", data: { score: twoTo53 }, capabilities: [{ name: "has-grade", primitive: "state", field: "score" }] },
        ],
      }),
    ]);

    const viewRow = await db
      .prepare("SELECT state, typeof(state) AS state_type FROM v_items WHERE item_id = 'assessment:78'")
      .first<{ state: number; state_type: string }>();
    expect(viewRow).toEqual({ state: twoTo53, state_type: "integer" });

    // Boundary check: -2^63 binds as integer, +2^63 stays real (no RangeError)
    const minInt64 = -9223372036854775808;
    const overMaxInt64 = 9223372036854775808;
    const boundary = await db
      .prepare("SELECT ? AS lo, typeof(?) AS lo_type, ? AS hi, typeof(?) AS hi_type")
      .bind(minInt64, minInt64, overMaxInt64, overMaxInt64)
      .first<{ lo: number; lo_type: string; hi: number; hi_type: string }>();
    expect(boundary).toEqual({ lo: minInt64, lo_type: "integer", hi: overMaxInt64, hi_type: "real" });
  });

  // --- Round-3 pre-merge review regression tests (PR #9 items #1-#3) ---

  it("rewrites facets atomically on item updates so concurrent ingests never leave contradictory items.state vs facets", async () => {
    const { db } = openMigratedDb();
    const storeA = new D1ItemStore(db);
    const storeB = new D1ItemStore(db);
    const kernelA = new Kernel(storeA);
    const kernelB = new Kernel(storeB);

    const initial = makeItem(701, {
      title: "Project v1",
      facets: [
        { type: "submission", data: { status: "pending" }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
      ],
    });
    await kernelA.ingest([initial]);

    // Ingest B reads initial (status=pending), changes ONLY title (facets unchanged vs initial), and pauses before commitBatch.
    let releaseB!: () => void;
    const bPaused = new Promise<void>((resolve) => {
      const origCommit = storeB.commitBatch.bind(storeB);
      vi.spyOn(storeB, "commitBatch").mockImplementation(async (mutations) => {
        resolve();
        await new Promise<void>((r) => {
          releaseB = r;
        });
        return origCommit(mutations);
      });
    });

    const pB = kernelB.ingest([{ ...initial, title: "Project v2" }]);
    await bPaused;

    // Meanwhile Ingest A updates submission status to "submitted".
    await kernelA.ingest([
      {
        ...initial,
        facets: [
          { type: "submission", data: { status: "submitted" }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
        ],
      },
    ]);

    releaseB();
    await pB;

    const itemRow = await db.prepare("SELECT state FROM items WHERE item_id = 'assessment:701'").first<{ state: string }>();
    const facetRow = await db
      .prepare("SELECT json_extract(data_json, '$.status') AS status FROM facets WHERE item_id = 'assessment:701' AND type = 'submission'")
      .first<{ status: string }>();
    expect(itemRow?.state).toBe(facetRow?.status);
  });

  it("preserves precision on non-IEEE-exact int64 reads and supports INSERT ... RETURNING at INT64_MAX", async () => {
    const { db } = openMigratedDb();
    await db.exec("CREATE TABLE int64_test (id INTEGER PRIMARY KEY, val INTEGER)");

    const int64Max = 9223372036854775807n;
    const unsafeInt = 9007199254740993n; // 2^53 + 1: NOT exact in IEEE-754 double

    const inserted = await db
      .prepare("INSERT INTO int64_test (id, val) VALUES (?, ?) RETURNING id, val")
      .bind(int64Max, unsafeInt)
      .run();
    expect(inserted.results).toEqual([{ id: int64Max, val: unsafeInt }]);
    expect(inserted.meta.last_row_id).toBe(int64Max);

    const readBack = await db.prepare("SELECT id, val FROM int64_test WHERE id = ?").bind(int64Max).first<{ id: bigint; val: bigint }>();
    expect(readBack).toEqual({ id: int64Max, val: unsafeInt });

    // Following an INT64_MAX insert (leaving connection last_insert_rowid() = INT64_MAX),
    // db.batch() BEGIN/COMMIT/ROLLBACK must also have setReadBigInts(true) and never throw.
    const batchOk = await db.batch([
      db.prepare("INSERT INTO int64_test (id, val) VALUES (?, ?)").bind(1, 100),
      db.prepare("SELECT id, val FROM int64_test WHERE id = ?").bind(int64Max),
    ]);
    expect(batchOk[1]!.results).toEqual([{ id: int64Max, val: unsafeInt }]);

    // Failed batch after INT64_MAX rolls back cleanly without throwing ERR_OUT_OF_RANGE on ROLLBACK.
    await expect(
      db.batch([
        db.prepare("INSERT INTO int64_test (id, val) VALUES (?, ?)").bind(2, 200),
        db.prepare("INSERT INTO int64_test (id, val) VALUES (?, ?)").bind(int64Max, 300), // PK conflict
      ]),
    ).rejects.toThrow(/UNIQUE|PRIMARY KEY/i);
    const rolledBack = await db.prepare("SELECT id FROM int64_test WHERE id = 2").first();
    expect(rolledBack).toBeNull();
  });

  it("Door upcoming() surfaces deadlines when an item carries multiple temporal facets (e.g. opensAt + dueAt)", async () => {
    const { db } = openMigratedDb();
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

    const items = await new D1DoorRepository(db).upcoming({
      days: 14,
      includeOverdue: false,
      now: new Date("2026-01-05T00:00:00.000Z"),
    });
    expect(items.map((i) => ({ id: i.itemId, dueAt: i.dueAt }))).toEqual([
      { id: "quiz:multi-1", dueAt: "2026-01-10T12:00:00.000Z" },
      { id: "quiz:multi-2", dueAt: "2026-01-12T12:00:00.000Z" },
    ]);
  });

  // --- Round-6 pre-merge review regression test (PR #9 item #1) ---

  it("loadDigestSections includes secondary temporal facet events (opensAt + dueAt) in dueSoon", async () => {
    const { db } = openMigratedDb();
    const kernel = new Kernel(new D1ItemStore(db));
    await kernel.ingest([
      {
        source: "campus-moodle",
        id: "quiz:schedule-1",
        kind: "quiz",
        title: "Quiz",
        url: "https://learning.example/quiz/1",
        timestamp: "2026-09-01T00:00:00.000Z",
        raw: {},
        facets: [
          {
            type: "schedule",
            data: { opensAt: "2026-09-03T00:00:00.000Z", dueAt: "2026-09-20T00:00:00.000Z" },
            capabilities: [
              { name: "opens", primitive: "temporal", field: "opensAt" },
              { name: "due", primitive: "temporal", field: "dueAt" },
            ],
          },
        ],
      },
      {
        source: "campus-moodle",
        id: "assessment:due-4",
        kind: "assessment",
        title: "Lab 4",
        url: "https://learning.example/lab/4",
        timestamp: "2026-09-01T00:00:00.000Z",
        raw: {},
        facets: [
          {
            type: "deadline",
            data: { dueAt: "2026-09-04T12:00:00.000Z" },
            capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }],
          },
        ],
      },
    ]);

    const sections = await loadDigestSections(db, "2026-09-01T00:00:00.000Z", new Date("2026-09-02T00:00:00.000Z"));
    expect(sections.dueSoon).toEqual([
      { title: "Quiz", url: "https://learning.example/quiz/1", dueAt: "2026-09-03T00:00:00.000Z" },
      { title: "Lab 4", url: "https://learning.example/lab/4", dueAt: "2026-09-04T12:00:00.000Z" },
    ]);

    // Round-7 item #1: Offset-less ISO timestamps (e.g. "2026-09-02T01:00:00") must be normalized
    // as UTC matching SQLite julianday(), regardless of host TZ (e.g. TZ=Australia/Melbourne).
    expect(normalizeIsoTimestamp("2026-09-02T01:00:00")).toBe("2026-09-02T01:00:00.000Z");
    expect(normalizeIsoTimestamp("2026-09-02 01:00:00")).toBe("2026-09-02T01:00:00.000Z");
    expect(normalizeIsoTimestamp("2026-09-02")).toBe("2026-09-02T00:00:00.000Z");
    expect(normalizeIsoTimestamp("2026-09-02T11:00:00+10:00")).toBe("2026-09-02T01:00:00.000Z");

    await kernel.ingest([
      {
        source: "campus-moodle",
        id: "assessment:offsetless",
        kind: "assessment",
        title: "Offsetless Deadline",
        url: "https://learning.example/offsetless",
        timestamp: "2026-09-01T00:00:00.000Z",
        raw: {},
        facets: [
          {
            type: "deadline",
            data: { dueAt: "2026-09-02T01:00:00" },
            capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }],
          },
        ],
      },
    ]);
    const withOffsetless = await loadDigestSections(db, "2026-09-01T00:00:00.000Z", new Date("2026-09-02T00:00:00.000Z"));
    expect(withOffsetless.dueSoon[0]).toEqual({
      title: "Offsetless Deadline",
      url: "https://learning.example/offsetless",
      dueAt: "2026-09-02T01:00:00.000Z",
    });
  });

  it("D1BriefStore.countUnread/markAllRead, D1SourceCredentialStore cache, and D1UserToolStore cache invalidate cleanly", async () => {
    const { db } = openMigratedDb();
    const briefs = new D1BriefStore(db);
    await briefs.insert({ id: "b1", kind: "digest", subject: "s1", title: "B1", body: "Body 1", createdAt: "2026-12-06T00:00:00Z" });
    await briefs.insert({ id: "b2", kind: "digest", subject: "s2", title: "B2", body: "Body 2", createdAt: "2026-12-06T01:00:00Z" });
    expect(await briefs.countUnread()).toBe(2);
    expect(await briefs.markAllRead()).toBe(2);
    expect(await briefs.countUnread()).toBe(0);

    const creds = new D1SourceCredentialStore(db, "secret-token-for-encryption-test");
    await creds.save("ed", { token: "ed-tok-1" });
    const firstAll = await creds.getAll();
    expect(firstAll.get("ed")).toEqual({ status: "ok", fields: { token: "ed-tok-1" } });
    const firstRead = await creds.get("ed");
    expect(firstRead.status === "ok" && firstRead.fields.token).toBe("ed-tok-1");
    await creds.save("ed", { token: "ed-tok-2" });
    const secondAll = await creds.getAll();
    expect(secondAll.get("ed")).toEqual({ status: "ok", fields: { token: "ed-tok-2" } });
    const secondRead = await creds.get("ed");
    expect(secondRead.status === "ok" && secondRead.fields.token).toBe("ed-tok-2");
    await creds.delete("ed");
    expect((await creds.get("ed")).status).toBe("none");
    expect((await creds.getAll()).get("ed")?.status).toBe("none");

    const tools = new D1UserToolStore(db);
    expect(await tools.list()).toEqual([]);
    await tools.define({
      name: "upcoming_count",
      description: "Count upcoming items",
      inputSchema: {},
      sql: "SELECT COUNT(*) AS n FROM v_upcoming",
    });
    expect((await tools.list()).map((t) => t.name)).toEqual(["upcoming_count"]);
    await tools.delete("upcoming_count");
    expect(await tools.list()).toEqual([]);
  });

  it("CanvasPlugin falls back to per-course announcements when a batched multi-course request returns 403 or 404", async () => {
    for (const batchErrorStatus of [403, 404] as const) {
      const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const fetcher = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.includes("/api/v1/courses?")) {
          return Response.json([
            { id: 100, name: "Healthy Course", course_code: "FIT2004", workflow_state: "available" },
            { id: 200, name: "Restricted Course", course_code: "FIT3175", workflow_state: "available" },
          ]);
        }
        if (url.includes("/api/v1/announcements?")) {
          const parsed = new URL(url);
          const contexts = parsed.searchParams.getAll("context_codes[]");
          if (contexts.length > 1) {
            return new Response("Denied", { status: batchErrorStatus });
          }
          if (contexts[0] === "course_200") {
            return new Response("Denied", { status: batchErrorStatus });
          }
          return Response.json([
            {
              id: 501,
              context_code: "course_100",
              title: "Week 5 Update",
              message: "<p>See Moodle</p>",
              posted_at: "2026-12-01T00:00:00Z",
              author: { id: 7 },
            },
          ]);
        }
        return Response.json([]);
      });

      const plugin = new CanvasPlugin({ baseUrl: "https://canvas.example", token: "tok", fetch: fetcher });
      const items = await plugin.pull();
      expect(items.map((item) => item.id)).toContain("announcement:501");
      consoleErrorSpy.mockRestore();
    }
  });

  it("CanvasPlugin enforces a global 4-request concurrency cap and retries/fails loudly on rate-limit 403/429 instead of dropping tabs", async () => {
    // 1. Verify total in-flight HTTP requests across courses + announcements + assignments + discussions NEVER exceed 4
    let inFlight = 0;
    let peakInFlight = 0;
    let throttledAttempts = 0;
    const courses = Array.from({ length: 6 }, (_, i) => ({
      id: 100 + i,
      name: `Course ${i}`,
      course_code: `FIT200${i}`,
      workflow_state: "available",
    }));
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 10));
        const url = String(input);
        if (url.includes("/api/v1/courses?")) {
          return Response.json(courses);
        }
        // Transient Canvas rate-limit 403 on course 100 assignments -> must retry and succeed!
        if (url.includes("/courses/100/assignments")) {
          throttledAttempts += 1;
          if (throttledAttempts === 1) {
            return new Response("403 Forbidden (Rate Limit Exceeded)", {
              status: 403,
              headers: { "x-rate-limit-remaining": "0" },
            });
          }
          return Response.json([{ id: 901, name: "Recovered Assignment", updated_at: "2026-12-01T00:00:00Z" }]);
        }
        return Response.json([]);
      } finally {
        inFlight -= 1;
      }
    });

    const plugin = new CanvasPlugin({ baseUrl: "https://canvas.example", token: "tok", fetch: fetcher, retryDelayMs: 0 });
    const items = await plugin.pull();
    expect(peakInFlight).toBeLessThanOrEqual(4);
    expect(throttledAttempts).toBe(2);
    expect(items.map((item) => item.id)).toContain("assignment:901");

    // 2. Persistent rate-limit 403 (retries exhausted) MUST fail the pull loudly, NEVER silently return []!
    const exhaustedFetcher = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/api/v1/courses?")) {
        return Response.json([{ id: 100, name: "Course", course_code: "FIT2004", workflow_state: "available" }]);
      }
      if (url.includes("/courses/100/assignments")) {
        return new Response("Rate Limit Exceeded", { status: 403, headers: { "x-rate-limit-remaining": "0" } });
      }
      return Response.json([]);
    });
    const exhaustedPlugin = new CanvasPlugin({ baseUrl: "https://canvas.example", token: "tok", fetch: exhaustedFetcher, retryDelayMs: 0 });
    await expect(exhaustedPlugin.pull()).rejects.toThrow(/rate limit exceeded/i);
  });

  // --- Round-2 pre-merge review regression tests (PR #10 findings #6-#9) ---

  it("RequestLimiter transfers permits directly to queued waiters so synchronous arrivals cannot exceed maxConcurrent", async () => {
    const limiter = new RequestLimiter(4);
    let inFlight = 0;
    let peak = 0;
    const resolvers: Array<() => void> = [];

    const startTask = () =>
      limiter.run(async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise<void>((resolve) => resolvers.push(resolve));
        inFlight -= 1;
      });

    // Start 4 active + 1 queued waiter
    const tasks = [startTask(), startTask(), startTask(), startTask(), startTask()];
    expect(inFlight).toBe(4);
    expect(resolvers).toHaveLength(4);

    // Release slot 0; enqueue task #6 in tasks[0].then() — the exact microtask window
    // after finally() wakes waiter #5 and before waiter #5's async body resumes!
    const raceArrival = tasks[0]!.then(() => {
      tasks.push(startTask());
    });
    resolvers[0]!();
    await raceArrival;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(resolvers).toHaveLength(5);
    expect(inFlight).toBe(4);
    expect(peak).toBe(4);

    // Release another slot so task #6 runs, then drain the rest.
    resolvers[1]!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(resolvers).toHaveLength(6);
    for (const r of resolvers.slice(2)) r();
    await Promise.all(tasks);
    expect(peak).toBe(4);
  });

  it("CanvasPlugin tolerates non-rate-limited 404 disabled tabs without aborting the pull", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/api/v1/courses?")) {
        return Response.json([
          { id: 100, name: "Healthy", course_code: "FIT2004", workflow_state: "available" },
          { id: 200, name: "No Discussions", course_code: "FIT3175", workflow_state: "available" },
        ]);
      }
      if (url.includes("/courses/200/discussion_topics")) {
        return new Response("Not Found", { status: 404 });
      }
      if (url.includes("/courses/100/assignments")) {
        return Response.json([{ id: 301, name: "Assignment 1", updated_at: "2026-12-01T00:00:00Z" }]);
      }
      return Response.json([]);
    });

    const plugin = new CanvasPlugin({ baseUrl: "https://canvas.example", token: "tok", fetch: fetcher });
    const items = await plugin.pull();
    expect(items.map((i) => i.id)).toContain("assignment:301");
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('"event":"canvas_tab_disabled"'));
    consoleErrorSpy.mockRestore();
  });

  it("classifies throttled Canvas 403 as rate_limited instead of unauthorized / bad credential", async () => {
    const throttledFetcher = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/api/v1/courses?")) {
        return Response.json([{ id: 100, name: "Course", course_code: "FIT2004", workflow_state: "available" }]);
      }
      if (url.includes("/courses/100/assignments")) {
        return new Response("Rate Limit Exceeded", { status: 403, headers: { "x-rate-limit-remaining": "0" } });
      }
      return Response.json([]);
    });
    const plugin = new CanvasPlugin({ baseUrl: "https://canvas.example", token: "tok", fetch: throttledFetcher, retryDelayMs: 0 });

    let caught: unknown;
    try {
      await plugin.pull();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(syncErrorCode(caught)).toBe("rate_limited");
    expect(describeSourceError("canvas", `pull:${syncErrorCode(caught)}`)).toMatch(/rate-limited/i);
    expect(describeSourceError("canvas", `pull:${syncErrorCode(caught)}`)).not.toMatch(/replace it/i);
    expect(describeSourceError("canvas", (caught as Error).message)).toMatch(/rate-limited/i);
    expect(describeSourceError("canvas", (caught as Error).message)).not.toMatch(/replace it/i);
  });

  it("falls back to per-course announcements when batched announcements hit the shared page cap so no course is omitted", async () => {
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes("/api/v1/courses?")) {
        return Response.json([
          { id: 100, name: "Noisy Course", course_code: "FIT2004", workflow_state: "available" },
          { id: 200, name: "Quiet Course", course_code: "FIT3175", workflow_state: "available" },
        ]);
      }
      if (url.includes("/api/v1/announcements?")) {
        const parsed = new URL(url);
        const contexts = parsed.searchParams.getAll("context_codes[]");
        const page = Number(parsed.searchParams.get("page") ?? "1");
        if (contexts.length > 1) {
          // Batched response: noisy course 100 fills 2 full pages AND has a page=3 Link (truncation!)
          const nextLink = `<https://canvas.example/api/v1/announcements?context_codes[]=course_100&context_codes[]=course_200&page=${page + 1}>; rel="next"`;
          return Response.json(
            [{ id: 1000 + page, context_code: "course_100", title: `Noisy #${page}`, message: "<p>spam</p>", posted_at: "2026-12-01T00:00:00Z", author: { id: 1 } }],
            { headers: { Link: nextLink } },
          );
        }
        if (contexts[0] === "course_100") {
          return Response.json([
            { id: 1001, context_code: "course_100", title: "Noisy #1", message: "<p>spam</p>", posted_at: "2026-12-01T00:00:00Z", author: { id: 1 } },
          ]);
        }
        if (contexts[0] === "course_200") {
          return Response.json([
            { id: 2001, context_code: "course_200", title: "Quiet Course Exam Update", message: "<p>Important</p>", posted_at: "2026-11-15T00:00:00Z", author: { id: 2 } },
          ]);
        }
      }
      return Response.json([]);
    });

    const plugin = new CanvasPlugin({ baseUrl: "https://canvas.example", token: "tok", fetch: fetcher });
    const items = await plugin.pull();
    expect(items.map((i) => i.id)).toEqual(expect.arrayContaining(["announcement:1001", "announcement:2001"]));
  });

  // --- Round-3 pre-merge review regression test (PR #10 item #4) ---

  it("runCycle triggers relabeling when a labeled assessment is archived even with zero creates/updates", async () => {
    const { db } = openMigratedDb();
    const kernel = new Kernel(new D1ItemStore(db));
    await kernel.ingest([
      {
        source: "campus-moodle",
        id: "course:fit2004",
        kind: "course",
        title: "FIT2004",
        timestamp: "2026-08-01T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S2 2026", status: "active" }, capabilities: [] }],
      },
      {
        source: "campus-ed",
        id: "course:ed-fit2004",
        kind: "course",
        title: "FIT2004",
        timestamp: "2026-08-01T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S2 2026", status: "active" }, capabilities: [] }],
      },
      {
        source: "campus-moodle",
        id: "assessment:project",
        kind: "assessment",
        title: "Project",
        timestamp: "2026-08-05T00:00:00.000Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        ],
      },
      {
        source: "campus-ed",
        id: "thread:proj-q",
        kind: "thread",
        title: "Project question",
        timestamp: "2026-09-01T00:00:00.000Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:ed-fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "discussion-category", data: { category: "Project" }, capabilities: [] },
        ],
      },
    ]);
    await labelStructure(db);
    const before = await db.prepare("SELECT bucket FROM items WHERE item_id = 'thread:proj-q'").first<{ bucket: string }>();
    expect(before?.bucket).toBe("course/FIT2004/project");

    // Archive the Project assessment with zero subsequent creates/updates in runCycle!
    await db
      .prepare("UPDATE items SET archived_at = '2026-10-01T00:00:00.000Z' WHERE item_id = 'assessment:project'")
      .run();

    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret" } as unknown as Env;
    const cycle = await runCycle(env, false, () => new Date("2026-10-02T00:00:00.000Z"));
    expect(cycle.labeled).toBeGreaterThanOrEqual(1);
    const after = await db.prepare("SELECT bucket FROM items WHERE item_id = 'thread:proj-q'").first<{ bucket: string }>();
    expect(after?.bucket).toBe("course/FIT2004/general");
  });

  // --- Round-4 pre-merge review regression test (PR #10 item #2) ---

  it("archive-only source sync preserves archived count and triggers relabeling to disambiguate Project threads", async () => {
    const { db } = openMigratedDb();
    const kernel = new Kernel(new D1ItemStore(db));
    const moodleCourse: ItemInput = {
      source: "campus-moodle",
      id: "course:fit2004",
      kind: "course",
      title: "FIT2004",
      timestamp: "2026-08-01T00:00:00.000Z",
      raw: {},
      facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S2 2026", status: "active" }, capabilities: [] }],
    };
    const partA: ItemInput = {
      source: "campus-moodle",
      id: "assessment:part-a",
      kind: "assessment",
      title: "Project Part A",
      timestamp: "2026-08-05T00:00:00.000Z",
      raw: {},
      facets: [
        { type: "course-membership", data: { course: "course:fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
      ],
    };
    const partB: ItemInput = {
      source: "campus-moodle",
      id: "assessment:part-b",
      kind: "assessment",
      title: "Project Part B",
      timestamp: "2026-08-06T00:00:00.000Z",
      raw: {},
      facets: [
        { type: "course-membership", data: { course: "course:fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
      ],
    };
    await kernel.ingest([
      moodleCourse,
      partA,
      partB,
      {
        source: "campus-ed",
        id: "course:ed-fit2004",
        kind: "course",
        title: "FIT2004",
        timestamp: "2026-08-01T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S2 2026", status: "active" }, capabilities: [] }],
      },
      {
        source: "campus-ed",
        id: "thread:ambiguous-proj",
        kind: "thread",
        title: "Project help",
        timestamp: "2026-09-01T00:00:00.000Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:ed-fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "discussion-category", data: { category: "Project" }, capabilities: [] },
        ],
      },
    ]);
    await labelStructure(db);
    // Initially ambiguous between "Project Part A" and "Project Part B" -> lands in general
    const before = await db.prepare("SELECT bucket FROM items WHERE item_id = 'thread:ambiguous-proj'").first<{ bucket: string }>();
    expect(before?.bucket).toBe("course/FIT2004/general");

    // Archive-only Moodle pull: omits Project Part A, keeps course + Project Part B unchanged (0 creates, 0 updates)!
    const pullSpy = vi.spyOn(MoodlePlugin.prototype, "pull").mockResolvedValue([moodleCourse, partB]);
    const completeSpy = vi.spyOn(MoodlePlugin.prototype, "complete").mockReturnValue(["course", "assessment"]);
    try {
      const env = {
        DB: db,
        ADMIN_TOKEN: "admin-secret",
        MCP_TOKEN: "mcp-secret",
        MOODLE_BASE_URL: "https://learning.example",
        MOODLE_SESSION: "valid-session",
      } as unknown as Env;
      const cycle = await runCycle(env, true, () => new Date("2026-10-02T00:00:00.000Z"));
      const moodleSource = cycle.sources.find((s) => s.plugin === "campus-moodle");
      expect(moodleSource).toMatchObject({ created: 0, updated: 0, archived: 1 });
      expect(cycle.labeled).toBeGreaterThanOrEqual(1);

      const after = await db.prepare("SELECT bucket FROM items WHERE item_id = 'thread:ambiguous-proj'").first<{ bucket: string }>();
      expect(after?.bucket).toBe("course/FIT2004/project-part-b");
    } finally {
      pullSpy.mockRestore();
      completeSpy.mockRestore();
    }
  });

  it("remote /mcp tools/call skips cold initialize reads, defers activity via waitUntil, and /mcp/admin describe_schema returns all 5 views", async () => {
    const { db } = openMigratedDb();
    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret" } as unknown as Env;
    const deferred: Promise<unknown>[] = [];
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        deferred.push(promise);
      },
      passThroughOnException() {},
      props: { clientName: "Claude", via: "oauth" },
    } as unknown as ExecutionContext;

    const prepareSpy = vi.spyOn(db, "prepare");
    const response = await handleDoor(
      new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "upcoming", arguments: { days: 14 } } }),
      }),
      env,
      ctx,
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { result?: { structuredContent?: { items?: unknown[] } } };
    expect(Array.isArray(payload.result?.structuredContent?.items)).toBe(true);
    expect(deferred.length).toBeGreaterThan(0);
    await Promise.all(deferred);

    const sqls = prepareSpy.mock.calls.map(([sql]) => String(sql));
    expect(sqls.some((sql) => sql.includes("memory_notes"))).toBe(false);
    const logged = await db.prepare("SELECT name, status FROM activity_log WHERE kind = 'tool'").first<{ name: string; status: string }>();
    expect(logged).toEqual({ name: "upcoming", status: "ok" });

    const admin = createAdminMcpServer(new D1McpRepository(db), { db });
    const tools = (admin as unknown as { _registeredTools: Record<string, { handler: (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }> }> })._registeredTools;
    const schemaRes = await tools.describe_schema!.handler({});
    const schema = JSON.parse(schemaRes.content[0]!.text) as Record<string, { columns: string[] }>;
    expect(Object.keys(schema).sort()).toEqual(["v_buckets", "v_changes", "v_courses", "v_items", "v_upcoming"]);
    expect(schema.v_upcoming.columns).toContain("due_at");
  });

  it("stateless /mcp fast path serves all MCP methods cleanly and warm tools/call executes only 1 blocking DB query", async () => {
    const { db } = openMigratedDb();
    await new D1UserToolStore(db).define({
      name: "count_items",
      description: "Count active items",
      inputSchema: {},
      sql: "SELECT COUNT(*) AS n FROM v_items",
    });

    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret" } as unknown as Env;
    const deferred: Promise<unknown>[] = [];
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        deferred.push(promise);
      },
      passThroughOnException() {},
      props: { clientName: "Claude", via: "oauth" },
    } as unknown as ExecutionContext;
    const rpc = (body: unknown, headers: Record<string, string> = {}) =>
      handleDoor(
        new Request(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
          body: JSON.stringify(body),
        }),
        env,
        ctx,
      );

    expect((await rpc({ jsonrpc: "2.0", id: 0, method: "ping" }, { accept: "text/plain" })).status).toBe(406);
    expect((await rpc({ jsonrpc: "2.0", id: 0, method: "ping" }, { "content-type": "text/plain" })).status).toBe(415);

    expect(await (await rpc({ jsonrpc: "2.0", id: 1, method: "ping" })).json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);

    const init = (await (await rpc({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } })).json()) as {
      result: { protocolVersion: string; serverInfo: { name: string }; instructions: string };
    };
    expect(init.result.protocolVersion).toBe("2025-03-26");
    expect(init.result.serverInfo.name).toBe("unicorn-door");
    expect(init.result.instructions).toContain("Memory snapshot");

    const toolsList = (await (await rpc({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} })).json()) as { result: { tools: Array<{ name: string }> } };
    expect(toolsList.result.tools.map((t) => t.name)).toContain("upcoming");
    expect(toolsList.result.tools.map((t) => t.name)).toContain("count_items");

    const promptsList = (await (await rpc({ jsonrpc: "2.0", id: 4, method: "prompts/list", params: {} })).json()) as { result: { prompts: Array<{ name: string }> } };
    expect(promptsList.result.prompts.map((p) => p.name)).toContain("triage");
    const promptGet = (await (await rpc({ jsonrpc: "2.0", id: 5, method: "prompts/get", params: { name: "triage" } })).json()) as { result: { messages: Array<{ content: { text: string } }> } };
    expect(promptGet.result.messages[0]!.content.text.length).toBeGreaterThan(20);

    const resList = (await (await rpc({ jsonrpc: "2.0", id: 6, method: "resources/list", params: {} })).json()) as { result: { resources: Array<{ uri: string }> } };
    expect(resList.result.resources.length).toBe(6);
    const resRead = (await (await rpc({ jsonrpc: "2.0", id: 7, method: "resources/read", params: { uri: resList.result.resources[0]!.uri } })).json()) as {
      result: { contents: Array<{ text: string }> };
    };
    expect(resRead.result.contents[0]!.text).toContain("<!DOCTYPE html>");

    const customCall = (await (await rpc({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "count_items", arguments: {} } })).json()) as {
      result: { structuredContent: { rows: Array<{ n: number }> } };
    };
    expect(customCall.result.structuredContent.rows).toEqual([{ n: 0 }]);

    await rpc({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "upcoming", arguments: { days: 14 } } });
    await Promise.all(deferred.splice(0));

    const prepareSpy = vi.spyOn(db, "prepare");
    const warmRes = await rpc({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "upcoming", arguments: { days: 14 } } });
    expect(warmRes.status).toBe(200);
    await Promise.all(deferred.splice(0));

    const readSqls = prepareSpy.mock.calls.map(([sql]) => String(sql)).filter((sql) => !sql.includes("INSERT INTO activity_log"));
    expect(readSqls).toHaveLength(1);
    expect(readSqls[0]).toContain("FROM items i");
  });

  it("stateless /mcp fast path enforces MCP JSON-RPC protocol parity (params, prompts/get, tools/call, resources/read, notifications, 4 MiB cap)", async () => {
    const { db } = openMigratedDb();
    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret" } as unknown as Env;
    const ctx = {
      waitUntil() {},
      passThroughOnException() {},
      props: { clientName: "Claude", via: "oauth" },
    } as unknown as ExecutionContext;
    const rpc = (body: unknown, headers: Record<string, string> = {}) =>
      handleDoor(
        new Request(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
          body: typeof body === "string" ? body : JSON.stringify(body),
        }),
        env,
        ctx,
      );

    // Non-object/array params rejected with 400 -32700 (including notifications).
    const arrayParamsRes = await rpc({ jsonrpc: "2.0", id: 1, method: "ping", params: [] });
    expect(arrayParamsRes.status).toBe(400);
    expect(((await arrayParamsRes.json()) as { error: { code: number } }).error.code).toBe(-32700);

    const badNotifRes = await rpc({ jsonrpc: "2.0", method: "notifications/initialized", params: "nope" });
    expect(badNotifRes.status).toBe(400);
    expect(((await badNotifRes.json()) as { error: { code: number } }).error.code).toBe(-32700);

    // Notification `{ method: "initialize" }` without `id` still enforces mcp-protocol-version.
    const badProtoNotif = await rpc(
      { jsonrpc: "2.0", method: "initialize" },
      { "mcp-protocol-version": "1999-01-01" },
    );
    expect(badProtoNotif.status).toBe(400);
    expect(((await badProtoNotif.json()) as { error: { code: number } }).error.code).toBe(-32000);

    // initialize requires protocolVersion, capabilities, and clientInfo -> -32602.
    const badInit = (await (await rpc({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-03-26" } })).json()) as {
      error?: { code: number };
    };
    expect(badInit.error?.code).toBe(-32602);

    // prompts/get missing required argument -> -32602; valid argument -> 200 result.
    const missingPromptArg = (await (await rpc({ jsonrpc: "2.0", id: 3, method: "prompts/get", params: { name: "exam-prep", arguments: {} } })).json()) as {
      error?: { code: number };
    };
    expect(missingPromptArg.error?.code).toBe(-32602);
    const validPrompt = (await (await rpc({ jsonrpc: "2.0", id: 4, method: "prompts/get", params: { name: "exam-prep", arguments: { course: "FIT2004" } } })).json()) as {
      result?: { messages: Array<{ content: { text: string } }> };
    };
    expect(validPrompt.result?.messages[0]!.content.text.length).toBeGreaterThan(20);

    // tools/call with non-object arguments or missing/empty name -> -32602 JSON-RPC error (not 200 isError).
    const badToolArgs = (await (await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "upcoming", arguments: "bad" } })).json()) as {
      error?: { code: number };
      result?: unknown;
    };
    expect(badToolArgs.error?.code).toBe(-32602);
    expect(badToolArgs.result).toBeUndefined();

    const arrayToolArgs = (await (await rpc({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "upcoming", arguments: [] } })).json()) as {
      error?: { code: number };
    };
    expect(arrayToolArgs.error?.code).toBe(-32602);

    const emptyToolName = (await (await rpc({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "", arguments: {} } })).json()) as {
      error?: { code: number };
    };
    expect(emptyToolName.error?.code).toBe(-32602);

    // resources/read returns -32602 for unknown or invalid URIs (matching SDK).
    const unknownRes = (await (await rpc({ jsonrpc: "2.0", id: 8, method: "resources/read", params: { uri: "ui://unicorn/does-not-exist.html" } })).json()) as {
      error?: { code: number };
    };
    expect(unknownRes.error?.code).toBe(-32602);
    const invalidUriRes = (await (await rpc({ jsonrpc: "2.0", id: 9, method: "resources/read", params: { uri: "not a valid uri" } })).json()) as {
      error?: { code: number };
    };
    expect(invalidUriRes.error?.code).toBe(-32602);

    // 4 MiB body size cap returns 413 -32000 before buffering unbounded input.
    const oversizeHeaderRes = await rpc("{}", { "content-length": String(4 * 1024 * 1024 + 1) });
    expect(oversizeHeaderRes.status).toBe(413);
    expect(((await oversizeHeaderRes.json()) as { error: { code: number } }).error.code).toBe(-32000);

    const oversizeStreamRes = await rpc(" ".repeat(4 * 1024 * 1024 + 16));
    expect(oversizeStreamRes.status).toBe(413);
    expect(((await oversizeStreamRes.json()) as { error: { code: number } }).error.code).toBe(-32000);

    // Official MCP SDK envelope/schema parity: fractional IDs, mixed request+result,
    // invalid params._meta, invalid cursor types, and malformed initialize with bad protocol header.
    const fractionalIdRes = await rpc({ jsonrpc: "2.0", id: 1.5, method: "ping" });
    expect(fractionalIdRes.status).toBe(400);
    expect(((await fractionalIdRes.json()) as { error: { code: number } }).error.code).toBe(-32700);

    const mixedObjRes = await rpc({ jsonrpc: "2.0", id: 1, method: "ping", result: {} });
    expect(mixedObjRes.status).toBe(400);
    expect(((await mixedObjRes.json()) as { error: { code: number } }).error.code).toBe(-32700);

    const badMetaRes = await rpc({ jsonrpc: "2.0", id: 2, method: "ping", params: { _meta: "not-an-object" } });
    expect(badMetaRes.status).toBe(400);
    expect(((await badMetaRes.json()) as { error: { code: number } }).error.code).toBe(-32700);

    const badCursorRes = (await (await rpc({ jsonrpc: "2.0", id: 3, method: "tools/list", params: { cursor: 123 } })).json()) as {
      error?: { code: number };
    };
    expect(badCursorRes.error?.code).toBe(-32602);

    // Malformed initialize request must NOT bypass mcp-protocol-version header check!
    const badInitBadProto = await rpc(
      { jsonrpc: "2.0", id: 4, method: "initialize", params: {} },
      { "mcp-protocol-version": "1999-01-01" },
    );
    expect(badInitBadProto.status).toBe(400);
    expect(((await badInitBadProto.json()) as { error: { code: number } }).error.code).toBe(-32000);
  });

  it("exam-prep preserves per-query quotas so 40 exam reminders cannot crowd out past papers", async () => {
    const { db } = openMigratedDb();
    const kernel = new Kernel(new D1ItemStore(db));
    const items: ItemInput[] = [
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
        id: "thread:past-paper",
        kind: "thread",
        title: "2024 Past Paper Archive",
        body: "Solutions and past paper booklet uploaded.",
        timestamp: "2026-12-01T01:00:00.000Z",
        raw: {},
        facets: [],
      },
    ];
    for (let i = 1; i <= 45; i += 1) {
      items.push({
        source: "campus-ed",
        id: `thread:exam-reminder-${i}`,
        kind: "thread",
        title: `Exam room reminder #${i}`,
        body: `Bring student ID to the exam venue #${i}.`,
        timestamp: `2026-12-02T00:${String(i).padStart(2, "0")}:00.000Z`,
        raw: {},
        facets: [],
      });
    }
    await kernel.ingest(items);
    await db.prepare("UPDATE items SET course = 'FIT2004', bucket = 'course/FIT2004/general' WHERE source = 'campus-ed'").run();

    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret" } as unknown as Env;
    const ctx = { waitUntil() {}, passThroughOnException() {}, props: { clientName: "Test", via: "mcp_token" } } as unknown as ExecutionContext;
    const res = await handleDoor(
      new Request("https://unicorn.example/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: "Bearer mcp-secret",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "run_playbook", arguments: { name: "exam-prep", course: "FIT2004" } },
        }),
      }),
      env,
      ctx,
    );
    const body = (await res.json()) as { result: { structuredContent: { data: { examItems: Array<{ itemId: string }> } } } };
    expect(body.result.structuredContent.data.examItems.map((i) => i.itemId)).toContain("thread:past-paper");
  });

  // --- Round-2 pre-merge review regression test (PR #11 finding #10) ---

  it("stateless /mcp fast path delegates task-augmented requests on non-task methods to SDK validation (-32603)", async () => {
    const { db } = openMigratedDb();
    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret" } as unknown as Env;
    const ctx = {
      waitUntil() {},
      passThroughOnException() {},
      props: { clientName: "Claude", via: "oauth" },
    } as unknown as ExecutionContext;
    for (const method of ["tools/list", "prompts/list", "resources/list", "ping"] as const) {
      const res = await handleDoor(
        new Request(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { task: {} } }),
        }),
        env,
        ctx,
      );
      const rawText = await res.text();
      // SDK WebStandardStreamableHTTPServerTransport replies with SSE or JSON containing -32603 error.
      const jsonLine = rawText.startsWith("event:") ? rawText.split("\n").find((l) => l.startsWith("data: "))!.slice(6) : rawText;
      const parsed = JSON.parse(jsonLine) as { error?: { code: number }; result?: unknown };
      expect(parsed.result).toBeUndefined();
      expect(parsed.error?.code).toBe(-32603);
    }
  });
});
