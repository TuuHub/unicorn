import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { createHostedApp } from "../server/app";
import { directoryAssets } from "../server/assets";
import { ControlStore } from "../server/control";
import { clearCompressedCacheForTest, compressedCacheSize, computeCacheScope, pickCompression, sendResponse } from "../server/http";
import { renderAuthForm } from "../server/pages";
import { wrapSqliteD1 } from "../server/sqlite-d1";
import { TenantManager } from "../server/tenants";
import { ACCESS_SETTINGS_KEY } from "../src/access";
import { D1ActivityLog } from "../src/activity";
import { D1BriefStore } from "../src/briefs";
import { bumpDataEpoch, canCacheAcrossRequests, getTenantCache } from "../src/db-cache";
import { saveDeadlineMark } from "../src/deadline-marks";
import { loadDigestSections } from "../src/digest";
import { HORN_SCRIPT } from "../src/horn";
import { defaultFetch, handleDoor } from "../src/index";
import { labelStructure } from "../src/kernel/courses";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { normalizeIsoTimestamp } from "../src/kernel/item-fields";
import { Kernel } from "../src/kernel/kernel";
import type { ItemInput } from "../src/kernel/types";
import { D1McpRepository } from "../src/mcp/d1-repository";
import { buildFtsOrQuery, D1DoorRepository } from "../src/mcp/door-repository";
import { createAdminMcpServer } from "../src/mcp/server";
import { NotificationStore } from "../src/notify/store";
import { togglePlanItem } from "../src/panel-campus";
import { handleNotificationsPost, renderNotificationsPage } from "../src/panel-notifications";
import type { PanelRuntime } from "../src/panel";
import { CanvasPlugin, RequestLimiter } from "../src/plugins/campus/canvas-plugin";
import { MoodlePlugin } from "../src/plugins/campus/moodle-plugin";
import { runCycle, syncErrorCode, type Env } from "../src/runtime/cycle";
import { computeCsrfToken, D1SettingsRepository, describeSourceError } from "../src/settings";
import { D1SourceCredentialStore } from "../src/sources";
import { D1UserToolStore } from "../src/tools/user-tools";
import { extractPanelFragment, renderPage } from "../src/ui";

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

class MockServerResponse {
  statusCode = 0;
  headers: Record<string, string | string[]> = {};
  chunks: Buffer[] = [];
  ended = false;

  writeHead(status: number, headers: Record<string, string | string[]>) {
    this.statusCode = status;
    this.headers = { ...headers };
    return this;
  }

  write(chunk: Uint8Array | Buffer | string) {
    this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return true;
  }

  end(chunk?: Uint8Array | Buffer | string) {
    if (chunk !== undefined) this.write(chunk);
    this.ended = true;
    return this;
  }

  body(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

describe("performance optimizations regression suite", () => {
  it("SqliteD1Database caches statements, uses direct write metadata, and preserves batch/RETURNING semantics", async () => {
    const raw = new DatabaseSync(":memory:");
    raw.exec("CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE)");
    const prepareSpy = vi.spyOn(raw, "prepare");
    const db = wrapSqliteD1(raw);

    // Insert 20 rows via batch() — single prepare for the INSERT, zero SELECT changes() calls
    const inserts = Array.from({ length: 20 }, (_, i) => db.prepare("INSERT INTO t (name) VALUES (?)").bind(`row-${i}`));
    const batchResults = await db.batch(inserts);
    expect(batchResults).toHaveLength(20);
    expect(batchResults[0]!.meta.changes).toBe(1);
    expect(batchResults[19]!.meta.last_row_id).toBe(20);

    // Repeated reads reuse the same cached StatementSync
    for (let i = 0; i < 10; i++) {
      const row = await db.prepare("SELECT id, name FROM t WHERE name = ?").bind(`row-${i}`).first<{ id: number; name: string }>();
      expect(row?.name).toBe(`row-${i}`);
    }

    // No readMeta() queries were prepared during normal batch writes or SELECT reads
    const preparedSqls = prepareSpy.mock.calls.map(([sql]) => String(sql));
    expect(preparedSqls.some((sql) => /SELECT\s+changes\(\)/i.test(sql))).toBe(false);
    expect(preparedSqls.filter((sql) => sql === "INSERT INTO t (name) VALUES (?)")).toHaveLength(1);
    expect(preparedSqls.filter((sql) => sql === "SELECT id, name FROM t WHERE name = ?")).toHaveLength(1);

    // RETURNING statements return rows cleanly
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

    // Batch error rolls back cleanly
    await expect(
      db.batch([
        db.prepare("INSERT INTO t (name) VALUES (?)").bind("atomic-ok"),
        db.prepare("INSERT INTO t (name) VALUES (?)").bind("row-0"), // UNIQUE violation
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
      manager.database(c.id); // evicts a.id cleanly

      // Re-opening a.id reads persisted data and applies WAL/PRAGMAs cleanly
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

    // Apply migration 0019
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
    // Prefix search ("algor" -> "algorithm")
    expect((await doorRepo.searchItems({ query: "algor", limit: 10 })).map((i) => i.itemId)).toContain("thread:99");
    // Porter stemming ("submitting" -> "Submitted")
    expect((await doorRepo.searchItems({ query: "submitting", limit: 10 })).map((i) => i.itemId)).toContain("thread:99");
    // Course + term
    expect((await doorRepo.searchItems({ query: "FIT2004 prep", limit: 10 })).map((i) => i.itemId)).toContain("thread:99");
    // D1McpRepository FTS5 search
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

    // Normalized ISO UTC due_at materialized on write
    const row = await db.prepare("SELECT due_at, state, content_hash FROM items WHERE item_id = 'assessment:0'").first<{ due_at: string; state: string; content_hash: string }>();
    expect(row?.due_at).toBe("2026-12-15T10:00:00.000Z");
    expect(row?.state).toBe("not_submitted");
    expect(row?.content_hash).toMatch(/^[0-9a-f]{32}$/);

    // Unchanged re-ingest: zero findMany calls, zero commitBatch writes, zero events
    findManySpy.mockClear();
    commitBatchSpy.mockClear();
    const second = await kernel.ingest(items);
    expect(second.unchanged).toBe(25);
    expect(second.updated).toBe(0);
    expect(second.events).toHaveLength(0);
    expect(findManySpy).not.toHaveBeenCalled();
    expect(commitBatchSpy).not.toHaveBeenCalled();

    // Update 1 item's due date -> only 1 item hydrated, deadline.changed emitted, due_at updated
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

    // Exact contiguous CJK phrase match via FTS5 inverted index (NO LIKE scan!)
    const exactHits = await doorRepo.searchItems({ query: "期中考试", limit: 10 });
    expect(exactHits.map((item) => item.itemId)).toEqual(["thread:cjk-exact"]);
    expect(prepareSpy.mock.calls.some(([sql]) => String(sql).includes("i.title LIKE"))).toBe(false);

    // Mixed ASCII + CJK query
    const mixedHits = await doorRepo.searchItems({ query: "FIT2004 作业", limit: 10 });
    expect(mixedHits.map((item) => item.itemId)).toEqual(["thread:cjk-exact"]);

    // 1-char CJK falls back cleanly to LIKE
    const singleCharHits = await doorRepo.searchItems({ query: "考", limit: 10 });
    expect(singleCharHits.length).toBeGreaterThanOrEqual(2);

    // course() resolves mention_codes via partial index without json_each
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

    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret", UNICORN_DOOR: "legacy" } as unknown as Env;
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
    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret", UNICORN_DOOR: "legacy" } as unknown as Env;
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

    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret", UNICORN_DOOR: "legacy" } as unknown as Env;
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

    // Header validation
    expect((await rpc({ jsonrpc: "2.0", id: 0, method: "ping" }, { accept: "text/plain" })).status).toBe(406);
    expect((await rpc({ jsonrpc: "2.0", id: 0, method: "ping" }, { "content-type": "text/plain" })).status).toBe(415);

    // ping, notification, initialize, tools/list, prompts/list+get, resources/list+read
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

    // Custom user tool call
    const customCall = (await (await rpc({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "count_items", arguments: {} } })).json()) as {
      result: { structuredContent: { rows: Array<{ n: number }> } };
    };
    expect(customCall.result.structuredContent.rows).toEqual([{ n: 0 }]);

    // Warm built-in tools/call(upcoming): settings + memory + nudge are epoch-cached -> only 1 read query + 1 waitUntil activity write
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
    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret", UNICORN_DOOR: "legacy" } as unknown as Env;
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

    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret", UNICORN_DOOR: "legacy" } as unknown as Env;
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
    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret", UNICORN_DOOR: "legacy" } as unknown as Env;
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

  it("server/http.ts compresses >1KB HTML/JSON with br or gzip and passes through small/SSE/304 responses", async () => {
    expect(pickCompression("gzip, deflate, br")).toBe("br");
    expect(pickCompression("gzip;q=1.0, br;q=0.5")).toBe("gzip");
    expect(pickCompression("br;q=0, gzip;q=0")).toBeNull();
    expect(pickCompression(undefined)).toBeNull();

    const bigHtml = `<html><body>${"<p>Pearl & Ink fast row content.</p>".repeat(80)}</body></html>`;

    const resBr = new MockServerResponse();
    await sendResponse(resBr as unknown as ServerResponse, new Response(bigHtml, { headers: { "content-type": "text/html; charset=utf-8", etag: '"abc"' } }), "gzip, br");
    expect(resBr.statusCode).toBe(200);
    expect(resBr.headers["content-encoding"]).toBe("br");
    expect(resBr.headers["vary"]).toContain("Accept-Encoding");
    expect(resBr.headers["etag"]).toBe('W/"abc"');
    expect(resBr.body().byteLength).toBeLessThan(Buffer.byteLength(bigHtml) / 4);
    expect(brotliDecompressSync(resBr.body()).toString("utf8")).toBe(bigHtml);

    const resGz = new MockServerResponse();
    await sendResponse(resGz as unknown as ServerResponse, new Response(bigHtml, { headers: { "content-type": "text/html; charset=utf-8" } }), "gzip");
    expect(resGz.headers["content-encoding"]).toBe("gzip");
    expect(gunzipSync(resGz.body()).toString("utf8")).toBe(bigHtml);

    const resSmall = new MockServerResponse();
    await sendResponse(resSmall as unknown as ServerResponse, new Response('{"ok":true}', { headers: { "content-type": "application/json" } }), "br, gzip");
    expect(resSmall.headers["content-encoding"]).toBeUndefined();
    expect(resSmall.body().toString("utf8")).toBe('{"ok":true}');

    const resSse = new MockServerResponse();
    await sendResponse(resSse as unknown as ServerResponse, new Response("data: hi\n\n".repeat(200), { headers: { "content-type": "text/event-stream" } }), "br, gzip");
    expect(resSse.headers["content-encoding"]).toBeUndefined();

    // HEAD request skips body write and compression while preserving Vary: Accept-Encoding.
    const resHead = new MockServerResponse();
    await sendResponse(resHead as unknown as ServerResponse, new Response(bigHtml, { headers: { "content-type": "text/html; charset=utf-8", etag: 'W/"abc"' } }), "br, gzip", "HEAD");
    expect(resHead.statusCode).toBe(200);
    expect(resHead.headers["content-encoding"]).toBeUndefined();
    expect(resHead.headers["vary"]).toContain("Accept-Encoding");
    expect(resHead.body().byteLength).toBe(0);

    // 304 Not Modified preserves Vary: Accept-Encoding.
    const res304 = new MockServerResponse();
    await sendResponse(res304 as unknown as ServerResponse, new Response(null, { status: 304, headers: { etag: 'W/"abc"', vary: "Cookie, Authorization" } }), "br, gzip", "GET");
    expect(res304.statusCode).toBe(304);
    expect(res304.headers["vary"]).toContain("Accept-Encoding");
    expect(res304.body().byteLength).toBe(0);

    // Compressed cache never collides on a shared/non-crypto ETag across different response bodies.
    const bodyTenantA = `<html><body>${"<p>Tenant A private schedule.</p>".repeat(60)}</body></html>`;
    const bodyTenantB = `<html><body>${"<p>Tenant B private grades.</p>".repeat(60)}</body></html>`;
    const resTenantA = new MockServerResponse();
    await sendResponse(resTenantA as unknown as ServerResponse, new Response(bodyTenantA, { headers: { "content-type": "text/html; charset=utf-8", etag: 'W/"same-etag"' } }), "br", "GET", "tenant-a:/panel");
    const resTenantB = new MockServerResponse();
    await sendResponse(resTenantB as unknown as ServerResponse, new Response(bodyTenantB, { headers: { "content-type": "text/html; charset=utf-8", etag: 'W/"same-etag"' } }), "br", "GET", "tenant-b:/panel");
    expect(brotliDecompressSync(resTenantA.body()).toString("utf8")).toBe(bodyTenantA);
    expect(brotliDecompressSync(resTenantB.body()).toString("utf8")).toBe(bodyTenantB);
  });

  it("panel pages & /unicorn-sw.js support weak ETag 304 revalidation and ship UX speed enhancements under CSP", async () => {
    const control = new ControlStore(new DatabaseSync(":memory:"), "s".repeat(40));
    const tenants = new TenantManager(DatabaseSync, control, { dataDir: ":memory:", migrationsDir: MIGRATIONS_DIR, moodleBaseUrl: "https://learning.example" }, control.kv());
    const app = createHostedApp({
      control,
      tenants,
      config: { publicUrl: ORIGIN, operator: "Test", repoUrl: "https://github.com/TuuHub/unicorn", signupOpen: true },
      log: () => undefined,
    });

    const sw1 = await app.fetch(new Request(`${ORIGIN}/unicorn-sw.js`));
    expect(sw1.status).toBe(200);
    const swEtag = sw1.headers.get("etag");
    expect(swEtag).toMatch(/^W\/"[0-9a-f]{32}"$/);
    const sw304 = await app.fetch(new Request(`${ORIGIN}/unicorn-sw.js`, { headers: { "if-none-match": swEtag! } }));
    expect(sw304.status).toBe(304);
    expect(await sw304.text()).toBe("");

    const signup = await app.fetch(
      new Request(`${ORIGIN}/signup`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ email: "ux@uni.edu", password: "correct-horse-99", next: "/panel" }).toString(),
      }),
    );
    const cookie = signup.headers.get("set-cookie")!.split(";")[0]!;

    const page1 = await app.fetch(new Request(`${ORIGIN}/panel/changes`, { headers: { cookie } }));
    expect(page1.status).toBe(200);
    expect(page1.headers.get("cache-control")).toBe("private, no-cache");
    expect(page1.headers.get("vary")).toContain("Cookie");
    expect(page1.headers.get("content-security-policy")).toContain("default-src 'none'");
    const pageEtag = page1.headers.get("etag");
    expect(pageEtag).toMatch(/^W\/"[0-9a-f]{32}"$/);

    const html = await page1.text();
    expect(html).toContain('type="speculationrules"');
    expect(html).toContain('{"not":{"href_matches":"/panel/notifications"}}');
    expect(html).toContain("content-visibility:auto");
    expect(html).toContain('event.key !== "/"');
    expect(html).toContain("/panel/plans/toggle");
    expect(html).toContain("/panel/briefs/read");
    expect(html).toContain("/panel/memory/undo");

    const page304 = await app.fetch(new Request(`${ORIGIN}/panel/changes`, { headers: { cookie, "if-none-match": pageEtag! } }));
    expect(page304.status).toBe(304);
    expect(await page304.text()).toBe("");

    // /settings (which lacks connect-src 'self' in CSP) must NOT emit data-shell or speculationrules.
    const settingsPage = await app.fetch(new Request(`${ORIGIN}/settings`, { headers: { cookie } }));
    expect(settingsPage.status).toBe(200);
    expect(settingsPage.headers.get("content-security-policy")).not.toContain("connect-src");
    const settingsHtml = await settingsPage.text();
    expect(settingsHtml).not.toContain("data-shell>");
    expect(settingsHtml).not.toContain('type="speculationrules"');
  });

  it("epoch-invalidated panel cache serves warm hits with 0 DB queries, invalidates immediately on writes, and includes soft-nav + live filter", async () => {
    const control = new ControlStore(new DatabaseSync(":memory:"), "s".repeat(40));
    const tenants = new TenantManager(DatabaseSync, control, { dataDir: ":memory:", migrationsDir: MIGRATIONS_DIR, moodleBaseUrl: "https://learning.example" }, control.kv());
    const app = createHostedApp({
      control,
      tenants,
      config: { publicUrl: ORIGIN, operator: "Test", repoUrl: "https://github.com/TuuHub/unicorn", signupOpen: true },
      log: () => undefined,
    });

    const signup = await app.fetch(
      new Request(`${ORIGIN}/signup`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ email: "cache@uni.edu", password: "correct-horse-99", next: "/panel" }).toString(),
      }),
    );
    const cookie = signup.headers.get("set-cookie")!.split(";")[0]!;
    const db = tenants.env(control.list()[0]!.id).DB;
    const now = new Date().toISOString();
    await db
      .prepare("INSERT INTO changes (type, source, item_id, kind, title, created_at) VALUES ('item.added', 'campus-ed', 't1', 'thread', 'Initial Thread Title', ?)")
      .bind(now)
      .run();

    // Cold render -> populates cache
    const first = await app.fetch(new Request(`${ORIGIN}/panel/changes`, { headers: { cookie } }));
    expect(first.status).toBe(200);
    const firstHtml = await first.text();
    expect(firstHtml).toContain("Initial Thread Title");
    expect(firstHtml).toContain("softNavigate");
    expect(firstHtml).toContain("startViewTransition");
    expect(firstHtml).toContain('data-filter-target=".changes > li"');
    const etag = first.headers.get("etag")!;

    // Warm 200 hit + warm 304 hit -> ZERO tenant DB queries!
    const prepareSpy = vi.spyOn(db, "prepare");
    const warm200 = await app.fetch(new Request(`${ORIGIN}/panel/changes`, { headers: { cookie } }));
    expect(warm200.status).toBe(200);
    expect(await warm200.text()).toBe(firstHtml);
    const warm304 = await app.fetch(new Request(`${ORIGIN}/panel/changes`, { headers: { cookie, "if-none-match": etag } }));
    expect(warm304.status).toBe(304);
    expect(prepareSpy).not.toHaveBeenCalled();

    // Write to DB -> epoch bumps automatically -> next GET sees fresh data immediately
    await db
      .prepare("INSERT INTO changes (type, source, item_id, kind, title, created_at) VALUES ('item.added', 'campus-ed', 't2', 'thread', 'Fresh After Write', ?)")
      .bind(now)
      .run();
    const afterWrite = await app.fetch(new Request(`${ORIGIN}/panel/changes`, { headers: { cookie } }));
    expect(afterWrite.status).toBe(200);
    expect(await afterWrite.text()).toContain("Fresh After Write");

    // /panel/memory checks BOTH dataEpoch and memoryEpoch (invalidates on kind='memory' activity_log write).
    const mem1 = await app.fetch(new Request(`${ORIGIN}/panel/memory`, { headers: { cookie } }));
    expect(mem1.status).toBe(200);
    await db
      .prepare("INSERT INTO activity_log (at, kind, name, status, detail_json) VALUES (?, 'memory', 'user', 'ok', ?)")
      .bind(now, JSON.stringify({ added: ["Prefers concise bullet summaries"], removed: [] }))
      .run();
    const mem2 = await app.fetch(new Request(`${ORIGIN}/panel/memory`, { headers: { cookie } }));
    expect(mem2.status).toBe(200);
    expect(await mem2.text()).toContain("Prefers concise bullet summaries");
  });

  it("keeps /panel/connect strictly no-store, unprefetched, uncached in compressedCache, and protects /panel/plans against stale checklist toggles", async () => {
    const control = new ControlStore(new DatabaseSync(":memory:"), "s".repeat(40));
    const tenants = new TenantManager(DatabaseSync, control, { dataDir: ":memory:", migrationsDir: MIGRATIONS_DIR, moodleBaseUrl: "https://learning.example" }, control.kv());
    const app = createHostedApp({
      control,
      tenants,
      config: { publicUrl: ORIGIN, operator: "Test", repoUrl: "https://github.com/TuuHub/unicorn", signupOpen: true },
      log: () => undefined,
    });

    const signup = await app.fetch(
      new Request(`${ORIGIN}/signup`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ email: "sec@uni.edu", password: "correct-horse-99", next: "/panel" }).toString(),
      }),
    );
    const cookie = signup.headers.get("set-cookie")!.split(";")[0]!;

    // 1. /panel/connect MUST return Cache-Control: no-store, NO ETag, NO speculationrules/soft-nav
    const connectRes = await app.fetch(new Request(`${ORIGIN}/panel/connect`, { headers: { cookie } }));
    expect(connectRes.status).toBe(200);
    expect(connectRes.headers.get("cache-control")).toBe("no-store");
    expect(connectRes.headers.get("etag")).toBeNull();
    const connectHtml = await connectRes.text();
    expect(connectHtml).not.toContain('type="speculationrules"');
    expect(connectHtml).not.toContain("data-shell>");

    // 2. Other panel pages exclude /panel/connect & /panel/plans from Speculation Rules and mark Connect data-no-soft
    const overviewHtml = await (await app.fetch(new Request(`${ORIGIN}/panel/changes`, { headers: { cookie } }))).text();
    expect(overviewHtml).toContain('{"not":{"href_matches":"/panel/connect"}}');
    expect(overviewHtml).toContain('{"not":{"href_matches":"/panel/plans"}}');
    expect(overviewHtml).toContain('href="/panel/connect" title="Connect" data-no-soft');
    expect(overviewHtml).toContain('p !== "/panel/connect"');
    expect(overviewHtml).toContain('p !== "/panel/plans"');

    // 3. sendResponse MUST NEVER store Cache-Control: no-store bodies (e.g. live bearer token) in compressedCache
    clearCompressedCacheForTest();
    expect(compressedCacheSize()).toBe(0);
    const secretBody = `<html><body>Bearer live-secret-token ${"x".repeat(2000)}</body></html>`;
    const noStoreMock = {
      statusCode: 200,
      headers: {} as Record<string, unknown>,
      chunks: [] as Buffer[],
      writeHead(code: number, headers: Record<string, unknown>) {
        this.statusCode = code;
        this.headers = headers;
      },
      write(chunk: Uint8Array) {
        this.chunks.push(Buffer.from(chunk));
      },
      end(chunk?: Uint8Array | string) {
        if (chunk) this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      },
    };
    await sendResponse(
      noStoreMock as unknown as ServerResponse,
      new Response(secretBody, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } }),
      "br",
      "GET",
      "tenant:/panel/connect",
    );
    expect(compressedCacheSize()).toBe(0);
    expect(brotliDecompressSync(Buffer.concat(noStoreMock.chunks)).toString("utf8")).toBe(secretBody);

    // 4. /panel/plans emits explicit `checked` + `expectedUpdatedAt` and refuses to invert a newer MCP edit
    const tenantId = control.list()[0]!.id;
    const db = tenants.env(tenantId).DB;
    const repo = new D1DoorRepository(db);
    const v1 = await repo.savePlan("assignment", "campus-moodle:a1", "# Plan\n- [ ] Read spec\n- [ ] Write tests");
    const plansHtml = await (
      await app.fetch(new Request(`${ORIGIN}/panel/plans?assignment=${encodeURIComponent("campus-moodle:a1")}`, { headers: { cookie } }))
    ).text();
    expect(plansHtml).toContain('name="checked" value="1"');
    expect(plansHtml).toContain(`name="expectedUpdatedAt" value="${v1.updatedAt}"`);

    const csrfMatch = plansHtml.match(/name="csrf" value="([^"]+)"/);
    expect(csrfMatch).not.toBeNull();
    const csrf = csrfMatch![1]!;

    // Simulate another client (e.g. MCP save_plan) ticking line 1 BEFORE the stale browser form posts.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await repo.savePlan("assignment", "campus-moodle:a1", "# Plan\n- [x] Read spec\n- [ ] Write tests");

    // Stale browser form submits checked="1" with old expectedUpdatedAt — MUST NOT untick line 1!
    const staleToggle = await app.fetch(
      new Request(`${ORIGIN}/panel/plans/toggle`, {
        method: "POST",
        headers: { origin: ORIGIN, cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          csrf,
          kind: "assignment",
          subject: "campus-moodle:a1",
          line: "1",
          text: "Read spec",
          checked: "1",
          expectedUpdatedAt: v1.updatedAt,
          back: "/panel/plans",
        }).toString(),
      }),
    );
    expect(staleToggle.status).toBe(303);
    const afterStale = await repo.getPlan("assignment", "campus-moodle:a1");
    expect(afterStale!.content).toContain("- [x] Read spec");

    // Fresh form with current updatedAt unticking (checked="0") DOES apply cleanly!
    const freshToggle = await app.fetch(
      new Request(`${ORIGIN}/panel/plans/toggle`, {
        method: "POST",
        headers: { origin: ORIGIN, cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          csrf,
          kind: "assignment",
          subject: "campus-moodle:a1",
          line: "1",
          text: "Read spec",
          checked: "0",
          expectedUpdatedAt: afterStale!.updatedAt,
          back: "/panel/plans",
        }).toString(),
      }),
    );
    expect(freshToggle.status).toBe(303);
    const afterFresh = await repo.getPlan("assignment", "campus-moodle:a1");
    expect(afterFresh!.content).toContain("- [ ] Read spec");
  });

  // --- Round-2 pre-merge review regression tests (PR #12 findings #11-#12) ---

  it("every rendered inline <script> and speculationrules JSON in /panel parses cleanly without syntax errors", async () => {
    const control = new ControlStore(new DatabaseSync(":memory:"), "s".repeat(40));
    const tenants = new TenantManager(
      DatabaseSync,
      control,
      { dataDir: ":memory:", migrationsDir: MIGRATIONS_DIR, moodleBaseUrl: "https://learning.example" },
      control.kv(),
    );
    const app = createHostedApp({
      control,
      tenants,
      config: { publicUrl: ORIGIN, operator: "Test", repoUrl: "https://github.com/TuuHub/unicorn", signupOpen: true },
      log: () => undefined,
    });
    const signup = await app.fetch(
      new Request(`${ORIGIN}/signup`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ email: "scriptcheck@uni.edu", password: "password-12345", next: "/panel" }).toString(),
      }),
    );
    const cookie = signup.headers.get("set-cookie")!.split(";")[0]!;

    for (const route of ["/panel", "/panel/changes", "/panel/plans", "/panel/connect"]) {
      const html = await (await app.fetch(new Request(`${ORIGIN}${route}`, { headers: { cookie } }))).text();
      const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
      expect(scripts.length).toBeGreaterThan(0);
      for (const [, attrs, body] of scripts) {
        if (/type=["']speculationrules["']/i.test(attrs ?? "")) {
          expect(() => JSON.parse(body ?? "")).not.toThrow();
        } else {
          expect(() => new Function(body ?? "")).not.toThrow();
        }
      }
    }

    tenants.closeAll();
  });

  it("concurrent /panel/plans/toggle ticks on different lines of the same plan both persist via CAS retry", async () => {
    const { db } = openMigratedDb();
    const repo = new D1DoorRepository(db);
    const initial = await repo.savePlan("assignment", "campus-moodle:a2", "# Plan\n- [ ] Task A\n- [ ] Task B");

    // Force both concurrent togglePlanItem calls to observe the exact same initial revision before either writes.
    const origGetPlan = repo.getPlan.bind(repo);
    let arrived = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    vi.spyOn(repo, "getPlan").mockImplementation(async (kind, subject) => {
      const plan = await origGetPlan(kind, subject);
      arrived += 1;
      if (arrived === 1) {
        await barrier;
      } else if (arrived === 2) {
        releaseBarrier();
      }
      return plan;
    });

    const runtime = {
      db,
      repo,
      activity: new D1ActivityLog(db),
      adminToken: "admin-secret",
    } as unknown as PanelRuntime;

    const makeForm = (line: number, text: string) => {
      const form = new FormData();
      form.set("kind", "assignment");
      form.set("subject", "campus-moodle:a2");
      form.set("line", String(line));
      form.set("text", text);
      form.set("checked", "1");
      form.set("expectedUpdatedAt", initial.updatedAt);
      form.set("back", "/panel/plans");
      return form;
    };

    const [resA, resB] = await Promise.all([
      togglePlanItem(runtime, makeForm(1, "Task A"), new URL(`${ORIGIN}/panel/plans/toggle`)),
      togglePlanItem(runtime, makeForm(2, "Task B"), new URL(`${ORIGIN}/panel/plans/toggle`)),
    ]);
    expect(resA.status).toBe(303);
    expect(resB.status).toBe(303);

    const finalPlan = await origGetPlan("assignment", "campus-moodle:a2");
    expect(finalPlan!.content).toBe("# Plan\n- [x] Task A\n- [x] Task B");
  });

  // --- Round-3 pre-merge review regression test (PR #12 item #5) ---

  it("savePlan strictly advances updated_at even within the same millisecond so concurrent panel CAS ticks never overwrite an agent rewrite", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-08T07:00:00.500Z"));
      const { db } = openMigratedDb();
      const repo = new D1DoorRepository(db);
      const v1 = await repo.savePlan("assignment", "campus-moodle:same-ms", "# Plan\n- [ ] Task A\n- [ ] Task B");

      // Pause a panel toggle right after reading v1, before calling compareAndSwapPlan.
      let releasePanel!: () => void;
      const panelPaused = new Promise<void>((resolve) => {
        const origCas = repo.compareAndSwapPlan.bind(repo);
        let intercepted = false;
        vi.spyOn(repo, "compareAndSwapPlan").mockImplementation(async (...args) => {
          if (!intercepted) {
            intercepted = true;
            resolve();
            await new Promise<void>((r) => {
              releasePanel = r;
            });
          }
          return origCas(...args);
        });
      });

      const runtime = {
        db,
        repo,
        activity: new D1ActivityLog(db),
        adminToken: "admin-secret",
      } as unknown as PanelRuntime;
      const form = new FormData();
      form.set("kind", "assignment");
      form.set("subject", "campus-moodle:same-ms");
      form.set("line", "1");
      form.set("text", "Task A");
      form.set("checked", "1");
      form.set("expectedUpdatedAt", v1.updatedAt);
      form.set("back", "/panel/plans");

      const panelPromise = togglePlanItem(runtime, form, new URL(`${ORIGIN}/panel/plans/toggle`));
      await panelPaused;

      // Agent rewrites the plan in the EXACT SAME MILLISECOND via savePlan!
      const v2 = await repo.savePlan("assignment", "campus-moodle:same-ms", "# Plan (rewritten by agent)\n- [ ] New Task 1\n- [ ] New Task 2");
      expect(v2.updatedAt > v1.updatedAt).toBe(true);

      // Resume paused panel tick — CAS must reject v1, reload v2, see line 1 text changed, and NOT clobber v2!
      releasePanel();
      await panelPromise;

      const finalPlan = await repo.getPlan("assignment", "campus-moodle:same-ms");
      expect(finalPlan!.content).toBe("# Plan (rewritten by agent)\n- [ ] New Task 1\n- [ ] New Task 2");
    } finally {
      vi.useRealTimers();
    }
  });

  // --- Round-4 pre-merge review regression test (PR #12 item #3) ---

  it("soft navigation clears hover-prefetched HTML across tab/auth switches and forces full reload on account scope mismatch", async () => {
    const control = new ControlStore(new DatabaseSync(":memory:"), "s".repeat(40));
    const tenants = new TenantManager(DatabaseSync, control, { dataDir: ":memory:", migrationsDir: MIGRATIONS_DIR, moodleBaseUrl: "https://learning.example" }, control.kv());
    const app = createHostedApp({
      control,
      tenants,
      config: { publicUrl: ORIGIN, operator: "Test", repoUrl: "https://github.com/TuuHub/unicorn", signupOpen: true },
      log: () => undefined,
    });

    const signupA = await app.fetch(
      new Request(`${ORIGIN}/signup`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ email: "alice@uni.edu", password: "correct-horse-1", next: "/panel" }).toString(),
      }),
    );
    // Fresh signup with no prior session cookie must NOT emit Clear-Site-Data (preserves immutable /_next/static/* cache).
    expect(signupA.headers.get("clear-site-data")).toBeNull();
    const cookieA = signupA.headers.get("set-cookie")!.split(";")[0]!;

    // Signing up/in while already holding a session cookie MUST emit Clear-Site-Data: "cache" to flush previous user cache.
    const signupB = await app.fetch(
      new Request(`${ORIGIN}/signup`, {
        method: "POST",
        headers: { origin: ORIGIN, cookie: cookieA, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ email: "bob@uni.edu", password: "correct-horse-2", next: "/panel" }).toString(),
      }),
    );
    expect(signupB.headers.get("clear-site-data")).toBe('"cache"');
    const cookieB = signupB.headers.get("set-cookie")!.split(";")[0]!;

    const [acctA, acctB] = control.list();
    const adminTokenA = control.tenantAdminToken(acctA!.id);
    const adminTokenB = control.tenantAdminToken(acctB!.id);

    const panelA = await app.fetch(new Request(`${ORIGIN}/panel`, { headers: { cookie: cookieA } }));
    const panelB = await app.fetch(new Request(`${ORIGIN}/panel`, { headers: { cookie: cookieB } }));
    const scopeA = panelA.headers.get("x-unicorn-session-scope") ?? "";
    const scopeB = panelB.headers.get("x-unicorn-session-scope") ?? "";
    expect(scopeA).toMatch(/^[0-9a-f]{24}$/);
    expect(scopeB).toMatch(/^[0-9a-f]{24}$/);
    expect(scopeA).not.toBe(scopeB);
    expect(scopeA).not.toContain(adminTokenA);
    expect(scopeB).not.toContain(adminTokenB);

    const htmlA = await panelA.text();
    const htmlB = await panelB.text();
    expect(htmlA).toContain(`data-session-scope="${scopeA}"`);
    expect(htmlB).toContain(`data-session-scope="${scopeB}"`);
    expect(htmlA).not.toContain(adminTokenA);
    expect(htmlB).not.toContain(adminTokenB);

    // Warm cache hit & 304 must also preserve x-unicorn-session-scope.
    const warmA = await app.fetch(new Request(`${ORIGIN}/panel`, { headers: { cookie: cookieA } }));
    expect(warmA.headers.get("x-unicorn-session-scope")).toBe(scopeA);
    const notModA = await app.fetch(new Request(`${ORIGIN}/panel`, { headers: { cookie: cookieA, "if-none-match": warmA.headers.get("etag")! } }));
    expect(notModA.status).toBe(304);
    expect(notModA.headers.get("x-unicorn-session-scope")).toBe(scopeA);

    // /logout clears browser HTTP/speculation cache via Clear-Site-Data: "cache".
    const logoutRes = await app.fetch(new Request(`${ORIGIN}/logout`, { method: "POST", headers: { origin: ORIGIN, cookie: cookieA } }));
    expect(logoutRes.status).toBe(303);
    expect(logoutRes.headers.get("clear-site-data")).toBe('"cache"');

    // Every inline <script> across /panel, /login, and /account must parse cleanly.
    const loginHtml = await (await app.fetch(new Request(`${ORIGIN}/login`))).text();
    const accountHtml = await (await app.fetch(new Request(`${ORIGIN}/account`, { headers: { cookie: cookieB } }))).text();
    for (const pageHtml of [htmlA, loginHtml, accountHtml]) {
      const scripts = [...pageHtml.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/g)];
      expect(scripts.length).toBeGreaterThan(0);
      for (const match of scripts) {
        if (match[0].includes('type="speculationrules"')) continue;
        expect(() => new Function(match[1]!)).not.toThrow();
      }
    }

    // Execute the rendered <script data-cfasync="false" data-shell> in a simulated browser DOM to prove cross-tab switch safety end-to-end.
    const shellMatch = htmlA.match(/<script\b[^>]*\bdata-shell\b[^>]*>([\s\S]*?)<\/script>/);
    expect(shellMatch).not.toBeNull();
    const shellCode = shellMatch![1]!;

    const docListeners = new Map<string, Array<(e: unknown) => void>>();
    const winListeners = new Map<string, Array<(e: unknown) => void>>();
    const emit = (map: Map<string, Array<(e: unknown) => void>>, type: string, event: unknown) => {
      for (const fn of map.get(type) ?? []) fn(event);
    };

    const assignedUrls: string[] = [];
    const pushedUrls: string[] = [];
    const curMain = {
      className: "main",
      innerHTML: "<p>Alice Overview</p>",
      attrs: new Map<string, string>([["data-session-scope", scopeA]]),
      getAttribute(name: string) {
        return this.attrs.get(name) ?? null;
      },
      setAttribute(name: string, val: string) {
        this.attrs.set(name, val);
      },
      classList: { add() {}, remove() {} },
      querySelectorAll() {
        return [];
      },
      querySelector() {
        return null;
      },
    };
    const fakeLocation = {
      origin: ORIGIN,
      href: `${ORIGIN}/panel`,
      pathname: "/panel",
      search: "",
      hash: "",
      assign(url: string) {
        assignedUrls.push(url);
      },
      reload() {
        assignedUrls.push("reload");
      },
    };
    const fakeHistory = {
      replaceState(_s: unknown, _t: string, url: string) {
        const u = new URL(url, ORIGIN);
        fakeLocation.href = u.href;
        fakeLocation.pathname = u.pathname;
        fakeLocation.search = u.search;
        fakeLocation.hash = u.hash;
      },
      pushState(_s: unknown, _t: string, url: string) {
        pushedUrls.push(url);
        this.replaceState(_s, _t, url);
      },
    };
    const fakeDocument = {
      title: "unicorn — overview",
      activeElement: null,
      addEventListener(type: string, fn: (e: unknown) => void) {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
      querySelector(sel: string) {
        return sel === "main.main" ? curMain : null;
      },
      querySelectorAll() {
        return [];
      },
      getElementById() {
        return null;
      },
    };
    const fakeWindow = {
      addEventListener(type: string, fn: (e: unknown) => void) {
        const list = winListeners.get(type) ?? [];
        list.push(fn);
        winListeners.set(type, list);
      },
      matchMedia: () => ({ matches: true }),
      scrollTo() {},
    };
    class FakeDOMParser {
      parseFromString(html: string) {
        const scopeM = html.match(/data-session-scope="([^"]+)"/);
        const mainM = html.match(/<main[^>]*>([\s\S]*?)<\/main>/);
        const titleM = html.match(/<title>([^<]*)<\/title>/);
        const parsedMain = mainM
          ? {
              className: "main",
              innerHTML: mainM[1]!,
              getAttribute(name: string) {
                return name === "data-session-scope" ? (scopeM?.[1] ?? null) : null;
              },
            }
          : null;
        return {
          title: titleM?.[1] ?? "",
          querySelector(sel: string) {
            return sel === "main.main" ? parsedMain : null;
          },
        };
      }
    }

    let activeAccount: "A" | "B" = "A";
    const fetchedKeys: string[] = [];
    const fakeFetch = async (key: string) => {
      fetchedKeys.push(`${activeAccount}:${key}`);
      const scope = activeAccount === "A" ? scopeA : scopeB;
      const body = `<html><head><title>${activeAccount} ${key}</title></head><body><main class="main" data-session-scope="${scope}"><p>${activeAccount}:${key}</p></main></body></html>`;
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8", "x-unicorn-session-scope": scope },
      });
    };
    const storageMap = new Map<string, string>();
    const fakeLocalStorage = {
      setItem: (k: string, v: string) => storageMap.set(k, v),
      getItem: (k: string) => storageMap.get(k) ?? null,
    };

    const runShell = new Function("window", "document", "location", "history", "navigator", "fetch", "DOMParser", "localStorage", shellCode);
    runShell(fakeWindow, fakeDocument, fakeLocation, fakeHistory, {}, fakeFetch, FakeDOMParser, fakeLocalStorage);

    const makeLink = (pathname: string) => ({
      href: `${ORIGIN}${pathname}`,
      target: "",
      hasAttribute: () => false,
      closest(sel: string) {
        return sel === "a[href]" ? this : null;
      },
    });
    const flush = async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    };

    // 1. Repeated hover warmups are throttled; same-account click revalidates live and soft-navigates without full reload.
    const unitsLink = makeLink("/panel/units");
    emit(docListeners, "pointerenter", { target: unitsLink });
    emit(docListeners, "pointerenter", { target: unitsLink });
    await flush();
    expect(fetchedKeys).toEqual(["A:/panel/units"]);
    emit(docListeners, "click", { target: unitsLink, button: 0, defaultPrevented: false, preventDefault() {} });
    await flush();
    expect(fetchedKeys).toEqual(["A:/panel/units", "A:/panel/units"]);
    expect(curMain.innerHTML).toBe("<p>A:/panel/units</p>");
    expect(assignedUrls).toEqual([]);

    // 2. Hover /panel/changes under Account A (warms server/HTTP cache, does NOT cache HTML in JS memory).
    const changesLink = makeLink("/panel/changes");
    emit(docListeners, "pointerenter", { target: changesLink });
    await flush();
    expect(fetchedKeys).toEqual(["A:/panel/units", "A:/panel/units", "A:/panel/changes"]);

    // 3. Silent out-of-band cookie switch to Account B with ZERO blur/focus/visibilitychange/storage events!
    activeAccount = "B";

    // 4. Click /panel/changes -> softNavigate MUST still issue a live fetch under Account B's cookie,
    // detect scopeA !== scopeB, NEVER render Account A's prefetched HTML, and trigger full reload!
    emit(docListeners, "click", { target: changesLink, button: 0, defaultPrevented: false, preventDefault() {} });
    await flush();
    expect(fetchedKeys).toEqual(["A:/panel/units", "A:/panel/units", "A:/panel/changes", "B:/panel/changes"]);
    expect(curMain.innerHTML).toBe("<p>A:/panel/units</p>");
    expect(assignedUrls).toEqual([`${ORIGIN}/panel/changes`]);

    // 5. Cross-tab blur/visibilitychange/storage/focus also clears warmup cooldown and forces full reload on scope mismatch.
    const dueLink = makeLink("/panel/due");
    emit(winListeners, "blur", {});
    emit(docListeners, "visibilitychange", {});
    emit(winListeners, "storage", { key: "unicorn:auth-epoch" });
    emit(winListeners, "focus", {});
    emit(docListeners, "click", { target: dueLink, button: 0, defaultPrevented: false, preventDefault() {} });
    await flush();
    expect(curMain.innerHTML).toBe("<p>A:/panel/units</p>");
    expect(assignedUrls).toEqual([`${ORIGIN}/panel/changes`, `${ORIGIN}/panel/due`]);
  });

  it("structurally escapes <title> in renderPage without double-escaping, fixes extractPanelFragment entity order, and splits door vs app CSS", () => {
    const xssTitle = `Unicorn — </title><script>alert(1)</script> & 'ok' &lt;raw`;
    const html = renderPage({
      title: xssTitle,
      heading: "Search",
      active: "/panel/search",
      body: "<p>hello</p>",
    });
    expect(html).toContain("<title>Unicorn — &lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt; &amp; 'ok' &amp;lt;raw</title>");
    expect(html).not.toContain("</title><script>alert(1)</script>");
    expect(html).toContain('<a class="skip-link" href="#main">Skip to main content</a>');
    expect(html).toContain('id="main" tabindex="-1"');

    // extractPanelFragment restores exact original title without double-decoding &amp;lt;
    const frag = extractPanelFragment(html);
    expect(frag.title).toBe(xssTitle);

    // Door layout omits APP_CSS -> substantially smaller HTML than app layout
    const doorHtml = renderPage({ title: "Sign in", heading: "Sign in", active: "", layout: "door", body: "<form></form>" });
    const appHtml = renderPage({ title: "Overview", heading: "Overview", active: "/panel", layout: "app", body: "<p>hi</p>" });
    expect(doorHtml).not.toContain(".brief-body");
    expect(doorHtml).not.toContain(".board{");
    expect(doorHtml.length).toBeLessThan(appHtml.length - 8_000);
    expect(doorHtml).toContain("door-foot");

    // Non-popup auth form allows connect-src 'self' for DOOR_STATUS_SCRIPT and carries security headers
    const authRes = renderAuthForm({
      mode: "login",
      next: "/panel",
      signupOpen: true,
      needsCode: false,
      popup: false,
    });
    expect(authRes.headers.get("content-security-policy")).toContain("connect-src 'self'");
    expect(authRes.headers.get("permissions-policy")).toContain("camera=()");
    expect(authRes.headers.get("x-frame-options")).toBe("DENY");

    // Popup auth form uses static .banner (not ephemeral .notice)
    const popupRes = renderAuthForm({
      mode: "login",
      next: "/authorize?client_id=test",
      signupOpen: false,
      needsCode: false,
      popup: true,
    });
    expect(popupRes.headers.get("content-security-policy")).not.toContain("connect-src");
    return popupRes.text().then((popupHtml) => {
      expect(popupHtml).toContain('class="banner"');
      expect(popupHtml).not.toContain('class="notice"');
    });
  });

  it("reads ACCESS_SETTINGS_KEY ('access_login') for deployment.emailSignIn and bumps dataEpoch on saveDeadlineMark", async () => {
    const { db } = openMigratedDb();
    await db
      .prepare("INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)")
      .bind(
        ACCESS_SETTINGS_KEY,
        JSON.stringify({ teamDomain: "school.cloudflareaccess.com", aud: "aud-123", email: "student@school.edu" }),
        new Date().toISOString(),
      )
      .run();

    const env = {
      DB: db,
      ADMIN_TOKEN: "admin-secret-token",
      MCP_TOKEN: "mcp-secret-token",
      PUBLIC_URL: ORIGIN,
    } as unknown as Env;

    const bootRes = await defaultFetch(
      new Request(`${ORIGIN}/panel/api/bootstrap`, {
        headers: { authorization: `Basic ${btoa("unicorn:admin-secret-token")}` },
      }),
      env,
      { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext,
    );
    expect(bootRes.status).toBe(200);
    const boot = (await bootRes.json()) as { meta: { deployment?: { emailSignIn?: string | null } } };
    expect(boot.meta.deployment?.emailSignIn).toBe("student@school.edu");

    // saveDeadlineMark bumps dataEpoch for cache consistency
    const beforeEpoch = getTenantCache(db).dataEpoch;
    await saveDeadlineMark(db, "campus-moodle", "assessment:1", "done", new Date());
    expect(getTenantCache(db).dataEpoch).toBeGreaterThan(beforeEpoch);
  });

  it("guards TenantManager.openEntry against pendingDestroy/pendingClose races and guarantees closeEntry cleanup on close throw", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "unicorn-tm-race-"));
    try {
      const control = new ControlStore(new DatabaseSync(":memory:"), "s".repeat(40));
      const tenants = new TenantManager(
        DatabaseSync,
        control,
        { dataDir: dir, migrationsDir: MIGRATIONS_DIR, moodleBaseUrl: "https://learning.example" },
        control.kv(),
      );
      const acct = await control.createAccount("race@uni.edu", "correct-horse-99");
      const dbPath = tenants.tenantFilePath(acct.id)!;

      // 1. pendingClose while leased -> next acquire clears pendingClose and reuses handle (no duplicate open)
      const lease1 = tenants.acquire(acct.id);
      tenants.close(acct.id); // marks pendingClose since inUse === 1
      const lease2 = tenants.acquire(acct.id);
      expect(tenants.openCount()).toBe(1);
      lease1.release();
      expect(tenants.isOpen(acct.id)).toBe(true);
      lease2.release();
      expect(tenants.isOpen(acct.id)).toBe(true); // pendingClose was cleared by lease2!

      // 2. pendingDestroy while leased -> openEntry throws instead of opening duplicate handle
      const lease3 = tenants.acquire(acct.id);
      tenants.destroy(acct.id); // marks pendingDestroy since inUse === 1
      expect(() => tenants.database(acct.id)).toThrow(/being destroyed/i);
      lease3.release();
      expect(existsSync(dbPath)).toBe(false);
      expect(tenants.openCount()).toBe(0);

      // 3. closeEntry runs map cleanup + unlinkFiles in finally even when sqlite.close() throws
      const acct2 = await control.createAccount("throwclose@uni.edu", "correct-horse-99");
      const dbPath2 = tenants.tenantFilePath(acct2.id)!;
      tenants.database(acct2.id);
      const openMap = (tenants as unknown as { open: Map<string, { sqlite: { close: () => void } }> }).open;
      const entry = openMap.get(acct2.id)!;
      const realClose = entry.sqlite.close.bind(entry.sqlite);
      entry.sqlite.close = () => {
        realClose();
        throw new Error("simulated close failure");
      };
      expect(() => tenants.destroy(acct2.id)).toThrow("simulated close failure");
      expect(tenants.openCount()).toBe(0);
      expect(existsSync(dbPath2)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("caches and pre-compresses directoryAssets (br/gzip/304/HEAD), shares public cacheScope across cookies, fixes binary 304 Vary, and handles write backpressure", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "unicorn-assets-cache-"));
    try {
      mkdirSync(path.join(dir, "_next", "static", "chunks"), { recursive: true });
      const jsBody = `export const msg = "${"unicorn-fast-".repeat(250)}";\n`;
      const chunkFile = path.join(dir, "_next", "static", "chunks", "app-abc123.js");
      writeFileSync(chunkFile, jsBody, "utf8");
      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
      writeFileSync(path.join(dir, "logo.png"), pngBytes);

      const assets = directoryAssets(dir);

      // 1. Brotli pre-compression + exact Content-Length + Vary: Accept-Encoding
      const brRes = await assets.fetch(
        new Request(`${ORIGIN}/_next/static/chunks/app-abc123.js`, { headers: { "accept-encoding": "gzip, br" } }),
      );
      expect(brRes.status).toBe(200);
      expect(brRes.headers.get("content-encoding")).toBe("br");
      expect(brRes.headers.get("vary")).toBe("Accept-Encoding");
      expect(brRes.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      const brBuf = Buffer.from(await brRes.arrayBuffer());
      expect(Number(brRes.headers.get("content-length"))).toBe(brBuf.byteLength);
      expect(brotliDecompressSync(brBuf).toString("utf8")).toBe(jsBody);
      const etag = brRes.headers.get("etag")!;

      // 2. Gzip pre-compression negotiated directly from cache
      const gzRes = await assets.fetch(
        new Request(`${ORIGIN}/_next/static/chunks/app-abc123.js`, { headers: { "accept-encoding": "gzip" } }),
      );
      expect(gzRes.headers.get("content-encoding")).toBe("gzip");
      expect(gunzipSync(Buffer.from(await gzRes.arrayBuffer())).toString("utf8")).toBe(jsBody);

      // 3. HEAD matches GET headers exactly (including Content-Encoding and Content-Length)
      const headRes = await assets.fetch(
        new Request(`${ORIGIN}/_next/static/chunks/app-abc123.js`, { method: "HEAD", headers: { "accept-encoding": "br" } }),
      );
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("content-encoding")).toBe("br");
      expect(headRes.headers.get("content-length")).toBe(String(brBuf.byteLength));
      expect(await headRes.text()).toBe("");

      // 4. Immutable file served from memory with 304 on If-None-Match even without re-reading disk
      rmSync(chunkFile);
      const cached304 = await assets.fetch(
        new Request(`${ORIGIN}/_next/static/chunks/app-abc123.js`, { headers: { "if-none-match": etag, "accept-encoding": "br" } }),
      );
      expect(cached304.status).toBe(304);
      expect(cached304.headers.get("vary")).toBe("Accept-Encoding");

      // 5. Non-compressible PNG omits Content-Encoding and Vary: Accept-Encoding (both 200 and 304)
      const pngRes = await assets.fetch(new Request(`${ORIGIN}/logo.png`, { headers: { "accept-encoding": "br" } }));
      expect(pngRes.headers.get("content-encoding")).toBeNull();
      expect(pngRes.headers.get("vary")).toBeNull();
      const png304 = await assets.fetch(
        new Request(`${ORIGIN}/logo.png`, { headers: { "if-none-match": pngRes.headers.get("etag")!, "accept-encoding": "br" } }),
      );
      expect(png304.status).toBe(304);
      expect(png304.headers.get("vary")).toBeNull();

      // 6. sendResponse omits Vary: Accept-Encoding on non-compressible 304 responses
      const pngMockHeaders = new Map<string, string | string[]>();
      const pngMockRes = {
        setHeader(k: string, v: string | string[]) {
          pngMockHeaders.set(k.toLowerCase(), v);
        },
        writeHead() {
          return this;
        },
        end() {
          return this;
        },
      };
      await sendResponse(
        pngMockRes as unknown as ServerResponse,
        new Response(null, { status: 304, headers: { "content-type": "image/png", etag: '"abc"' } }),
        "br",
      );
      expect(pngMockHeaders.get("vary")).toBeUndefined();

      // 7. computeCacheScope shares public responses across different cookies/auth headers, isolates private ones
      const pubRes = new Response("hello", { headers: { "cache-control": "public, max-age=3600", "content-type": "application/javascript" } });
      const scopePubA = computeCacheScope("/app.js", { cookie: "s=alice", authorization: "Bearer a" }, pubRes);
      const scopePubB = computeCacheScope("/app.js", { cookie: "s=bob", authorization: "Bearer b" }, pubRes);
      expect(scopePubA).toBeTruthy();
      expect(scopePubA).toBe(scopePubB);

      const privRes = new Response("secret", { headers: { "cache-control": "private, no-cache", "content-type": "text/html" } });
      const scopePrivA = computeCacheScope("/panel", { cookie: "s=alice" }, privRes);
      const scopePrivB = computeCacheScope("/panel", { cookie: "s=bob" }, privRes);
      expect(scopePrivA).not.toBe(scopePrivB);

      // 8. Streaming backpressure: sendResponse awaits 'drain' when res.write() returns false
      let drainCb: (() => void) | null = null;
      const written: Uint8Array[] = [];
      let ended = false;
      const slowRes = {
        setHeader() {},
        writeHead() {
          return this;
        },
        write(chunk: Uint8Array) {
          written.push(chunk);
          return written.length > 1; // apply backpressure on first chunk
        },
        once(event: string, cb: () => void) {
          if (event === "drain") drainCb = cb;
          return this;
        },
        off() {
          return this;
        },
        end() {
          ended = true;
          return this;
        },
      };
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("chunk-1"));
          controller.enqueue(new TextEncoder().encode("chunk-2"));
          controller.close();
        },
      });
      const sendDone = sendResponse(
        slowRes as unknown as ServerResponse,
        new Response(stream, { headers: { "content-type": "text/event-stream" } }),
        "identity",
      );
      await new Promise((r) => setTimeout(r, 10));
      expect(written.length).toBe(1);
      expect(ended).toBe(false);
      expect(drainCb).not.toBeNull();
      drainCb!();
      await sendDone;
      expect(written.length).toBe(2);
      expect(ended).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("caches /panel/api/bootstrap and /panel/api/unit/:code with ETag/304/Server-Timing, avoids VAPID writes on GET, and injects __unicorn_boot before async <script>", async () => {
    const control = new ControlStore(new DatabaseSync(":memory:"), "s".repeat(40));
    const tenants = new TenantManager(DatabaseSync, control, { dataDir: ":memory:", migrationsDir: MIGRATIONS_DIR, moodleBaseUrl: "https://learning.example" }, control.kv());
    const app = createHostedApp({
      control,
      tenants,
      config: { publicUrl: ORIGIN, operator: "Test", repoUrl: "https://github.com/TuuHub/unicorn", signupOpen: true },
      log: () => undefined,
    });

    const signup = await app.fetch(
      new Request(`${ORIGIN}/signup`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ email: "boot@uni.edu", password: "correct-horse-99", next: "/panel" }).toString(),
      }),
    );
    const cookie = signup.headers.get("set-cookie")!.split(";")[0]!;
    const accountId = control.list()[0]!.id;
    const db = tenants.env(accountId).DB;

    // Seed one course + assessment so /panel/api/unit/FIT2004 has data
    const now = new Date().toISOString();
    await new Kernel(new D1ItemStore(db)).ingest([
      {
        source: "campus-moodle",
        id: "course:31001",
        kind: "course",
        title: "FIT2004 Algorithms - S2 2026",
        timestamp: now,
        url: "https://m/course/1",
        body: "",
        raw: { id: 31001, shortname: "FIT2004_S2_2026" },
        facets: [
          {
            type: "course-identity",
            data: { platform: "moodle", platformId: "31001", code: "FIT2004_S2_2026", status: "active", term: "S2 2026" },
            capabilities: [{ name: "has-visibility", primitive: "state", field: "status" }],
          },
        ],
      },
      {
        source: "campus-moodle",
        id: "a1",
        kind: "assessment",
        title: "A1",
        timestamp: now,
        url: "https://m/1",
        body: "",
        raw: {},
        facets: [{ type: "course-ref", data: { platform: "moodle", platformId: "31001", courseCode: "FIT2004" }, capabilities: [] }],
      },
    ]);
    await labelStructure(db);

    // Cold GET /panel/api/bootstrap -> 200 with weak ETag, private no-cache, Vary, Server-Timing, AND ZERO VAPID rows written!
    const boot1 = await app.fetch(new Request(`${ORIGIN}/panel/api/bootstrap`, { headers: { cookie } }));
    expect(boot1.status).toBe(200);
    const etag = boot1.headers.get("etag")!;
    expect(etag).toMatch(/^W\/"[0-9a-f]{32}"$/);
    expect(boot1.headers.get("cache-control")).toBe("private, no-cache");
    expect(boot1.headers.get("vary")).toContain("Cookie");
    expect(boot1.headers.get("server-timing")).toContain("bootstrap;");
    const bootJson = (await boot1.json()) as { notifications: { vapidPublicKey: string } };
    expect(bootJson.notifications.vapidPublicKey).toBe("");

    // Confirm ZERO VAPID keys were written to notification_channels during GET /panel/api/bootstrap or GET /panel
    const vapidRow = await db.prepare("SELECT id FROM notification_channels WHERE id = 'push_vapid'").first();
    expect(vapidRow).toBeNull();

    // Warm 200 hit + 304 hit -> ZERO tenant DB queries!
    const prepareSpy = vi.spyOn(db, "prepare");
    const bootWarm = await app.fetch(new Request(`${ORIGIN}/panel/api/bootstrap`, { headers: { cookie } }));
    expect(bootWarm.status).toBe(200);
    expect(bootWarm.headers.get("server-timing")).toContain('desc="hit"');
    const boot304 = await app.fetch(new Request(`${ORIGIN}/panel/api/bootstrap`, { headers: { cookie, "if-none-match": etag } }));
    expect(boot304.status).toBe(304);
    expect(prepareSpy).not.toHaveBeenCalled();

    // /panel/api/unit/FIT2004 also supports ETag/304 & epoch cache
    prepareSpy.mockRestore();
    const unit1 = await app.fetch(new Request(`${ORIGIN}/panel/api/unit/FIT2004`, { headers: { cookie } }));
    expect(unit1.status).toBe(200);
    const unitEtag = unit1.headers.get("etag")!;
    expect(unitEtag).toMatch(/^W\/"[0-9a-f]{32}"$/);
    const prepareSpy2 = vi.spyOn(db, "prepare");
    const unit304 = await app.fetch(new Request(`${ORIGIN}/panel/api/unit/FIT2004`, { headers: { cookie, "if-none-match": unitEtag } }));
    expect(unit304.status).toBe(304);
    expect(prepareSpy2).not.toHaveBeenCalled();
    prepareSpy2.mockRestore();

    // servePanelSpa injects __unicorn_boot BEFORE async <script src="..."> in <head> and forwards If-None-Match on .txt
    let templateFetches = 0;
    const fakeAssets: Fetcher = {
      async fetch(input: RequestInfo | URL) {
        const req = input instanceof Request ? input : new Request(String(input));
        const p = new URL(req.url).pathname;
        if (p === "/panel/index.html") {
          templateFetches += 1;
          if (req.headers.get("if-none-match") === '"spa-v1"') {
            return new Response(null, { status: 304, headers: { etag: '"spa-v1"' } });
          }
          return new Response(
            '<!doctype html><html><head><link rel="stylesheet" href="/a.css"><script src="/chunk.js" async></script></head><body><div id="root"></div></body></html>',
            { headers: { "content-type": "text/html; charset=utf-8", etag: '"spa-v1"' } },
          );
        }
        if (p === "/panel/units.txt") {
          if (req.headers.get("if-none-match") === '"rsc-v1"') {
            return new Response(null, { status: 304, headers: { etag: '"rsc-v1"' } });
          }
          return new Response("0:{}", { headers: { "content-type": "text/x-component", etag: '"rsc-v1"' } });
        }
        return new Response("Not found", { status: 404 });
      },
    } as unknown as Fetcher;

    const spaEnv = { ...tenants.env(accountId), ASSETS: fakeAssets } as unknown as Env;
    const authHeader = { authorization: `Basic ${btoa(`unicorn:${spaEnv.ADMIN_TOKEN}`)}` };
    const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext;
    const spa1 = await defaultFetch(new Request(`${ORIGIN}/panel`, { headers: authHeader }), spaEnv, ctx);
    expect(spa1.status).toBe(200);
    expect(spa1.headers.get("permissions-policy")).toContain("camera=()");
    expect(spa1.headers.get("x-frame-options")).toBe("DENY");
    const spaHtml = await spa1.text();
    const bootIdx = spaHtml.indexOf('<script id="__unicorn_boot"');
    const chunkIdx = spaHtml.indexOf('<script src="/chunk.js" async>');
    expect(bootIdx).toBeGreaterThan(-1);
    expect(chunkIdx).toBeGreaterThan(bootIdx);

    // Second SPA load sends If-None-Match and reuses cached split parts cleanly
    const spa2 = await defaultFetch(new Request(`${ORIGIN}/panel`, { headers: authHeader }), spaEnv, ctx);
    expect(spa2.status).toBe(200);
    expect(templateFetches).toBe(2);

    // .txt RSC payload forwards If-None-Match -> 304
    const rsc304 = await defaultFetch(
      new Request(`${ORIGIN}/panel/units.txt`, { headers: { ...authHeader, "if-none-match": '"rsc-v1"' } }),
      spaEnv,
      ctx,
    );
    expect(rsc304.status).toBe(304);

    // safeNext strips CR/LF/NUL control characters so login redirect cannot inject headers or open-redirect
    const crlfRes = await app.fetch(new Request(`${ORIGIN}/login?next=%2Fpanel%0d%0aSet-Cookie%3Aevil%3D1`, { headers: { cookie } }));
    expect(crlfRes.status).toBe(303);
    expect(crlfRes.headers.get("location")).toBe("/panel");
  });

  it("keeps src/horn.ts syntactically valid, leak-free, layout-thrash-free, and respectful of reduced motion & power efficiency", () => {
    const match = HORN_SCRIPT.match(/^<script data-cfasync="false">([\s\S]*)<\/script>$/);
    expect(match).not.toBeNull();
    const code = match![1]!;
    expect(() => new Function(code)).not.toThrow();

    // FRAG stays inside the IIFE (no global window.FRAG leak)
    expect(code.indexOf("var FRAG")).toBeGreaterThan(code.indexOf("(function ()"));

    // Power & startup optimizations present
    expect(code).toContain('powerPreference: "low-power"');
    expect(code).toContain("preserveDrawingBuffer: false");
    expect(code).toContain("requestIdleCallback");
    expect(code).toContain("IntersectionObserver");
    expect(code).toContain("saveData");
    expect(code).toContain("pointercancel");
    expect(code).toContain("reducedQuery.addEventListener");

    // Zero getBoundingClientRect calls inside hot render/pointer functions
    const hotSection = code.slice(code.indexOf("function readHorn()"), code.indexOf("function drawAscii()"));
    expect(hotSection).not.toContain("getBoundingClientRect");
    const pointerMoveIdx = code.indexOf('window.addEventListener("pointermove"');
    const pointerMoveBlock = code.slice(pointerMoveIdx, pointerMoveIdx + 450);
    expect(pointerMoveBlock).not.toContain("getBoundingClientRect");

    // Reduced-motion scroll still updates cached rects and renders a single aligned static frame
    const scrollIdx = code.indexOf('window.addEventListener("scroll"');
    const scrollBlock = code.slice(scrollIdx, scrollIdx + 350);
    expect(scrollBlock).not.toContain("if (reduced || scrollRaf)");
    expect(scrollBlock).toContain("measureRects()");
    expect(scrollBlock).toContain("renderStatic()");
    expect(code).toContain("tip.x < 0 || reduced");
  });

  it("converges concurrent VAPID creation via INSERT OR IGNORE and lets preloaded SSR notifications fetch VAPID key on first subscribe", async () => {
    const { db } = openMigratedDb();
    const adminToken = "vapid-test-admin-secret";

    // 1. Concurrent vapid() calls from two independent NotificationStore instances MUST converge on ONE key pair
    const storeA = new NotificationStore(db, adminToken);
    const storeB = new NotificationStore(db, adminToken);
    const [keysA, keysB] = await Promise.all([
      storeA.vapid(ORIGIN),
      storeB.vapid(ORIGIN),
    ]);
    expect(keysA.publicKey).toBe(keysB.publicKey);
    expect(keysA.privateKey).toBe(keysB.privateKey);
    const persisted = await new NotificationStore(db, adminToken).peekVapid();
    expect(persisted).toEqual(keysA);

    // 2. Preloaded SSR notifications page renders with empty data-key and zero VAPID DB writes,
    //    then client PUSH_SCRIPT fetches POST /panel/notifications/push/vapid on click and subscribes cleanly
    const { db: freshDb } = openMigratedDb();
    const freshRuntime = {
      db: freshDb,
      adminToken,
      timezone: "UTC",
      hosted: false,
      demo: false,
      now: () => new Date("2026-12-11T10:00:00Z"),
    } as unknown as PanelRuntime;

    const preloadRes = await renderNotificationsPage(freshRuntime, new URL(`${ORIGIN}/panel/notifications`), undefined, undefined, { readOnly: true });
    const preloadHtml = await preloadRes.text();
    expect(preloadHtml).toContain('data-key=""');
    expect(await freshDb.prepare("SELECT id FROM notification_channels WHERE id = 'webpush-vapid'").first()).toBeNull();

    const scripts = [...preloadHtml.matchAll(/<script data-cfasync="false">([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    const pushScriptCode = scripts.find((s) => s.includes("[data-push]"))!;
    expect(pushScriptCode).toBeTruthy();
    expect(() => new Function(pushScriptCode)).not.toThrow();

    const csrf = await computeCsrfToken(adminToken);
    const attrs: Record<string, string> = { "data-key": "", "data-csrf": csrf };
    const onListeners: Array<() => void> = [];
    const onBtn = {
      hidden: true,
      disabled: false,
      addEventListener(ev: string, cb: () => void) {
        if (ev === "click") onListeners.push(cb);
      },
    };
    const offBtn = { hidden: true, disabled: false, addEventListener() {} };
    const statusEl = { textContent: "" };
    const fakeBox = {
      getAttribute: (name: string) => attrs[name] ?? null,
      setAttribute: (name: string, val: string) => {
        attrs[name] = val;
      },
      querySelector(sel: string) {
        if (sel === "[data-push-on]") return onBtn;
        if (sel === "[data-push-off]") return offBtn;
        if (sel === "[data-push-status]") return statusEl;
        return null;
      },
    };
    let capturedAppKey: Uint8Array | null = null;
    const fakeSub = {
      endpoint: "https://fcm.googleapis.com/fcm/send/preloaded-sub-1",
      keys: { p256dh: "A".repeat(87), auth: "B".repeat(22) },
      toJSON() {
        return { endpoint: this.endpoint, keys: this.keys };
      },
    };
    const fetchedPaths: string[] = [];
    let reloaded = false;
    const fakeFetch = async (pathStr: string, init: RequestInit) => {
      fetchedPaths.push(pathStr);
      const form = new FormData();
      for (const [k, v] of new URLSearchParams(String(init.body))) form.append(k, v);
      return handleNotificationsPost(freshRuntime, pathStr, form, new URL(`${ORIGIN}${pathStr}`), true);
    };
    const fakeNotification = { permission: "default", requestPermission: async () => "granted" };
    const fakeWindow = { PushManager: function PushManager() {}, Notification: fakeNotification };
    const fakeDoc = { querySelector: (sel: string) => (sel === "[data-push]" ? fakeBox : null) };
    const fakeNav = {
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0",
      serviceWorker: {
        register: async () => ({
          pushManager: {
            getSubscription: async () => null,
            subscribe: async (opts: { applicationServerKey: Uint8Array }) => {
              capturedAppKey = opts.applicationServerKey;
              return fakeSub;
            },
          },
        }),
      },
    };
    const fakeLocation = {
      reload() {
        reloaded = true;
      },
    };

    const runPush = new Function(
      "window",
      "document",
      "navigator",
      "Notification",
      "fetch",
      "location",
      pushScriptCode,
    );
    runPush(fakeWindow, fakeDoc, fakeNav, fakeNotification, fakeFetch, fakeLocation);
    await new Promise((r) => setTimeout(r, 15));
    expect(onBtn.hidden).toBe(false);
    expect(onListeners).toHaveLength(1);

    // Click "Turn on in this browser" with initially empty data-key=""
    onListeners[0]!();
    for (let i = 0; i < 40 && !reloaded; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }

    expect(fetchedPaths).toEqual(["/panel/notifications/push/vapid", "/panel/notifications/push/subscribe"]);
    expect(attrs["data-key"].length).toBeGreaterThan(80);
    expect(capturedAppKey).toBeInstanceOf(Uint8Array);
    expect(capturedAppKey!.byteLength).toBe(65);
    expect(reloaded).toBe(true);
    const savedSubs = await new NotificationStore(freshDb, adminToken).subscriptions();
    expect(savedSubs.map((s) => s.endpoint)).toEqual(["https://fcm.googleapis.com/fcm/send/preloaded-sub-1"]);

    // 3. Error case: when /panel/notifications/push/vapid fails (e.g. demo 403), button re-enables and subscribe is never called
    const demoRuntime = { ...freshRuntime, demo: true } as unknown as PanelRuntime;
    const demoAttrs: Record<string, string> = { "data-key": "", "data-csrf": csrf };
    const demoOnListeners: Array<() => void> = [];
    const demoOnBtn = {
      hidden: true,
      disabled: false,
      addEventListener(ev: string, cb: () => void) {
        if (ev === "click") demoOnListeners.push(cb);
      },
    };
    const demoStatusEl = { textContent: "" };
    const demoBox = {
      getAttribute: (name: string) => demoAttrs[name] ?? null,
      setAttribute: (name: string, val: string) => {
        demoAttrs[name] = val;
      },
      querySelector(sel: string) {
        if (sel === "[data-push-on]") return demoOnBtn;
        if (sel === "[data-push-off]") return { hidden: true, disabled: false, addEventListener() {} };
        if (sel === "[data-push-status]") return demoStatusEl;
        return null;
      },
    };
    let subscribeCalledOnError = false;
    runPush(
      fakeWindow,
      { querySelector: (sel: string) => (sel === "[data-push]" ? demoBox : null) },
      {
        userAgent: fakeNav.userAgent,
        serviceWorker: {
          register: async () => ({
            pushManager: {
              getSubscription: async () => null,
              subscribe: async () => {
                subscribeCalledOnError = true;
                return fakeSub;
              },
            },
          }),
        },
      },
      fakeNotification,
      async (pathStr: string, init: RequestInit) => {
        const form = new FormData();
        for (const [k, v] of new URLSearchParams(String(init.body))) form.append(k, v);
        return handleNotificationsPost(demoRuntime, pathStr, form, new URL(`${ORIGIN}${pathStr}`), true);
      },
      fakeLocation,
    );
    await new Promise((r) => setTimeout(r, 15));
    demoOnListeners[0]!();
    await new Promise((r) => setTimeout(r, 30));
    expect(subscribeCalledOnError).toBe(false);
    expect(demoOnBtn.disabled).toBe(false);
    expect(demoStatusEl.textContent).toBe("Couldn't turn it on. Try again.");
  });

  it("prevents stale bootstrap cache poisoning across buildPanelRuntime and re-checks epoch in tryServePanelSpaCached", async () => {
    const { db } = openMigratedDb();
    const repo = new D1SettingsRepository(db);
    await repo.save({
      retentionDays: 180,
      syncEnabled: true,
      timezone: "UTC",
      gmailDomains: [],
      gmailAllowlist: [],
      disabledSources: [],
      addedSources: [],
      gradeScale: "percent",
    });

    const env = {
      DB: db,
      ADMIN_TOKEN: "stale-epoch-secret",
      MCP_TOKEN: "mcp-secret",
      HOSTED: "1",
    } as unknown as Env;
    const authHeader = { authorization: `Basic ${btoa("unicorn:stale-epoch-secret")}` };
    const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext;

    // 1. Mutate timezone from UTC -> Asia/Tokyo mid-flight inside buildPanelRuntime's D1 batch read.
    const origBatch = db.batch.bind(db);
    let injected = false;
    const batchSpy = vi.spyOn(db, "batch").mockImplementation(async (stmts) => {
      const res = await origBatch(stmts);
      if (!injected) {
        injected = true;
        await repo.save({
          retentionDays: 180,
          syncEnabled: true,
          timezone: "Asia/Tokyo",
          gmailDomains: [],
          gmailAllowlist: [],
          disabledSources: [],
          addedSources: [],
          gradeScale: "percent",
        });
      }
      return res;
    });

    const boot1 = await defaultFetch(new Request(`${ORIGIN}/panel/api/bootstrap`, { headers: authHeader }), env, ctx);
    batchSpy.mockRestore();
    expect(boot1.status).toBe(200);
    // Response 1 ran with stale runtime timezone ("UTC"), but MUST NOT poison cache under the newer epoch!
    const boot2 = await defaultFetch(new Request(`${ORIGIN}/panel/api/bootstrap`, { headers: authHeader }), env, ctx);
    expect(boot2.status).toBe(200);
    expect(boot2.headers.get("server-timing")).toContain('desc="miss"');
    const boot2Json = (await boot2.json()) as { meta: { timezone: string } };
    expect(boot2Json.meta.timezone).toBe("Asia/Tokyo");

    // 3rd call hits the freshly cached Asia/Tokyo bootstrap
    const boot3 = await defaultFetch(new Request(`${ORIGIN}/panel/api/bootstrap`, { headers: authHeader }), env, ctx);
    expect(boot3.headers.get("server-timing")).toContain('desc="hit"');

    // 2. tryServePanelSpaCached must abort warm hit if a mutation occurs while awaiting the HTML template asset
    let mutateOnce = true;
    const mutatingAssets: Fetcher = {
      async fetch(input: RequestInfo | URL) {
        const req = input instanceof Request ? input : new Request(String(input));
        if (new URL(req.url).pathname === "/panel/index.html") {
          if (mutateOnce) {
            mutateOnce = false;
            await repo.save({
              retentionDays: 180,
              syncEnabled: true,
              timezone: "Europe/London",
              gmailDomains: [],
              gmailAllowlist: [],
              disabledSources: [],
              addedSources: [],
              gradeScale: "percent",
            });
          }
          return new Response("<!doctype html><html><head><script src='/a.js' async></script></head><body></body></html>", {
            headers: { "content-type": "text/html; charset=utf-8", etag: '"v1"' },
          });
        }
        return new Response("Not found", { status: 404 });
      },
    } as unknown as Fetcher;

    const spaRes = await defaultFetch(
      new Request(`${ORIGIN}/panel`, { headers: authHeader }),
      { ...env, ASSETS: mutatingAssets } as unknown as Env,
      ctx,
    );
    expect(spaRes.status).toBe(200);
    const spaHtml = await spaRes.text();
    expect(spaHtml).toContain('"timezone":"Europe/London"');
    expect(spaHtml).not.toContain('"timezone":"Asia/Tokyo"');
  });

  it("matches encoded unit API paths identically on cold and warm caches (/panel/api/unit/%46IT2004)", async () => {
    const { db } = openMigratedDb();
    const now = new Date().toISOString();
    await new Kernel(new D1ItemStore(db)).ingest([
      {
        source: "campus-moodle",
        id: "course:4001",
        kind: "course",
        title: "FIT2004 Algorithms",
        timestamp: now,
        url: "https://m/course/4001",
        body: "",
        raw: { id: 4001, shortname: "FIT2004_S2_2026" },
        facets: [
          {
            type: "course-identity",
            data: { platform: "moodle", platformId: "4001", code: "FIT2004_S2_2026", status: "active", term: "S2 2026" },
            capabilities: [{ name: "has-visibility", primitive: "state", field: "status" }],
          },
        ],
      },
    ]);
    await labelStructure(db);

    const env = { DB: db, ADMIN_TOKEN: "unit-parity-secret", MCP_TOKEN: "mcp", HOSTED: "1" } as unknown as Env;
    const authHeader = { authorization: `Basic ${btoa("unicorn:unit-parity-secret")}` };
    const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext;

    // Cold request with percent-encoded 'F' (%46) MUST return 200 (not 404!)
    const coldEncoded = await defaultFetch(new Request(`${ORIGIN}/panel/api/unit/%46IT2004`, { headers: authHeader }), env, ctx);
    expect(coldEncoded.status).toBe(200);
    expect(((await coldEncoded.json()) as { unit: { code: string } }).unit.code).toBe("FIT2004");

    // Warm request with percent-encoded 'F' (%46) hits cache identically
    const warmEncoded = await defaultFetch(new Request(`${ORIGIN}/panel/api/unit/%46IT2004`, { headers: authHeader }), env, ctx);
    expect(warmEncoded.status).toBe(200);
    expect(warmEncoded.headers.get("server-timing")).toContain('desc="hit"');

    // Invalid/malformed encoded unit segments return 404 consistently on both warm and cold caches
    for (const bad of ["/panel/api/unit/FIT%2F2004", "/panel/api/unit/%ZZ", "/panel/api/unit/A"]) {
      const res = await defaultFetch(new Request(`${ORIGIN}${bad}`, { headers: authHeader }), env, ctx);
      expect(res.status, bad).toBe(404);
    }
  });

  it("lazily compresses directoryAssets only on negotiated GETs, enforces byte-bounded eviction, and cancels upstream reader on client disconnect", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "unicorn-assets-lazy-"));
    try {
      mkdirSync(path.join(dir, "_next", "static", "chunks"), { recursive: true });
      mkdirSync(path.join(dir, "panel"), { recursive: true });
      const bodyA = `export const a = "${"alpha-payload-".repeat(220)}";\n`; // ~3.1 KiB
      const bodyB = `export const b = "${"bravo-payload-".repeat(220)}";\n`; // ~3.1 KiB
      const htmlBody = `<!doctype html><html><head></head><body>${"<p>panel</p>".repeat(150)}</body></html>`;
      const fileA = path.join(dir, "_next", "static", "chunks", "a.js");
      const fileB = path.join(dir, "_next", "static", "chunks", "b.js");
      const htmlFile = path.join(dir, "panel", "index.html");
      writeFileSync(fileA, bodyA, "utf8");
      writeFileSync(fileB, bodyB, "utf8");
      writeFileSync(htmlFile, htmlBody, "utf8");

      // 1. Cold HEAD does NOT compress (returns raw length without content-encoding, while still emitting Vary)
      const assets = directoryAssets(dir, { maxBytes: 4_500 });
      const coldHead = await assets.fetch(
        new Request(`${ORIGIN}/_next/static/chunks/a.js`, { method: "HEAD", headers: { "accept-encoding": "br, gzip" } }),
      );
      expect(coldHead.status).toBe(200);
      expect(coldHead.headers.get("content-encoding")).toBeNull();
      expect(Number(coldHead.headers.get("content-length"))).toBe(Buffer.byteLength(bodyA));
      expect(coldHead.headers.get("vary")).toBe("Accept-Encoding");

      // 2. Identity GET (internal SPA template read) returns raw HTML without compressing
      const spaTemplateRes = await assets.fetch(new Request(`${ORIGIN}/panel/index.html`));
      expect(spaTemplateRes.status).toBe(200);
      expect(spaTemplateRes.headers.get("content-encoding")).toBeNull();
      expect(await spaTemplateRes.text()).toBe(htmlBody);

      // 3. Negotiated GET lazily computes Brotli (q5) and caches it; subsequent HEAD reuses cached br headers
      const brGet = await assets.fetch(
        new Request(`${ORIGIN}/_next/static/chunks/a.js`, { headers: { "accept-encoding": "br" } }),
      );
      expect(brGet.status).toBe(200);
      expect(brGet.headers.get("content-encoding")).toBe("br");
      const brBytes = Buffer.from(await brGet.arrayBuffer());
      expect(brotliDecompressSync(brBytes).toString("utf8")).toBe(bodyA);
      const warmHead = await assets.fetch(
        new Request(`${ORIGIN}/_next/static/chunks/a.js`, { method: "HEAD", headers: { "accept-encoding": "br" } }),
      );
      expect(warmHead.headers.get("content-encoding")).toBe("br");
      expect(warmHead.headers.get("content-length")).toBe(String(brBytes.byteLength));

      // 4. Byte budget (4_500 bytes): loading b.js (~3.1 KiB) evicts a.js (~3.2 KiB) so cache stays within budget
      const bGet = await assets.fetch(
        new Request(`${ORIGIN}/_next/static/chunks/b.js`, { headers: { "accept-encoding": "gzip" } }),
      );
      expect(bGet.status).toBe(200);
      expect(bGet.headers.get("content-encoding")).toBe("gzip");
      expect(gunzipSync(Buffer.from(await bGet.arrayBuffer())).toString("utf8")).toBe(bodyB);

      rmSync(fileA);
      rmSync(fileB);
      // a.js was evicted by byte budget -> 404 now that disk file is gone; b.js stays cached -> 200!
      expect((await assets.fetch(new Request(`${ORIGIN}/_next/static/chunks/a.js`))).status).toBe(404);
      expect((await assets.fetch(new Request(`${ORIGIN}/_next/static/chunks/b.js`))).status).toBe(200);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // 5. sendResponse breaks immediately on already-closed response after write()=false and cancels upstream reader
    let cancelledA = false;
    const streamA = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode("chunk"));
      },
      cancel() {
        cancelledA = true;
      },
    });
    const closedRes = {
      destroyed: false,
      writableEnded: false,
      closed: false,
      writeHead() {
        return this;
      },
      write() {
        this.destroyed = true;
        this.closed = true;
        return false; // would hang forever if listener registered after close!
      },
      once() {
        if (this.destroyed || this.closed) {
          throw new Error("must not register drain/close listener after response is already destroyed");
        }
        return this;
      },
      off() {
        return this;
      },
      end() {
        this.writableEnded = true;
        return this;
      },
    };
    await sendResponse(
      closedRes as unknown as ServerResponse,
      new Response(streamA, { headers: { "content-type": "text/event-stream" } }),
      "identity",
    );
    expect(cancelledA).toBe(true);

    // 6. sendResponse cancels upstream reader and cleans up listeners when 'close' fires mid-backpressure
    let cancelledB = false;
    let readsB = 0;
    const streamB = new ReadableStream<Uint8Array>({
      pull(controller) {
        readsB += 1;
        controller.enqueue(new TextEncoder().encode(`chunk-${readsB}`));
      },
      cancel() {
        cancelledB = true;
      },
    });
    const listeners = new Map<string, Set<() => void>>();
    const abortingRes = {
      destroyed: false,
      writableEnded: false,
      closed: false,
      writeHead() {
        return this;
      },
      write() {
        return false;
      },
      once(event: string, cb: () => void) {
        const set = listeners.get(event) ?? new Set();
        set.add(cb);
        listeners.set(event, set);
        return this;
      },
      off(event: string, cb: () => void) {
        listeners.get(event)?.delete(cb);
        return this;
      },
      end() {
        this.writableEnded = true;
        return this;
      },
    };
    const sendB = sendResponse(
      abortingRes as unknown as ServerResponse,
      new Response(streamB, { headers: { "content-type": "text/event-stream" } }),
      "identity",
    );
    await new Promise((r) => setTimeout(r, 10));
    abortingRes.closed = true;
    for (const cb of [...(listeners.get("close") ?? [])]) cb();
    await sendB;
    expect(cancelledB).toBe(true);
    expect(listeners.get("drain")?.size ?? 0).toBe(0);
    expect(listeners.get("close")?.size ?? 0).toBe(0);
    expect(listeners.get("error")?.size ?? 0).toBe(0);
    expect(bumpDataEpoch).toBeTypeOf("function");
  });
});
