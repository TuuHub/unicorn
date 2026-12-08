// A D1Database over a Durable Object's own SQLite storage, for the demo seed only.
//
// D1 allows 1000 queries per Worker invocation and the demo semester takes about 4000 (each
// Kernel sync reads before it writes). Queries against a Durable Object's storage are local calls
// with no such cap, so the demo builds the semester there and copies the result to D1 in one batch
// (src/demo/seed.ts, seedDemoVia). Implements the part of the D1 API the seed path uses.

type Row = Record<string, unknown>;
type SqlValue = string | number | null | ArrayBuffer;

interface ScratchStatement {
  bind(...values: unknown[]): ScratchStatement;
  runSync(): { rows: Row[]; columns: string[]; changes: number };
}

function bindValue(value: unknown): SqlValue {
  if (value === undefined) throw new Error("D1_TYPE_ERROR: type undefined is unsupported, use null instead of undefined when binding a parameter.");
  if (typeof value === "boolean") return value ? 1 : 0;
  return value as SqlValue;
}

export function scratchD1(storage: DurableObjectStorage): D1Database {
  const sql = storage.sql;

  const statement = (query: string, values: SqlValue[]): ScratchStatement & D1PreparedStatement => {
    const self = {
      bind: (...bound: unknown[]) => statement(query, bound.map(bindValue)),
      runSync() {
        const cursor = sql.exec(query, ...values);
        const rows = cursor.toArray() as Row[];
        const columns = cursor.columnNames;
        const changes = Number((sql.exec("SELECT changes() AS n").one() as { n: number }).n);
        return { rows, columns, changes };
      },
      async first(column?: string) {
        const [row] = self.runSync().rows;
        if (!row) return null;
        if (column === undefined) return row;
        if (!(column in row)) throw new Error(`D1_ERROR: no such column: ${column}`);
        return row[column];
      },
      async run() {
        return result(self.runSync());
      },
      async all() {
        return result(self.runSync());
      },
      async raw(options?: { columnNames?: boolean }) {
        const { rows, columns } = self.runSync();
        const arrays = rows.map((row) => columns.map((name) => row[name]));
        return options?.columnNames ? [columns, ...arrays] : arrays;
      },
    };
    return self as unknown as ScratchStatement & D1PreparedStatement;
  };

  const database = {
    prepare: (query: string) => statement(query, []),
    // D1 runs a batch as one transaction; so does this.
    async batch(statements: D1PreparedStatement[]) {
      return storage.transactionSync(() => statements.map((item) => result((item as unknown as ScratchStatement).runSync())));
    },
    async exec(query: string) {
      sql.exec(query);
      return { count: 1, duration: 0 };
    },
  };
  return database as unknown as D1Database;
}

function result({ rows, changes }: { rows: Row[]; changes: number }): D1Result {
  return { success: true, results: rows, meta: { duration: 0, size_after: 0, rows_read: 0, rows_written: changes, last_row_id: 0, changed_db: changes > 0, changes } } as unknown as D1Result;
}
