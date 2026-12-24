import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { wrapSqliteD1 } from "../scripts/support/sqlite-d1";
import { createTestDb } from "./support/sqlite-d1";

// The tests and the local seed run on this adapter, so it has to behave like D1.
describe("wrapSqliteD1", () => {
  it("caches statements, reports what a write changed, and rolls a failed batch back", async () => {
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

    // A CTE write with RETURNING is a write too.
    const cteReturning = await db
      .prepare("WITH seed AS (SELECT 'cte-row' AS n) INSERT INTO t (name) SELECT n FROM seed RETURNING id, name")
      .all<{ id: number; name: string }>();
    expect(cteReturning.results).toEqual([{ id: 22, name: "cte-row" }]);
    expect(cteReturning.meta.changes).toBe(1);
    expect(cteReturning.meta.changed_db).toBe(true);

    // Batch error rolls back cleanly
    await expect(
      db.batch([
        db.prepare("INSERT INTO t (name) VALUES (?)").bind("atomic-ok"),
        db.prepare("INSERT INTO t (name) VALUES (?)").bind("row-0"), // UNIQUE violation
      ]),
    ).rejects.toThrow();
    expect(await db.prepare("SELECT name FROM t WHERE name = ?").bind("atomic-ok").first()).toBeNull();
  });

  it("reads 64-bit integers a double cannot hold", async () => {
    const db = await createTestDb();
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

  it("binds whole numbers up to 64 bits as integers", async () => {
    const db = await createTestDb();
    const min = -9223372036854775808;
    const overMax = 9223372036854775808;
    const row = await db.prepare("SELECT ? AS lo, typeof(?) AS lo_type, ? AS hi, typeof(?) AS hi_type, typeof(?) AS mid_type").bind(min, min, overMax, overMax, 9007199254740992).first();
    expect(row).toEqual({ lo: min, lo_type: "integer", hi: overMax, hi_type: "real", mid_type: "integer" });
  });
});
