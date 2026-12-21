// A faithful D1Database adapter over Node's built-in node:sqlite (DatabaseSync), for the tests, the
// evals and the local seed. Implements exactly what this codebase uses against D1Database:
// prepare().bind().first()/all()/run()/raw(), batch() (transactional), exec(), and meta.changes /
// meta.last_row_id, following Cloudflare's documented D1 Worker Binding API
// (developers.cloudflare.com/d1/worker-api). Node 22 ships FTS5 enabled.

import type { DatabaseSync, StatementSync } from "node:sqlite";

const STMT_CACHE_LIMIT = 256;
const SYNC_RUN = Symbol("sqliteD1SyncRun");

// D1's documented bind semantics (developers.cloudflare.com/d1/worker-api/prepared-statements/
// and .../d1/observability/debug-d1/#error-list): booleans are stored as 0/1;
// `undefined` is unsupported (D1_TYPE_ERROR) — use null instead.
// Bind any exact integer inside signed 64-bit SQLite INTEGER range [-2^63, 2^63)
// as BigInt so integers like 2^53 (9007199254740992) keep SQLite `integer` storage
// class rather than degrading to `real` (matching json_extract and Cloudflare D1).
const MIN_INT64_NUMBER = -9223372036854775808;
const EXCLUSIVE_MAX_INT64_NUMBER = 9223372036854775808;

function convertBindValue(value: unknown): unknown {
  if (value === undefined) {
    throw new Error("D1_TYPE_ERROR: type undefined is unsupported, use null instead of undefined when binding a parameter.");
  }
  if (typeof value === "boolean") {
    return value ? 1n : 0n;
  }
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_INT64_NUMBER &&
    value < EXCLUSIVE_MAX_INT64_NUMBER
  ) {
    return BigInt(value);
  }
  return value;
}

// Convert BigInt values back to JS Number ONLY when the conversion is exact in
// IEEE-754 double (including all safe integers and exact multiples like 2^53 =
// 9007199254740992 or -2^63). Precision-losing int64s such as 9007199254740993n
// or INT64_MAX (9223372036854775807n) stay BigInt so reads never silently round.
function normalizeBigIntValue(val: bigint): number | bigint {
  const num = Number(val);
  return Number.isFinite(num) && BigInt(num) === val ? num : val;
}

function normalizeBigInts(row: Row): Row {
  for (const key in row) {
    const val = row[key];
    if (typeof val === "bigint") {
      row[key] = normalizeBigIntValue(val);
    }
  }
  return row;
}

type Row = Record<string, unknown>;

interface CachedStatement {
  stmt: StatementSync;
  hasColumns: boolean;
  isWrite: boolean;
  columnNames: string[];
}

interface InternalD1Statement {
  [SYNC_RUN]: () => D1Result;
}

function makeReadMeta(rowsRead: number): Record<string, unknown> {
  return {
    duration: 0,
    size_after: 0,
    rows_read: rowsRead,
    rows_written: 0,
    last_row_id: 0,
    changed_db: false,
    changes: 0,
  };
}

function makeWriteMeta(changes: number, lastRowId: number | bigint): Record<string, unknown> {
  return {
    duration: 0,
    size_after: 0,
    rows_read: 0,
    rows_written: changes,
    last_row_id: lastRowId,
    changed_db: changes > 0,
    changes,
  };
}

/** Wraps an already-open node:sqlite DatabaseSync as a D1Database. */
export function wrapSqliteD1(db: DatabaseSync): D1Database {
  const cache = new Map<string, CachedStatement>();
  let lastSql = "";
  let lastEntry: CachedStatement | null = null;
  let changesStmt: StatementSync | null = null;
  let lastRowIdStmt: StatementSync | null = null;
  let beginStmt: StatementSync | null = null;
  let commitStmt: StatementSync | null = null;
  let rollbackStmt: StatementSync | null = null;

  function prepareBigInt(sql: string): StatementSync {
    const stmt = db.prepare(sql);
    stmt.setReadBigInts(true);
    return stmt;
  }

  function getCached(sql: string): CachedStatement {
    if (sql === lastSql && lastEntry !== null) {
      return lastEntry;
    }
    const hit = cache.get(sql);
    if (hit !== undefined) {
      if (cache.size > 1) {
        cache.delete(sql);
        cache.set(sql, hit);
      }
      lastSql = sql;
      lastEntry = hit;
      return hit;
    }
    const stmt = prepareBigInt(sql);
    const cols = stmt.columns();
    const hasColumns = cols.length > 0;
    const isWrite = !hasColumns || /\bRETURNING\b/i.test(sql);
    const entry: CachedStatement = {
      stmt,
      hasColumns,
      isWrite,
      columnNames: hasColumns ? cols.map((column) => column.name as string) : [],
    };
    if (cache.size >= STMT_CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) {
        cache.delete(oldest);
      }
    }
    cache.set(sql, entry);
    lastSql = sql;
    lastEntry = entry;
    return entry;
  }

  // Only invoked for writes with a RETURNING clause (where stmt.all() must be
  // used to fetch rows instead of stmt.run()'s { changes, lastInsertRowid }).
  function readReturningMeta(): Record<string, unknown> {
    changesStmt ??= prepareBigInt("SELECT changes() AS n");
    lastRowIdStmt ??= prepareBigInt("SELECT last_insert_rowid() AS n");
    const changes = Number((changesStmt.get() as { n: bigint }).n);
    const rawLastRowId = (lastRowIdStmt.get() as { n: bigint }).n;
    const lastRowId = normalizeBigIntValue(rawLastRowId);
    return makeWriteMeta(changes, lastRowId);
  }

  function executeSync(sql: string, values: unknown[]): D1Result {
    const entry = getCached(sql);
    if (!entry.hasColumns) {
      const info = entry.stmt.run(...(values as never[]));
      const changes = Number(info.changes);
      const lastRowId = typeof info.lastInsertRowid === "bigint" ? normalizeBigIntValue(info.lastInsertRowid) : info.lastInsertRowid;
      return { success: true, results: [], meta: makeWriteMeta(changes, lastRowId) } as unknown as D1Result;
    }
    const rows = entry.stmt.all(...(values as never[])) as Row[];
    for (let i = 0; i < rows.length; i++) {
      normalizeBigInts(rows[i]!);
    }
    if (entry.isWrite) {
      return { success: true, results: rows, meta: readReturningMeta() } as unknown as D1Result;
    }
    return { success: true, results: rows, meta: makeReadMeta(rows.length) } as unknown as D1Result;
  }

  function makeStatement(sql: string, values: unknown[]): D1PreparedStatement {
    const statement = {
      [SYNC_RUN](): D1Result {
        return executeSync(sql, values);
      },
      bind(...boundValues: unknown[]): D1PreparedStatement {
        return makeStatement(sql, boundValues.map(convertBindValue));
      },
      async first(column?: string): Promise<unknown> {
        const entry = getCached(sql);
        if (!entry.hasColumns) {
          entry.stmt.run(...(values as never[]));
          return null;
        }
        const row = entry.isWrite
          ? (entry.stmt.all(...(values as never[])) as Row[])[0]
          : (entry.stmt.get(...(values as never[])) as Row | undefined);
        if (!row) {
          return null;
        }
        normalizeBigInts(row);
        if (column !== undefined) {
          if (!(column in row)) {
            throw new Error(`D1_ERROR: no such column: ${column}`);
          }
          return row[column];
        }
        return row;
      },
      // D1's docs describe run() as functionally equivalent to all() (an
      // alias) — both execute the statement once and return every row,
      // including RETURNING rows on a write.
      async run() {
        return executeSync(sql, values);
      },
      async all() {
        return executeSync(sql, values);
      },
      async raw(options?: { columnNames?: boolean }): Promise<unknown[]> {
        const entry = getCached(sql);
        if (!entry.hasColumns) {
          entry.stmt.run(...(values as never[]));
          return options?.columnNames ? [[]] : [];
        }
        const rows = entry.stmt.all(...(values as never[])) as Row[];
        for (let i = 0; i < rows.length; i++) {
          normalizeBigInts(rows[i]!);
        }
        const columns = entry.columnNames;
        const arrays = rows.map((row) => columns.map((name) => row[name]));
        return options?.columnNames ? [columns, ...arrays] : arrays;
      },
    };
    return statement as unknown as D1PreparedStatement;
  }

  const database = {
    prepare(sql: string): D1PreparedStatement {
      return makeStatement(sql, []);
    },
    // D1 batches run every statement in one transaction. node:sqlite has no
    // built-in transaction helper (that's better-sqlite3's API), so this
    // wraps the statements in an explicit BEGIN/COMMIT, rolling back on
    // failure — the same all-or-nothing guarantee D1 documents for batch().
    async batch(statements: D1PreparedStatement[]): Promise<D1Result[]> {
      if (statements.length === 0) {
        return [];
      }
      beginStmt ??= prepareBigInt("BEGIN");
      commitStmt ??= prepareBigInt("COMMIT");
      rollbackStmt ??= prepareBigInt("ROLLBACK");
      beginStmt.run();
      try {
        const results: D1Result[] = new Array(statements.length);
        for (let i = 0; i < statements.length; i++) {
          const statement = statements[i]!;
          const internal = statement as unknown as Partial<InternalD1Statement>;
          results[i] = typeof internal[SYNC_RUN] === "function" ? internal[SYNC_RUN]() : await statement.run();
        }
        commitStmt.run();
        return results;
      } catch (error) {
        try {
          rollbackStmt.run();
        } catch {
          // Ignore if SQLite already auto-rolled back the transaction.
        }
        throw error;
      }
    },
    async exec(sql: string): Promise<D1ExecResult> {
      db.exec(sql);
      cache.clear();
      lastSql = "";
      lastEntry = null;
      const count = sql
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean).length;
      return { count, duration: 0 };
    },
  };
  return database as unknown as D1Database;
}

