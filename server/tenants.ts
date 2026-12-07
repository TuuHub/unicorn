// One SQLite database per tenant (ADR-0046). Isolation is structural: a tenant's Worker env holds
// a handle to its own file and nothing else, so no query — including the user-defined SQL tools of
// ADR-0035, which run arbitrary SELECTs over the v_* views — can ever see another tenant's rows.
// Each file carries the exact schema the Worker's D1 has, built from the same migrations/.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import type { Env } from "../src/runtime/cycle";
import type { ControlStore } from "./control";
import { wrapSqliteD1 } from "./sqlite-d1";

export interface TenantConfig {
  dataDir: string;
  migrationsDir: string;
  moodleBaseUrl: string;
  canvasBaseUrl?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  maxOpenTenants?: number;
}

const DEFAULT_MAX_OPEN_TENANTS = 64;
const TENANT_PRAGMAS =
  "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA mmap_size = 67108864; PRAGMA busy_timeout = 5000;";

type DatabaseSyncCtor = typeof DatabaseSyncType;

interface OpenTenantEntry {
  sqlite: DatabaseSyncType;
  d1: D1Database;
  inUse: number;
  pendingClose: boolean;
  pendingDestroy: boolean;
  closed: boolean;
}

export class TenantManager {
  private readonly open = new Map<string, OpenTenantEntry>();
  private readonly migrations: Array<{ name: string; sql: string }>;
  private readonly maxOpen: number;

  constructor(
    private readonly DatabaseSync: DatabaseSyncCtor,
    private readonly control: ControlStore,
    private readonly config: TenantConfig,
    private readonly kv: KVNamespace,
  ) {
    this.maxOpen = Math.max(1, config.maxOpenTenants ?? DEFAULT_MAX_OPEN_TENANTS);
    if (config.dataDir !== ":memory:") {
      mkdirSync(join(config.dataDir, "tenants"), { recursive: true });
    }
    this.migrations = readdirSync(config.migrationsDir)
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .map((name) => ({ name, sql: readFileSync(join(config.migrationsDir, name), "utf8") }));
  }

  private pathOf(id: string): string {
    if (!/^t[0-9a-f]{20}$/.test(id)) {
      throw new Error("Invalid tenant id.");
    }
    return this.config.dataDir === ":memory:" ? ":memory:" : join(this.config.dataDir, "tenants", `${id}.sqlite`);
  }

  private evictIdle(targetMax: number = this.maxOpen): void {
    if (this.config.dataDir === ":memory:" || this.open.size <= targetMax) {
      return;
    }
    for (const [candidateId, entry] of this.open) {
      if (this.open.size <= targetMax) break;
      if (entry.inUse > 0) continue;
      if (!entry.closed) {
        entry.closed = true;
        entry.sqlite.close();
      }
      this.open.delete(candidateId);
      if (entry.pendingDestroy) {
        entry.pendingDestroy = false;
        this.unlinkFiles(candidateId);
      }
    }
  }

  private openEntry(id: string): OpenTenantEntry {
    const cached = this.open.get(id);
    if (cached && !cached.pendingClose && !cached.pendingDestroy) {
      if (this.open.size > 1) {
        this.open.delete(id);
        this.open.set(id, cached);
      }
      return cached;
    }
    if (this.config.dataDir !== ":memory:" && this.open.size >= this.maxOpen) {
      this.evictIdle(this.maxOpen - 1);
    }
    const sqlite = new this.DatabaseSync(this.pathOf(id));
    sqlite.exec(TENANT_PRAGMAS);
    this.migrate(sqlite);
    sqlite.exec("PRAGMA foreign_keys = ON;");
    const d1 = wrapSqliteD1(sqlite);
    const entry: OpenTenantEntry = { sqlite, d1, inUse: 0, pendingClose: false, pendingDestroy: false, closed: false };
    this.open.set(id, entry);
    return entry;
  }

  database(id: string): D1Database {
    return this.openEntry(id).d1;
  }

  /**
   * Acquires a refcounted lease on a tenant's SQLite handle so LRU eviction can
   * never close it while a request, sync cycle, or waitUntil callback is in flight.
   */
  acquire(id: string): { env: Env; release: () => void } {
    const account = this.control.get(id);
    if (!account) {
      throw new Error("Unknown tenant.");
    }
    const entry = this.openEntry(id);
    entry.inUse += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      entry.inUse = Math.max(0, entry.inUse - 1);
      if (entry.inUse === 0 && (entry.pendingClose || entry.pendingDestroy)) {
        if (this.open.get(id) === entry) {
          this.open.delete(id);
        }
        if (!entry.closed) {
          entry.closed = true;
          entry.sqlite.close();
        }
        if (entry.pendingDestroy) {
          entry.pendingDestroy = false;
          this.unlinkFiles(id);
        }
      } else {
        this.evictIdle(this.maxOpen);
      }
    };
    const env: Env = {
      ADMIN_TOKEN: this.control.tenantAdminToken(id),
      DB: entry.d1,
      MCP_TOKEN: this.control.personalToken(account),
      MOODLE_BASE_URL: this.config.moodleBaseUrl,
      CANVAS_BASE_URL: this.config.canvasBaseUrl,
      PLUGIN_SECRET_GOOGLE_CLIENT_ID: this.config.googleClientId,
      PLUGIN_SECRET_GOOGLE_CLIENT_SECRET: this.config.googleClientSecret,
      OAUTH_KV: this.kv,
      SCHEDULER: schedulerShim(account.lastCycleAt) as unknown as DurableObjectNamespace,
      DOOR_USER_ID: id,
      HOSTED: "1",
    };
    return { env, release };
  }

  /** Runs `fn` with a leased tenant Env, releasing the handle in `finally`. */
  async withEnv<T>(id: string, fn: (env: Env) => Promise<T> | T): Promise<T> {
    const { env, release } = this.acquire(id);
    try {
      return await fn(env);
    } finally {
      release();
    }
  }

  private migrate(sqlite: DatabaseSyncType): void {
    sqlite.exec("CREATE TABLE IF NOT EXISTS _unicorn_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
    const applied = new Set((sqlite.prepare("SELECT name FROM _unicorn_migrations").all() as Array<{ name: string }>).map((row) => row.name));
    for (const migration of this.migrations) {
      if (applied.has(migration.name)) continue;
      sqlite.exec("BEGIN");
      try {
        sqlite.exec(migration.sql);
        sqlite.prepare("INSERT INTO _unicorn_migrations (name, applied_at) VALUES (?, ?)").run(migration.name, new Date().toISOString());
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw new Error(`Tenant migration ${migration.name} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** The Worker Env for one tenant: its own DB, its own derived secrets, the shared OAuth KV. */
  env(id: string): Env {
    const account = this.control.get(id);
    if (!account) {
      throw new Error("Unknown tenant.");
    }
    return {
      ADMIN_TOKEN: this.control.tenantAdminToken(id),
      DB: this.database(id),
      MCP_TOKEN: this.control.personalToken(account),
      MOODLE_BASE_URL: this.config.moodleBaseUrl,
      CANVAS_BASE_URL: this.config.canvasBaseUrl,
      PLUGIN_SECRET_GOOGLE_CLIENT_ID: this.config.googleClientId,
      PLUGIN_SECRET_GOOGLE_CLIENT_SECRET: this.config.googleClientSecret,
      OAUTH_KV: this.kv,
      SCHEDULER: schedulerShim(account.lastCycleAt) as unknown as DurableObjectNamespace,
      DOOR_USER_ID: id,
      HOSTED: "1",
    };
  }

  private unlinkFiles(id: string): void {
    const path = this.pathOf(id);
    if (path !== ":memory:") {
      for (const suffix of ["", "-wal", "-shm"]) {
        if (existsSync(path + suffix)) rmSync(path + suffix);
      }
    }
  }

  close(id: string): void {
    const cached = this.open.get(id);
    if (cached) {
      if (cached.inUse > 0) {
        cached.pendingClose = true;
        return;
      }
      if (!cached.closed) {
        cached.closed = true;
        cached.sqlite.close();
      }
      this.open.delete(id);
    }
  }

  destroy(id: string): void {
    const cached = this.open.get(id);
    if (cached && cached.inUse > 0) {
      cached.pendingDestroy = true;
      return;
    }
    this.close(id);
    this.unlinkFiles(id);
  }

  closeAll(): void {
    for (const [id, entry] of [...this.open.entries()]) {
      entry.inUse = 0;
      if (!entry.closed) {
        entry.closed = true;
        entry.sqlite.close();
      }
      this.open.delete(id);
      if (entry.pendingDestroy) {
        entry.pendingDestroy = false;
        this.unlinkFiles(id);
      }
    }
  }
}

// The Worker asks its Scheduler Durable Object "is the hourly alarm set?" for /health, /settings
// and the door's status tool. On the hosted server one in-process loop (server/scheduler.ts) runs
// every tenant's cycle, so the answer is always yes; start/stop are accepted and ignored.
function schedulerShim(lastCycleAt: string | null) {
  const nextAlarm = lastCycleAt ? Date.parse(lastCycleAt) + 60 * 60 * 1000 : Date.now() + 60 * 1000;
  const stub = {
    fetch: async (input: Request | string) => {
      const path = new URL(typeof input === "string" ? input : input.url).pathname;
      if (path === "/stop") return Response.json({ scheduled: true, note: "The hosted scheduler runs every account hourly." });
      return Response.json({ scheduled: true, nextAlarm });
    },
  };
  return { idFromName: () => ({}), get: () => stub };
}
