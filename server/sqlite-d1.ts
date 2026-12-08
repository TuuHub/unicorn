// A faithful D1Database adapter over Node's built-in node:sqlite (DatabaseSync).
//
// Shared by the test suite (tests/support/sqlite-d1.ts) and the hosted server (ADR-0046), which
// runs the unchanged Worker code against one SQLite file per tenant. Implements exactly what this
// codebase uses against D1Database: prepare().bind().first()/all()/run()/raw(), batch()
// (transactional), exec(), and meta.changes / meta.last_row_id, following Cloudflare's documented
// D1 Worker Binding API (developers.cloudflare.com/d1/worker-api). Node 22 ships FTS5 enabled.

import type { DatabaseSync, StatementSync } from "node:sqlite";
import { bumpActivityEpoch, bumpAllEpochs, markLocalSqliteDb } from "../src/db-cache";

const STMT_CACHE_LIMIT = 256;
const WRITE_VERB_RE = /^(?:INSERT|UPDATE|DELETE|REPLACE)\b/i;
const ACTIVITY_INSERT_RE = /^INSERT\s+(?:OR\s+\w+\s+)?INTO\s+activity_log\b/i;
const SYNC_RUN = Symbol("sqliteD1SyncRun");

function skipWsAndComments(sql: string, pos: number): number {
  const len = sql.length;
  while (pos < len) {
    const ch = sql.charCodeAt(pos);
    if (ch <= 32) {
      pos += 1;
      continue;
    }
    if (ch === 45 && sql.charCodeAt(pos + 1) === 45) {
      // -- line comment
      const nl = sql.indexOf("\n", pos + 2);
      pos = nl === -1 ? len : nl + 1;
      continue;
    }
    if (ch === 47 && sql.charCodeAt(pos + 1) === 42) {
      // /* block comment */
      const end = sql.indexOf("*/", pos + 2);
      pos = end === -1 ? len : end + 2;
      continue;
    }
    break;
  }
  return pos;
}

function skipQuoted(sql: string, pos: number, quote: number): number {
  const len = sql.length;
  pos += 1;
  while (pos < len) {
    if (sql.charCodeAt(pos) === quote) {
      if (sql.charCodeAt(pos + 1) === quote) {
        pos += 2;
        continue;
      }
      return pos + 1;
    }
    pos += 1;
  }
  return len;
}

function skipIdent(sql: string, pos: number): number {
  const len = sql.length;
  if (pos >= len) return pos;
  const ch = sql.charCodeAt(pos);
  if (ch === 34 || ch === 96 || ch === 39) {
    return skipQuoted(sql, pos, ch);
  }
  if (ch === 91) {
    const close = sql.indexOf("]", pos + 1);
    return close === -1 ? len : close + 1;
  }
  while (pos < len) {
    const c = sql.charCodeAt(pos);
    const isWord =
      (c >= 48 && c <= 57) || // 0-9
      (c >= 65 && c <= 90) || // A-Z
      (c >= 97 && c <= 122) || // a-z
      c === 95 || // _
      c === 36 || // $
      c >= 128;
    if (!isWord) break;
    pos += 1;
  }
  return pos;
}

function skipBalancedParens(sql: string, pos: number): number {
  const len = sql.length;
  if (sql.charCodeAt(pos) !== 40) return pos;
  let depth = 0;
  while (pos < len) {
    pos = skipWsAndComments(sql, pos);
    if (pos >= len) break;
    const ch = sql.charCodeAt(pos);
    if (ch === 39 || ch === 34 || ch === 96) {
      pos = skipQuoted(sql, pos, ch);
      continue;
    }
    if (ch === 91) {
      const close = sql.indexOf("]", pos + 1);
      pos = close === -1 ? len : close + 1;
      continue;
    }
    if (ch === 40) {
      depth += 1;
      pos += 1;
      continue;
    }
    if (ch === 41) {
      depth -= 1;
      pos += 1;
      if (depth === 0) return pos;
      continue;
    }
    pos += 1;
  }
  return len;
}

function matchKeyword(sql: string, pos: number, kw: string): number | null {
  const end = pos + kw.length;
  if (end > sql.length) return null;
  if (sql.slice(pos, end).toUpperCase() !== kw) return null;
  if (end < sql.length) {
    const next = sql.charCodeAt(end);
    const isWord =
      (next >= 48 && next <= 57) ||
      (next >= 65 && next <= 90) ||
      (next >= 97 && next <= 122) ||
      next === 95 ||
      next === 36 ||
      next >= 128;
    if (isWord) return null;
  }
  return end;
}

/**
 * Returns the tail of `sql` starting at the main statement keyword, advancing
 * past any leading comments and `WITH [RECURSIVE] name[(col,...)] AS [[NOT] MATERIALIZED] (...)`
 * clauses so CTE writes (`WITH ... INSERT/UPDATE/DELETE ... RETURNING`) are detected accurately.
 */
function mainStatementSlice(sql: string): string {
  let pos = skipWsAndComments(sql, 0);
  const afterWith = matchKeyword(sql, pos, "WITH");
  if (afterWith === null) {
    return sql.slice(pos);
  }
  pos = skipWsAndComments(sql, afterWith);
  const afterRecursive = matchKeyword(sql, pos, "RECURSIVE");
  if (afterRecursive !== null) {
    pos = skipWsAndComments(sql, afterRecursive);
  }
  const len = sql.length;
  while (pos < len) {
    // 1. CTE name
    const afterName = skipIdent(sql, pos);
    if (afterName === pos) break;
    pos = skipWsAndComments(sql, afterName);
    // 2. Optional column list `(col1, col2)`
    if (sql.charCodeAt(pos) === 40) {
      pos = skipWsAndComments(sql, skipBalancedParens(sql, pos));
    }
    // 3. `AS`
    const afterAs = matchKeyword(sql, pos, "AS");
    if (afterAs === null) break;
    pos = skipWsAndComments(sql, afterAs);
    // 4. Optional `[NOT] MATERIALIZED`
    const afterNot = matchKeyword(sql, pos, "NOT");
    if (afterNot !== null) {
      pos = skipWsAndComments(sql, afterNot);
    }
    const afterMat = matchKeyword(sql, pos, "MATERIALIZED");
    if (afterMat !== null) {
      pos = skipWsAndComments(sql, afterMat);
    }
    // 5. CTE query body `(...)`
    if (sql.charCodeAt(pos) !== 40) break;
    pos = skipWsAndComments(sql, skipBalancedParens(sql, pos));
    // 6. Comma -> another CTE follows; otherwise we're at the main statement verb
    if (sql.charCodeAt(pos) === 44) {
      pos = skipWsAndComments(sql, pos + 1);
      continue;
    }
    return sql.slice(pos);
  }
  return sql.slice(pos);
}

function classifySql(sql: string, hasColumns: boolean): { isWrite: boolean; isActivityInsert: boolean } {
  const main = mainStatementSlice(sql);
  return {
    isWrite: !hasColumns || WRITE_VERB_RE.test(main),
    isActivityInsert: ACTIVITY_INSERT_RE.test(main),
  };
}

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
  isActivityInsert: boolean;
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
    const { isWrite, isActivityInsert } = classifySql(sql, hasColumns);
    const entry: CachedStatement = {
      stmt,
      hasColumns,
      isWrite,
      isActivityInsert,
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

  function notifyWrite(entry: CachedStatement, sql: string, values: unknown[]): void {
    if (!entry.isWrite) return;
    if (entry.isActivityInsert) {
      const isMemory = values.includes("memory") || sql.includes("'memory'");
      bumpActivityEpoch(database as unknown as D1Database, isMemory);
      return;
    }
    bumpAllEpochs(database as unknown as D1Database);
  }

  function executeSync(sql: string, values: unknown[]): D1Result {
    const entry = getCached(sql);
    if (!entry.hasColumns) {
      const info = entry.stmt.run(...(values as never[]));
      const changes = Number(info.changes);
      const lastRowId = typeof info.lastInsertRowid === "bigint" ? normalizeBigIntValue(info.lastInsertRowid) : info.lastInsertRowid;
      if (changes > 0 || entry.isWrite) notifyWrite(entry, sql, values);
      return { success: true, results: [], meta: makeWriteMeta(changes, lastRowId) } as unknown as D1Result;
    }
    const rows = entry.stmt.all(...(values as never[])) as Row[];
    for (let i = 0; i < rows.length; i++) {
      normalizeBigInts(rows[i]!);
    }
    if (entry.isWrite) {
      notifyWrite(entry, sql, values);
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
          notifyWrite(entry, sql, values);
          return null;
        }
        const row = entry.isWrite
          ? (entry.stmt.all(...(values as never[])) as Row[])[0]
          : (entry.stmt.get(...(values as never[])) as Row | undefined);
        if (entry.isWrite) {
          notifyWrite(entry, sql, values);
        }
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
          notifyWrite(entry, sql, values);
          return options?.columnNames ? [[]] : [];
        }
        const rows = entry.stmt.all(...(values as never[])) as Row[];
        for (let i = 0; i < rows.length; i++) {
          normalizeBigInts(rows[i]!);
        }
        if (entry.isWrite) {
          notifyWrite(entry, sql, values);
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
      bumpAllEpochs(database as unknown as D1Database);
      const count = sql
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean).length;
      return { count, duration: 0 };
    },
  };
  const wrapped = database as unknown as D1Database;
  markLocalSqliteDb(wrapped);
  return wrapped;
}

