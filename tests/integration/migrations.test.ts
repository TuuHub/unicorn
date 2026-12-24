import { describe, expect, it } from "vitest";
import {
  applyMigrationFile,
  createTestDb,
  listMigrationFiles,
  openRawSqlite,
} from "../support/sqlite-d1";
import { wrapSqliteD1 } from "../../scripts/support/sqlite-d1";
import { ItemReader } from "../../src/items";

describe("migrations", () => {
  it("applies the full chain and produces the expected schema", async () => {
    const db = await createTestDb();
    const tables = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all<{ name: string }>();
    const names = tables.results.map((row) => row.name);
    for (const expected of ["items", "facets", "changes", "briefs", "plans", "plugin_manifests", "settings", "oauth_tokens", "agent_notes", "relations", "items_fts"]) {
      expect(names).toContain(expected);
    }
    // ADR-0034: the brain's tables are gone.
    for (const removed of ["agent_jobs", "agent_job_runs", "agent_conversations", "agent_messages", "agent_turn_results", "notifications_outbox", "events"]) {
      expect(names).not.toContain(removed);
    }

    const triggers = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
      .all<{ name: string }>();
    expect(triggers.results.map((row) => row.name)).toEqual([
      "items_fts_delete",
      "items_fts_insert",
      "items_fts_update",
    ]);
  });

  it("0019 splits memory v2 notes into entries with ids, keeping order and authorship", async () => {
    const sqlite = await openRawSqlite();
    const files = listMigrationFiles();
    const before = files.slice(0, files.findIndex((file) => file.includes("0019_memory_items")));
    for (const file of before) applyMigrationFile(sqlite, file);
    const insert = sqlite.prepare("INSERT INTO agent_notes (domain, content, updated_at) VALUES (?, ?, ?)");
    insert.run("user", "Second-year IT student\n§\nPrefers replies in 中文\nand short ones", "2026-11-01T00:00:00.000Z");
    insert.run("corrections", "- [2026-10-01] Quizzes don't count\n- [2026-10-02] No reminders on Sundays", "2026-10-02T00:00:00.000Z");
    applyMigrationFile(sqlite, files.find((file) => file.includes("0019_memory_items"))!);
    const db = wrapSqliteD1(sqlite);

    const rows = await db.prepare("SELECT id, store, content, author, position FROM memory_items ORDER BY store, position").all<{ id: string; store: string; content: string; author: string; position: number }>();
    expect(rows.results.map((row) => [row.store, row.content, row.author])).toEqual([
      ["corrections", "- [2026-10-01] Quizzes don't count", "user"],
      ["corrections", "- [2026-10-02] No reminders on Sundays", "user"],
      ["user", "Second-year IT student", "agent"],
      ["user", "Prefers replies in 中文\nand short ones", "agent"],
    ]);
    expect(rows.results.every((row) => /^m_[0-9a-f]{8}$/.test(row.id))).toBe(true);
    const history = await db.prepare("SELECT COUNT(*) AS n FROM memory_history WHERE op = 'add'").first<{ n: number }>();
    expect(history?.n).toBe(4);
    const hit = await db.prepare("SELECT m.content FROM memory_items_fts JOIN memory_items m ON m.rowid = memory_items_fts.rowid WHERE memory_items_fts MATCH ?").bind('"Sunday"').all<{ content: string }>();
    expect(hit.results).toHaveLength(1);
  });

  it("0020 and 0021 upgrade a database that already applied the shipped 0019, keeping ids, evidence and history", async () => {
    const sqlite = await openRawSqlite();
    const files = listMigrationFiles();
    const upTo0019 = files.slice(0, files.findIndex((file) => file.includes("0020_memory_v4")));
    for (const file of upTo0019) applyMigrationFile(sqlite, file);
    sqlite.exec(`
      INSERT INTO memory_items (id, store, content, course, importance, evidence, position, author, created_at, updated_at)
      VALUES ('m_00000001', 'notes', 'FIT2004 A2 due Friday', 'FIT2004', 4, 'campus-moodle:assessment:7', 0, 'agent', '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
      INSERT INTO memory_items (id, store, content, position, author, created_at, updated_at, deleted_at)
      VALUES ('m_00000002', 'notes', 'Old follow-up', 1, 'agent', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-20T00:00:00.000Z');
      INSERT INTO memory_history (item_id, store, op, after_json, author, at)
      VALUES ('m_00000001', 'notes', 'add', '{}', 'agent', '2026-12-01T00:00:00.000Z');
    `);
    applyMigrationFile(sqlite, files.find((file) => file.includes("0020_memory_v4"))!);
    // 0020 rebuilt the FTS index with tags; 0021 drops it and the unused embeddings table.
    sqlite.exec("UPDATE memory_items SET tags_json = '[\"deadline\"]' WHERE id = 'm_00000001'");
    applyMigrationFile(sqlite, files.find((file) => file.includes("0021_memory_search_in_worker"))!);
    sqlite.exec("UPDATE memory_items SET content = 'FIT2004 A2 due Monday' WHERE id = 'm_00000001'");
    const db = wrapSqliteD1(sqlite);

    const live = await db.prepare("SELECT id, tags_json, content_verified_at, valid_from, valid_to FROM memory_items ORDER BY id").all<{ id: string; tags_json: string; content_verified_at: string; valid_from: string; valid_to: string | null }>();
    expect(live.results).toEqual([
      { id: "m_00000001", tags_json: '["deadline"]', content_verified_at: "2026-12-02T00:00:00.000Z", valid_from: "2026-12-01T00:00:00.000Z", valid_to: null },
      { id: "m_00000002", tags_json: "[]", content_verified_at: "2026-11-01T00:00:00.000Z", valid_from: "2026-11-01T00:00:00.000Z", valid_to: "2026-11-20T00:00:00.000Z" },
    ]);
    const evidence = await db.prepare("SELECT memory_id, source, item_id FROM memory_evidence").all();
    expect(evidence.results).toEqual([{ memory_id: "m_00000001", source: "campus-moodle", item_id: "assessment:7" }]);

    const history = await db.prepare("SELECT seq, item_id, op FROM memory_history").all();
    expect(history.results).toEqual([{ seq: 1, item_id: "m_00000001", op: "add" }]);
    sqlite.exec("INSERT INTO memory_history (item_id, store, op, author, at) VALUES ('m_00000002', 'notes', 'supersede', 'agent', '2026-12-03T00:00:00.000Z')");
    const next = await db.prepare("SELECT seq FROM memory_history WHERE op = 'supersede'").first<{ seq: number }>();
    expect(next?.seq).toBe(2);

    const dropped = await db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'memory_items_fts%' OR name = 'memory_embeddings'").all();
    expect(dropped.results).toEqual([]);
  });

  it("0025 turns importance 5 into a user pin and leaves every other entry unpinned", async () => {
    const sqlite = await openRawSqlite();
    const files = listMigrationFiles();
    const before0025 = files.slice(0, files.findIndex((file) => file.includes("0025_memory_pinned")));
    for (const file of before0025) applyMigrationFile(sqlite, file);
    sqlite.exec(`
      INSERT INTO memory_items (id, store, content, importance, position, author, created_at, updated_at)
      VALUES ('m_00000001', 'notes', 'Standing rule: no quizzes count in FIT2099', 5, 0, 'user', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'),
             ('m_00000002', 'notes', 'Studies with Alex on Tuesdays', 4, 1, 'agent', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'),
             ('m_00000003', 'notes', 'Likes long walks', 1, 2, 'agent', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    `);
    applyMigrationFile(sqlite, files.find((file) => file.includes("0025_memory_pinned"))!);
    const db = wrapSqliteD1(sqlite);
    const rows = await db.prepare("SELECT id, pinned FROM memory_items ORDER BY id").all<{ id: string; pinned: number }>();
    expect(rows.results).toEqual([
      { id: "m_00000001", pinned: 1 },
      { id: "m_00000002", pinned: 0 },
      { id: "m_00000003", pinned: 0 },
    ]);
    // New rows need no importance: the old column keeps its default.
    sqlite.exec("INSERT INTO memory_items (id, store, content, position, author, created_at, updated_at) VALUES ('m_00000004', 'notes', 'x', 3, 'agent', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z')");
    expect(await db.prepare("SELECT pinned FROM memory_items WHERE id = 'm_00000004'").first<{ pinned: number }>()).toEqual({ pinned: 0 });
  });

  it("0012 copies existing v1 events into v2 changes, preserving old type names and item state", async () => {
    const sqlite = await openRawSqlite();
    const files = listMigrationFiles();
    // Only what precedes 0012: later migrations (e.g. 0015) depend on it.
    const preMemoryLayer = files.slice(0, files.findIndex((file) => file.includes("0012")));
    const memoryLayerMigration = files.find((file) => file.includes("0012"));
    if (!memoryLayerMigration) {
      throw new Error("expected a 0012 migration file to exist");
    }
    for (const file of preMemoryLayer) {
      applyMigrationFile(sqlite, file);
    }

    // Seed the pre-0012 schema directly: one item, and two v1 events against
    // it using the old type vocabulary (item.created, capability.changed).
    sqlite.exec(`
      INSERT INTO items (source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at)
      VALUES ('campus-moodle', 'assessment:1', 'assessment', 'Assignment 1', '2026-01-01T00:00:00.000Z', 'https://x/1', NULL, '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

      INSERT INTO events (id, type, source, item_id, primitive, capability, facet_type, field, before_json, after_json, changed_fields_json, created_at)
      VALUES ('evt-1', 'item.created', 'campus-moodle', 'assessment:1', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '2026-01-01T00:00:00.000Z');

      INSERT INTO events (id, type, source, item_id, primitive, capability, facet_type, field, before_json, after_json, changed_fields_json, created_at)
      VALUES ('evt-2', 'capability.changed', 'campus-moodle', 'assessment:1', 'temporal', 'has-deadline', 'deadline', 'dueAt', '"2026-01-05T00:00:00.000Z"', '"2026-01-10T00:00:00.000Z"', NULL, '2026-01-02T00:00:00.000Z');
    `);

    applyMigrationFile(sqlite, memoryLayerMigration);
    const db = wrapSqliteD1(sqlite);

    const changes = await db
      .prepare("SELECT type, source, item_id, kind, title, url, field, before_json, after_json FROM changes ORDER BY seq")
      .all<{
        type: string;
        source: string;
        item_id: string;
        kind: string;
        title: string;
        url: string | null;
        field: string | null;
        before_json: string | null;
        after_json: string | null;
      }>();

    expect(changes.results).toEqual([
      {
        type: "item.created", // old v1 name kept verbatim; ADR-0036 does not retype history
        source: "campus-moodle",
        item_id: "assessment:1",
        kind: "assessment",
        title: "Assignment 1",
        url: "https://x/1",
        field: null,
        before_json: null,
        after_json: null,
      },
      {
        type: "capability.changed",
        source: "campus-moodle",
        item_id: "assessment:1",
        kind: "assessment",
        title: "Assignment 1",
        url: "https://x/1",
        field: "dueAt",
        before_json: '"2026-01-05T00:00:00.000Z"',
        after_json: '"2026-01-10T00:00:00.000Z"',
      },
    ]);

    const tables = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'events'").all();
    expect(tables.results).toHaveLength(0);
  });

  it("0012 rebuilds briefs without the closed kind CHECK, preserving existing rows", async () => {
    const sqlite = await openRawSqlite();
    const files = listMigrationFiles();
    // Only what precedes 0012: later migrations (e.g. 0015) depend on it.
    const preMemoryLayer = files.slice(0, files.findIndex((file) => file.includes("0012")));
    const memoryLayerMigration = files.find((file) => file.includes("0012"));
    if (!memoryLayerMigration) {
      throw new Error("expected a 0012 migration file to exist");
    }
    for (const file of preMemoryLayer) {
      applyMigrationFile(sqlite, file);
    }

    sqlite.exec(`
      INSERT INTO briefs (id, kind, subject, title, body, created_at)
      VALUES ('brief-1', 'digest', 'me', 'Daily digest', 'body', '2026-01-01T00:00:00.000Z');
    `);

    applyMigrationFile(sqlite, memoryLayerMigration);
    const db = wrapSqliteD1(sqlite);

    const preserved = await db.prepare("SELECT id, kind FROM briefs WHERE id = 'brief-1'").first<{ id: string; kind: string }>();
    expect(preserved).toEqual({ id: "brief-1", kind: "digest" });

    // A kind outside the old CHECK's fixed list must now be insertable —
    // routines write their own brief kinds (e.g. "routine:<kind>:<key>" ids
    // with arbitrary kinds) once the closed CHECK is gone.
    await db
      .prepare("INSERT INTO briefs (id, kind, subject, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind("brief-2", "routine-custom-kind", "me", "t", "b", "2026-01-02T00:00:00.000Z")
      .run();
    const custom = await db.prepare("SELECT kind FROM briefs WHERE id = 'brief-2'").first("kind");
    expect(custom).toBe("routine-custom-kind");
  });

  it("keeps items_fts in sync on insert/delete, but not on a bucket/labeled_by-only update", async () => {
    const db = await createTestDb();
    await db
      .prepare(
        "INSERT INTO items (source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      )
      .bind("s", "1", "assessment", "Assignment One", "2026-01-01T00:00:00.000Z", null, "some body text", "{}", "now", "now")
      .run();

    const matched = await db
      .prepare("SELECT i.item_id FROM items_fts JOIN items i ON i.rowid = items_fts.rowid WHERE items_fts MATCH ?")
      .bind('"Assignment"')
      .all<{ item_id: string }>();
    expect(matched.results.map((r) => r.item_id)).toEqual(["1"]);

    // Structural labelling only ever touches course/bucket/labeled_by — must
    // not re-index (migration 0012's trigger is scoped to title/body only).
    await db.prepare("UPDATE items SET bucket = 'course/FIT2004/general', labeled_by = 'structure' WHERE item_id = '1'").run();
    const stillMatched = await db.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH ?").bind('"Assignment"').all();
    expect(stillMatched.results).toHaveLength(1);

    // A real title edit does re-index.
    await db.prepare("UPDATE items SET title = 'Renamed Task' WHERE item_id = '1'").run();
    const oldTitleGone = await db.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH ?").bind('"Assignment"').all();
    expect(oldTitleGone.results).toHaveLength(0);
    const newTitleFound = await db.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH ?").bind('"Renamed"').all();
    expect(newTitleFound.results).toHaveLength(1);

    await db.prepare("DELETE FROM items WHERE item_id = '1'").run();
    const goneAfterDelete = await db.prepare("SELECT rowid FROM items_fts WHERE items_fts MATCH ?").bind('"Renamed"').all();
    expect(goneAfterDelete.results).toHaveLength(0);
  });
  it("0015 converges a drifted, unscoped FTS update trigger and skips no-op title/body writes", async () => {
    const sqlite = await openRawSqlite();
    const files = listMigrationFiles();
    for (const file of files.filter((name) => !name.includes("0015"))) {
      applyMigrationFile(sqlite, file);
    }
    // Production applied 0012 before its trigger was scoped: reproduce that.
    sqlite.exec(`
      DROP TRIGGER items_fts_update;
      CREATE TRIGGER items_fts_update AFTER UPDATE ON items BEGIN
        INSERT INTO items_fts(items_fts, rowid, title, body) VALUES ('delete', old.rowid, old.title, old.body);
        INSERT INTO items_fts(rowid, title, body) VALUES (new.rowid, new.title, new.body);
      END;
    `);
    applyMigrationFile(sqlite, files.find((name) => name.includes("0015"))!);

    sqlite.exec(`
      INSERT INTO items (source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at)
      VALUES ('s', '1', 'thread', 'Assignment One', '2026-01-01T00:00:00.000Z', NULL, 'body', '{}', 'now', 'now');
    `);
    const totalChanges = () => (sqlite.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
    const writesFor = (sql: string) => {
      const before = totalChanges();
      sqlite.exec(sql);
      return totalChanges() - before;
    };

    // Only the items row itself is written — the FTS trigger stays quiet.
    expect(writesFor("UPDATE items SET course = 'FIT2004', bucket = 'course/FIT2004/general' WHERE item_id = '1'")).toBe(1);
    expect(writesFor("UPDATE items SET title = 'Assignment One', body = 'body', raw_json = '{\"x\":1}' WHERE item_id = '1'")).toBe(1);
    expect(writesFor("UPDATE items SET title = 'Renamed' WHERE item_id = '1'")).toBeGreaterThan(1);
  });
  it("0016 prunes v1 counter noise from changes, keeping real news, seq values and the seq high-water mark", async () => {
    const sqlite = await openRawSqlite();
    const files = listMigrationFiles();
    for (const file of files.filter((name) => !name.includes("0016"))) {
      applyMigrationFile(sqlite, file);
    }
    sqlite.exec(`
      INSERT INTO changes (type, source, item_id, kind, title, field, created_at) VALUES
        ('item.created', 's', '1', 'thread', 'T', NULL, '2026-07-01'),
        ('item.updated', 's', '1', 'thread', 'T', NULL, '2026-07-02'),
        ('capability.changed', 's', '1', 'thread', 'T', 'views', '2026-07-02'),
        ('capability.changed', 's', '1', 'thread', 'T', 'dueAt', '2026-07-03'),
        ('capability.changed', 's', '1', 'thread', 'T', 'answerStatus', '2026-07-03'),
        ('state.changed', 's', '1', 'thread', 'T', 'has-answer-status', '2026-09-28'),
        ('capability.changed', 's', '1', 'thread', 'T', 'votes', '2026-09-29');
    `);
    applyMigrationFile(sqlite, files.find((name) => name.includes("0016"))!);

    const rows = sqlite.prepare("SELECT seq, type, field FROM changes ORDER BY seq").all();
    expect(rows).toEqual([
      { seq: 1, type: "item.created", field: null },
      { seq: 4, type: "capability.changed", field: "dueAt" },
      { seq: 5, type: "capability.changed", field: "answerStatus" },
      { seq: 6, type: "state.changed", field: "has-answer-status" },
    ]);

    // The pruned seq 7 was the latest: the next change must not reuse it.
    sqlite.exec("INSERT INTO changes (type, source, item_id, kind, title, created_at) VALUES ('item.added', 's', '2', 'thread', 'U', 'now')");
    expect(sqlite.prepare("SELECT MAX(seq) AS seq FROM changes").get()).toEqual({ seq: 8 });

    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM v_changes").get()).toEqual({ n: 5 });
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'changes_source_item_idx'").get()).toBeTruthy();
  });

  it("0019 fills the summary columns of rows an older version wrote, and they stay searchable", async () => {
    const sqlite = await openRawSqlite();
    const files = listMigrationFiles();
    const at = files.findIndex((file) => file.includes("0019_perf_indexes_and_fts"));
    for (const file of files.slice(0, at)) applyMigrationFile(sqlite, file);
    sqlite.exec(`
      INSERT INTO items (source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at, course, bucket)
      VALUES ('campus-ed', 'thread:99', 'thread', 'Exam Preparation Guide', '2026-12-01T00:00:00Z', NULL,
        'Submitted algorithm notes\r\n\tand 期末考试 instructions.', '{}', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', 'FIT2004', 'course/FIT2004/general');
      INSERT INTO facets (source, item_id, type, data_json, capabilities_json)
      VALUES
        ('campus-ed', 'thread:99', 'a-empty-deadline', '{"dueAt":null}', '[{"name":"deadline","primitive":"temporal","field":"dueAt"}]'),
        ('campus-ed', 'thread:99', 'deadline', '{"dueAt":"2026-12-20T11:00:00+02:00"}', '[{"name":"deadline","primitive":"temporal","field":"dueAt"}]'),
        ('campus-ed', 'thread:99', 'submission', '{"status":"submitted"}', '[{"name":"submission","primitive":"state","field":"status"}]'),
        ('campus-ed', 'thread:99', 'author', '{"authorRole":"instructor"}', '[]');
    `);
    for (const file of files.slice(at)) applyMigrationFile(sqlite, file);
    const db = wrapSqliteD1(sqlite);

    expect(await db.prepare("SELECT due_at, state, is_staff, snippet FROM items").first()).toEqual({
      due_at: "2026-12-20T09:00:00.000Z",
      state: "submitted",
      is_staff: 1,
      snippet: "Submitted algorithm notes   and 期末考试 instructions.",
    });
    const reader = new ItemReader(db);
    expect((await reader.searchItems({ query: "期末考试", limit: 10 })).map((item) => item.itemId)).toEqual(["thread:99"]);
    expect((await reader.searchItems({ query: "algor", limit: 10 })).map((item) => item.itemId)).toEqual(["thread:99"]);
  });

  it("0031 takes items of the removed sources off the panel and keeps their rows", async () => {
    const sqlite = await openRawSqlite();
    const files = listMigrationFiles();
    const at = files.findIndex((file) => file.includes("0031_me_page"));
    for (const file of files.slice(0, at)) applyMigrationFile(sqlite, file);
    const insert = sqlite.prepare("INSERT INTO items (source, item_id, kind, title, timestamp, raw_json, created_at, updated_at) VALUES (?, '1', 'thread', 'T', 'now', '{}', 'now', 'now')");
    for (const source of ["gmail", "campus-canvas", "campus-moodle", "campus-ed", "campus-ontrack"]) insert.run(source);
    applyMigrationFile(sqlite, files[at]!);

    const left = sqlite.prepare("SELECT source FROM items WHERE archived_at IS NULL ORDER BY source").all().map((row) => row.source);
    expect(left).toEqual(["campus-ed", "campus-moodle", "campus-ontrack"]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM items").get()).toEqual({ n: 5 });
  });
});
