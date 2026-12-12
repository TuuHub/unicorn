// The hosted server's control plane (ADR-0046): accounts, browser sessions, and the KV store the
// OAuth provider keeps its clients, grants and tokens in. One SQLite file for the whole server,
// separate from every tenant's own database — a tenant's data never shares a file with another's.

import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

export interface Account {
  id: string; // the tenant id; also the OAuth grant user id
  email: string;
  createdAt: string;
  tokenVersion: number;
  lastCycleAt: string | null;
}

interface AccountRow {
  id: string;
  email: string;
  password_hash: string;
  created_at: string;
  token_version: number;
  last_cycle_at: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  token_version INTEGER NOT NULL DEFAULT 1,
  last_cycle_at TEXT,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_account ON sessions (account_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at ON sessions (expires_at);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS kv_expires_at ON kv (expires_at) WHERE expires_at IS NOT NULL;
`;

const SESSION_DAYS = 30;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export class ControlStore {
  private readonly stmtCache = new Map<string, StatementSync>();
  private readonly adminTokens = new Map<string, string>();
  private readonly personalTokens = new Map<string, string>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly secret: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    // Enable incremental auto-vacuum on file-backed DBs so deleted demo accounts/sessions/KV rows
    // actually return freed pages to the OS instead of growing control.sqlite monotonically.
    const dbList = db.prepare("PRAGMA database_list").all() as Array<{ name: string; file: string }>;
    const mainFile = dbList.find((entry) => entry.name === "main")?.file ?? "";
    const isFileBacked = mainFile !== "" && mainFile !== ":memory:";
    if (isFileBacked) {
      const av = db.prepare("PRAGMA auto_vacuum").get() as { auto_vacuum?: number } | undefined;
      if (av && av.auto_vacuum !== 2) {
        db.exec("PRAGMA auto_vacuum = INCREMENTAL; VACUUM;");
      }
    }
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    db.exec(SCHEMA);
  }

  private stmt(sql: string): StatementSync {
    let cached = this.stmtCache.get(sql);
    if (!cached) {
      cached = this.db.prepare(sql);
      this.stmtCache.set(sql, cached);
    }
    return cached;
  }

  // --- accounts ---------------------------------------------------------------

  async createAccount(email: string, password: string): Promise<Account> {
    const normalized = normalizeEmail(email);
    if (!normalized) {
      throw new AccountError("invalid_email", "Enter a valid email address.");
    }
    if (password.length < 10) {
      throw new AccountError("weak_password", "Use a password of at least 10 characters.");
    }
    if (this.findByEmail(normalized)) {
      throw new AccountError("email_taken", "An account with that email already exists. Sign in instead.");
    }
    const id = `t${randomBytes(10).toString("hex")}`;
    const createdAt = this.now().toISOString();
    const passwordHash = await hashPassword(password);
    try {
      this.stmt("INSERT INTO accounts (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)").run(
        id,
        normalized,
        passwordHash,
        createdAt,
      );
    } catch (error) {
      if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
        throw new AccountError("email_taken", "An account with that email already exists. Sign in instead.");
      }
      throw error;
    }
    return { id, email: normalized, createdAt, tokenVersion: 1, lastCycleAt: null };
  }

  /**
   * Creates a passwordless account for ephemeral demo visitors without spending scrypt CPU/RAM.
   * The stored marker hash is rejected by `verifyPassword`, so password login is impossible.
   */
  createDemoAccount(email: string): Account {
    const normalized = normalizeEmail(email);
    if (!normalized) {
      throw new AccountError("invalid_email", "Enter a valid email address.");
    }
    const id = `t${randomBytes(10).toString("hex")}`;
    const createdAt = this.now().toISOString();
    this.stmt("INSERT INTO accounts (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)").run(
      id,
      normalized,
      "demo$disabled",
      createdAt,
    );
    return { id, email: normalized, createdAt, tokenVersion: 1, lastCycleAt: null };
  }

  async verifyLogin(email: string, password: string): Promise<Account | null> {
    const row = this.stmt("SELECT * FROM accounts WHERE email = ?").get(normalizeEmail(email) ?? "") as AccountRow | undefined;
    // Always run one scrypt so a missing account and a wrong password take the same time.
    const ok = await verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !ok) {
      return null;
    }
    this.stmt("UPDATE accounts SET last_login_at = ? WHERE id = ?").run(this.now().toISOString(), row.id);
    return toAccount(row);
  }

  get(id: string): Account | null {
    const row = this.stmt("SELECT * FROM accounts WHERE id = ?").get(id) as AccountRow | undefined;
    return row ? toAccount(row) : null;
  }

  findByEmail(email: string): Account | null {
    const row = this.stmt("SELECT * FROM accounts WHERE email = ?").get(email) as AccountRow | undefined;
    return row ? toAccount(row) : null;
  }

  list(): Account[] {
    return (this.stmt("SELECT * FROM accounts ORDER BY created_at").all() as unknown as AccountRow[]).map(toAccount);
  }

  count(): number {
    return Number((this.stmt("SELECT COUNT(*) AS n FROM accounts").get() as { n: number }).n);
  }

  markCycle(id: string, at: string): void {
    this.stmt("UPDATE accounts SET last_cycle_at = ? WHERE id = ?").run(at, id);
  }

  rotateToken(id: string): void {
    this.stmt("UPDATE accounts SET token_version = token_version + 1 WHERE id = ?").run(id);
  }

  deleteAccount(id: string): void {
    this.stmt("DELETE FROM sessions WHERE account_id = ?").run(id);
    this.stmt("DELETE FROM accounts WHERE id = ?").run(id);
    // Grants and their tokens are keyed by user id inside the OAuth KV.
    // ASCII ';' (0x3b) immediately follows ':' (0x3a), so these range bounds
    // scan the PRIMARY KEY index instead of full-scanning with LIKE.
    const deletePrefix = this.stmt("DELETE FROM kv WHERE key >= ? AND key < ?");
    deletePrefix.run(`grant:${id}:`, `grant:${id};`);
    deletePrefix.run(`token:${id}:`, `token:${id};`);
    this.adminTokens.delete(id);
    for (const key of this.personalTokens.keys()) {
      if (key.startsWith(`${id}:`)) this.personalTokens.delete(key);
    }
  }

  // --- per-tenant secrets -----------------------------------------------------
  //
  // Derived, never stored: HMAC of the server secret. The tenant "admin token" is the key material
  // for its encrypted source credentials (ADR-0039) and its CSRF tokens; the personal access token
  // is the door bearer for clients without OAuth. Rotating UNICORN_SECRET invalidates both — and
  // with them every stored source credential — exactly like rotating ADMIN_TOKEN on a Worker.

  /**
   * Short, one-way public display handle for a tenant's demo session (8 hex chars).
   * Non-reversible and never accepted as a credential — safe to show in the UI footer.
   */
  publicSessionHandle(id: string): string {
    return createHmac("sha256", this.secret).update(`demo-sid:${id}`).digest("hex").slice(0, 8);
  }

  tenantAdminToken(id: string): string {
    const cached = this.adminTokens.get(id);
    if (cached !== undefined) return cached;
    const token = createHmac("sha256", this.secret).update(`tenant-admin:${id}`).digest("hex");
    if (this.adminTokens.size >= 256) {
      const oldest = this.adminTokens.keys().next().value;
      if (oldest !== undefined) this.adminTokens.delete(oldest);
    }
    this.adminTokens.set(id, token);
    return token;
  }

  personalToken(account: Account): string {
    const key = `${account.id}:${account.tokenVersion}`;
    const cached = this.personalTokens.get(key);
    if (cached !== undefined) return cached;
    const mac = createHmac("sha256", this.secret).update(`pat:${key}`).digest("base64url").slice(0, 32);
    const token = `uni_${account.id}_${mac}`;
    if (this.personalTokens.size >= 256) {
      const oldest = this.personalTokens.keys().next().value;
      if (oldest !== undefined) this.personalTokens.delete(oldest);
    }
    this.personalTokens.set(key, token);
    return token;
  }

  resolvePersonalToken(token: string): Account | null {
    const match = token.match(/^uni_(t[0-9a-f]{20})_[A-Za-z0-9_-]{32}$/);
    if (!match) return null;
    const account = this.get(match[1]!);
    if (!account) return null;
    const expected = Buffer.from(this.personalToken(account));
    const given = Buffer.from(token);
    return expected.length === given.length && timingSafeEqual(expected, given) ? account : null;
  }

  // --- sessions ---------------------------------------------------------------

  createSession(accountId: string, ttlMs: number = SESSION_DAYS * 86_400_000): { token: string; expiresAt: Date } {
    const token = randomBytes(32).toString("base64url");
    const now = this.now();
    const expiresAt = new Date(now.getTime() + Math.max(1_000, ttlMs));
    this.stmt("INSERT INTO sessions (token_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(
      sha256(token),
      accountId,
      now.toISOString(),
      expiresAt.toISOString(),
    );
    return { token, expiresAt };
  }

  sessionAccount(token: string | null): Account | null {
    if (!token) return null;
    const row = this.stmt(
      "SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ? AND s.expires_at > ?",
    ).get(sha256(token), this.now().toISOString()) as AccountRow | undefined;
    return row ? toAccount(row) : null;
  }

  deleteSession(token: string): void {
    this.stmt("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  }

  pruneSessions(): void {
    this.stmt("DELETE FROM sessions WHERE expires_at <= ?").run(this.now().toISOString());
    this.stmt("DELETE FROM kv WHERE expires_at IS NOT NULL AND expires_at <= ?").run(Math.floor(this.now().getTime() / 1000));
  }

  /** Reclaims freed pages and truncates the WAL file so `control.sqlite` stays compact on disk. */
  compact(maxPages: number = 200): void {
    try {
      const pages = Math.max(1, Math.floor(maxPages));
      this.db.exec(`PRAGMA incremental_vacuum(${pages}); PRAGMA wal_checkpoint(TRUNCATE);`);
    } catch {
      // Best-effort maintenance; never fail requests or scheduler ticks.
    }
  }

  /** Checkpoints WAL and closes the control database cleanly on shutdown. */
  close(): void {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      // Ignore checkpoint failures on shutdown.
    }
    this.db.close();
  }

  // --- KV (the OAuth provider's store) ----------------------------------------

  kv(): KVNamespace {
    return new SqliteKv((sql) => this.stmt(sql), () => this.now()) as unknown as KVNamespace;
  }
}

export class AccountError extends Error {
  constructor(
    readonly code: "invalid_email" | "weak_password" | "email_taken",
    message: string,
  ) {
    super(message);
    this.name = "AccountError";
  }
}

// Implements the subset of Workers KV that @cloudflare/workers-oauth-provider uses: get (text or
// json), put (with expirationTtl / expiration), delete, and prefix list with a cursor.
class SqliteKv {
  constructor(
    private readonly stmt: (sql: string) => StatementSync,
    private readonly now: () => Date,
  ) {}

  private nowSeconds(): number {
    return Math.floor(this.now().getTime() / 1000);
  }

  async get(key: string, options?: { type?: string } | string): Promise<unknown> {
    const row = this.stmt("SELECT value, expires_at FROM kv WHERE key = ?").get(key) as { value: string; expires_at: number | null } | undefined;
    if (!row || (row.expires_at !== null && row.expires_at <= this.nowSeconds())) {
      return null;
    }
    const type = typeof options === "string" ? options : options?.type;
    return type === "json" ? JSON.parse(row.value) : row.value;
  }

  async put(key: string, value: string, options?: { expirationTtl?: number; expiration?: number }): Promise<void> {
    const expiresAt = options?.expiration ?? (options?.expirationTtl ? this.nowSeconds() + options.expirationTtl : null);
    this.stmt(
      "INSERT INTO kv (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at",
    ).run(key, String(value), expiresAt);
  }

  async delete(key: string): Promise<void> {
    this.stmt("DELETE FROM kv WHERE key = ?").run(key);
  }

  async list(options: { prefix?: string; limit?: number; cursor?: string | null } = {}): Promise<{
    keys: Array<{ name: string; expiration?: number }>;
    list_complete: boolean;
    cursor?: string;
  }> {
    const prefix = options.prefix ?? "";
    const limit = Math.min(options.limit ?? 1000, 1000);
    const after = options.cursor ? Buffer.from(options.cursor, "base64url").toString("utf8") : "";
    const rows = this.stmt(
      `SELECT key, expires_at FROM kv
       WHERE key >= ? AND key < ? AND key > ? AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY key LIMIT ?`,
    )
      .all(prefix, `${prefix}￿`, after, this.nowSeconds(), limit + 1) as Array<{ key: string; expires_at: number | null }>;
    const page = rows.slice(0, limit);
    const complete = rows.length <= limit;
    return {
      keys: page.map((row) => (row.expires_at === null ? { name: row.key } : { name: row.key, expiration: row.expires_at })),
      list_complete: complete,
      ...(complete ? {} : { cursor: Buffer.from(page.at(-1)!.key, "utf8").toString("base64url") }),
    };
  }
}

function toAccount(row: AccountRow): Account {
  return { id: row.id, email: row.email, createdAt: row.created_at, tokenVersion: Number(row.token_version), lastCycleAt: row.last_cycle_at };
}

function normalizeEmail(email: string): string | null {
  const trimmed = email.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed) && trimmed.length <= 254 ? trimmed : null;
}

function scryptAsync(password: string, salt: Buffer, keylen: number, options: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = await scryptAsync(password, Buffer.from(salt, "base64"), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return timingSafeEqual(expected, actual);
}

// Well-formed dummy scrypt hash (16-byte salt, 64-byte digest) so missing-account logins run the
// exact same scrypt work without blocking startup with a synchronous scrypt call.
const DUMMY_HASH = `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${randomBytes(16).toString("base64")}$${randomBytes(SCRYPT.keylen).toString("base64")}`;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
