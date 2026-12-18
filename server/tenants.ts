// One SQLite database per tenant (ADR-0046). Isolation is structural: a tenant's Worker env holds
// a handle to its own file and nothing else, so no query — including the user-defined SQL tools of
// ADR-0035, which run arbitrary SELECTs over the v_* views — can ever see another tenant's rows.
// Each file carries the exact schema the Worker's D1 has, built from the same migrations/.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { seedDemo } from "../src/demo/seed";
import type { Env } from "../src/runtime/cycle";
import type { Account, ControlStore } from "./control";
import { wrapSqliteD1 } from "./sqlite-d1";

export interface TenantConfig {
  dataDir: string;
  migrationsDir: string;
  moodleBaseUrl?: string;
  canvasBaseUrl?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  maxOpenTenants?: number;
  assets?: Fetcher;
  demo?: boolean;
  demoTtlMs?: number;
  /** The server's public origin; the demo's items link into this panel (src/demo/seed.ts). */
  publicUrl?: string;
  now?: () => Date;
}

const DEFAULT_MAX_OPEN_TENANTS = 64;
const DEMO_MAX_OPEN_TENANTS = 32;
const TENANT_PRAGMAS =
  "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA mmap_size = 67108864; PRAGMA busy_timeout = 5000;";
// Demo DBs are ~0.6 MB and short-lived: keep SQLite page cache tight (~2 MB), disable mmap so RSS
// stays bounded and unlinking is clean, and cap max_page_count to 4096 (~16 MiB at 4 KiB pages)
// so a single demo visitor can never fill the host disk via repeated writes.
const DEMO_TENANT_PRAGMAS =
  "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -2000; PRAGMA mmap_size = 0; PRAGMA max_page_count = 4096; PRAGMA busy_timeout = 5000;";

type DatabaseSyncCtor = typeof DatabaseSyncType;

interface OpenTenantEntry {
  sqlite: DatabaseSyncType;
  d1: D1Database;
  inUse: number;
  lastUsedAt: number;
  pendingClose: boolean;
  pendingDestroy: boolean;
  closed: boolean;
}

export class TenantManager {
  private readonly open = new Map<string, OpenTenantEntry>();
  private readonly migrations: Array<{ name: string; sql: string }>;
  private readonly maxOpen: number;
  private readonly now: () => Date;

  constructor(
    private readonly DatabaseSync: DatabaseSyncCtor,
    private readonly control: ControlStore,
    private readonly config: TenantConfig,
    private readonly kv: KVNamespace,
  ) {
    this.maxOpen = Math.max(1, config.maxOpenTenants ?? (config.demo ? DEMO_MAX_OPEN_TENANTS : DEFAULT_MAX_OPEN_TENANTS));
    this.now = config.now ?? (() => new Date());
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

  /** The server's public origin, for the demo seed's links. */
  get publicUrl(): string | undefined {
    return this.config.publicUrl;
  }

  tenantsDir(): string | null {
    return this.config.dataDir === ":memory:" ? null : join(this.config.dataDir, "tenants");
  }

  tenantFilePath(id: string): string | null {
    return this.config.dataDir === ":memory:" ? null : this.pathOf(id);
  }

  /**
   * Builds a standalone, fully migrated & demo-seeded SQLite file at `filePath` with its WAL
   * cleanly checkpointed and folded into the main file (journal_mode = DELETE) so visitors can
   * clone it via async `copyFile` instead of running `seedDemo` synchronously per visitor.
   */
  async buildDemoTemplateFile(filePath: string, at: Date): Promise<void> {
    const sqlite = new this.DatabaseSync(filePath);
    try {
      sqlite.exec(DEMO_TENANT_PRAGMAS);
      this.migrate(sqlite);
      sqlite.exec("PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF;");
      const d1 = wrapSqliteD1(sqlite);
      await seedDemo(d1, at, { origin: this.config.publicUrl });
      sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;");
    } finally {
      sqlite.close();
      for (const suffix of ["-wal", "-shm"]) {
        if (existsSync(filePath + suffix)) rmSync(filePath + suffix, { force: true });
      }
    }
  }

  isOpen(id: string): boolean {
    const entry = this.open.get(id);
    return Boolean(entry && !entry.closed);
  }

  openCount(): number {
    return this.open.size;
  }

  private closeEntry(id: string, entry: OpenTenantEntry): void {
    try {
      if (!entry.closed) {
        if (!entry.pendingDestroy && this.config.dataDir !== ":memory:") {
          try {
            entry.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE);");
          } catch {
            // Best-effort WAL compaction before closing.
          }
        }
        entry.closed = true;
        entry.sqlite.close();
      }
    } finally {
      if (this.open.get(id) === entry) {
        this.open.delete(id);
      }
      if (entry.pendingDestroy) {
        entry.pendingDestroy = false;
        this.unlinkFiles(id);
      }
    }
  }

  private evictIdle(targetMax: number = this.maxOpen): void {
    if (this.config.dataDir === ":memory:" || this.open.size <= targetMax) {
      return;
    }
    for (const [candidateId, entry] of this.open) {
      if (this.open.size <= targetMax) break;
      if (entry.inUse > 0) continue;
      this.closeEntry(candidateId, entry);
    }
  }

  /** Closes idle tenant handles untouched for at least `maxIdleMs` to return SQLite & V8 cache RAM. */
  evictIdleOlderThan(maxIdleMs: number, nowMs: number = this.now().getTime()): number {
    if (this.config.dataDir === ":memory:") return 0;
    let evicted = 0;
    for (const [candidateId, entry] of [...this.open.entries()]) {
      if (entry.inUse > 0) continue;
      if (nowMs - entry.lastUsedAt < maxIdleMs) continue;
      this.closeEntry(candidateId, entry);
      evicted += 1;
    }
    return evicted;
  }

  private openEntry(id: string): OpenTenantEntry {
    const nowMs = this.now().getTime();
    const cached = this.open.get(id);
    if (cached && !cached.closed) {
      if (cached.pendingDestroy) {
        throw new Error("Tenant is being destroyed.");
      }
      if (cached.pendingClose) {
        cached.pendingClose = false;
      }
      cached.lastUsedAt = nowMs;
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
    sqlite.exec(this.config.demo ? DEMO_TENANT_PRAGMAS : TENANT_PRAGMAS);
    this.migrate(sqlite);
    sqlite.exec("PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF;");
    const d1 = wrapSqliteD1(sqlite);
    const entry: OpenTenantEntry = { sqlite, d1, inUse: 0, lastUsedAt: nowMs, pendingClose: false, pendingDestroy: false, closed: false };
    this.open.set(id, entry);
    return entry;
  }

  database(id: string): D1Database {
    return this.openEntry(id).d1;
  }

  /** Runs `PRAGMA wal_checkpoint(TRUNCATE)` on an open tenant so its WAL stays minimal on disk. */
  checkpoint(id: string): void {
    const entry = this.open.get(id);
    if (!entry || entry.closed || this.config.dataDir === ":memory:") return;
    entry.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  }

  private buildEnv(account: Account, d1: D1Database): Env {
    const demo = Boolean(this.config.demo);
    const demoExpiresAt =
      demo && this.config.demoTtlMs !== undefined
        ? new Date(Date.parse(account.createdAt) + this.config.demoTtlMs).toISOString()
        : undefined;
    return {
      ADMIN_TOKEN: this.control.tenantAdminToken(account.id),
      DB: d1,
      MCP_TOKEN: this.control.personalToken(account),
      MOODLE_BASE_URL: this.config.moodleBaseUrl,
      CANVAS_BASE_URL: this.config.canvasBaseUrl,
      PLUGIN_SECRET_GOOGLE_CLIENT_ID: this.config.googleClientId,
      PLUGIN_SECRET_GOOGLE_CLIENT_SECRET: this.config.googleClientSecret,
      OAUTH_KV: this.kv,
      SCHEDULER: schedulerShim(account.lastCycleAt, d1, demo, this.config.publicUrl) as unknown as DurableObjectNamespace,
      DOOR_USER_ID: account.id,
      HOSTED: "1",
      // ADR-0070: the campus pass is single-user (it holds one student's sign-ins); hosted tenants
      // keep the door until ADR-0056's tenant storage exists.
      UNICORN_DOOR: "legacy",
      ...(this.config.assets ? { ASSETS: this.config.assets } : {}),
      ...(demo ? { UNICORN_DEMO: "1", DEMO_SESSION_ID: this.control.publicSessionHandle(account.id) } : {}),
      ...(demoExpiresAt ? { DEMO_EXPIRES_AT: demoExpiresAt } : {}),
    };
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
      entry.lastUsedAt = this.now().getTime();
      if (entry.inUse === 0 && (entry.pendingClose || entry.pendingDestroy)) {
        this.closeEntry(id, entry);
      } else {
        this.evictIdle(this.maxOpen);
      }
    };
    return { env: this.buildEnv(account, entry.d1), release };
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
    const pending = this.migrations.filter((migration) => !applied.has(migration.name));
    if (pending.length === 0) return;
    const stamp = new Date().toISOString();
    const record = sqlite.prepare("INSERT INTO _unicorn_migrations (name, applied_at) VALUES (?, ?)");
    sqlite.exec("BEGIN");
    let current = pending[0]!.name;
    try {
      for (const migration of pending) {
        current = migration.name;
        sqlite.exec(migration.sql);
        record.run(migration.name, stamp);
      }
      sqlite.exec("COMMIT");
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw new Error(`Tenant migration ${current} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** The Worker Env for one tenant: its own DB, its own derived secrets, the shared OAuth KV. */
  env(id: string): Env {
    const account = this.control.get(id);
    if (!account) {
      throw new Error("Unknown tenant.");
    }
    return this.buildEnv(account, this.database(id));
  }

  private unlinkFiles(id: string): void {
    const path = this.pathOf(id);
    if (path !== ":memory:") {
      for (const suffix of ["", "-wal", "-shm"]) {
        if (existsSync(path + suffix)) rmSync(path + suffix, { force: true });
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
      this.closeEntry(id, cached);
    }
  }

  destroy(id: string): void {
    const cached = this.open.get(id);
    if (cached && cached.inUse > 0) {
      cached.pendingDestroy = true;
      return;
    }
    if (cached) {
      cached.pendingDestroy = true;
      this.closeEntry(id, cached);
      return;
    }
    this.unlinkFiles(id);
  }

  closeAll(): void {
    for (const [id, entry] of [...this.open.entries()]) {
      entry.inUse = 0;
      this.closeEntry(id, entry);
    }
  }
}

// The Worker asks its Scheduler Durable Object "is the hourly alarm set?" for /health, /settings
// and the door's status tool. On the hosted server one in-process loop (server/scheduler.ts) runs
// every tenant's cycle, so the answer is always yes; start/stop are accepted and ignored.
// In demo mode, `runDemoCycle` also posts to `/demo-seed?at=…` on "Sync now" once a copy is stale.
function schedulerShim(lastCycleAt: string | null, db: D1Database, demo: boolean, origin?: string) {
  const nextAlarm = lastCycleAt ? Date.parse(lastCycleAt) + 60 * 60 * 1000 : Date.now() + 60 * 1000;
  const stub = {
    fetch: async (input: Request | string) => {
      const request = input instanceof Request ? input : new Request(input);
      const url = new URL(request.url);
      const path = url.pathname;
      if (demo && request.method === "POST" && path === "/demo-seed") {
        const at = url.searchParams.get("at");
        const result = await seedDemo(db, at ? new Date(at) : new Date(), { origin });
        return Response.json(result);
      }
      if (path === "/stop") return Response.json({ scheduled: true, note: "The hosted scheduler runs every account hourly." });
      return Response.json({ scheduled: true, nextAlarm });
    },
  };
  return { idFromName: () => ({}), get: () => stub };
}
