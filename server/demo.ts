// Per-visitor isolated demo mode for the hosted server (docs/DEMO-PER-VISITOR.md in
// unicorn-internal). Each visitor browser gets its own seeded SQLite tenant file that lives for
// a bounded TTL (default 24 h), capped in total count and per-IP creation rate, with outbound
// network blocked and automatic garbage collection of expired copies, orphan files, and in-memory
// rate-limit state.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { seedDemo } from "../src/demo/seed";
import type { Account, ControlStore } from "./control";
import type { TenantManager } from "./tenants";

export const DEMO_EMAIL_DOMAIN = "demo.invalid";

export interface DemoOptions {
  token: string;
  ttlMs: number;
  maxInstances: number;
  perIpPerHour: number;
  mcpPerMinute: number;
  orphanGraceMs: number;
}

export const DEFAULT_DEMO_OPTIONS: DemoOptions = {
  token: "unicorn-demo",
  ttlMs: 24 * 60 * 60 * 1000,
  maxInstances: 500,
  perIpPerHour: 12,
  mcpPerMinute: 60,
  orphanGraceMs: 5 * 60 * 1000,
};

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const TOKEN_HMAC_KEY = randomBytes(32);
const TENANT_FILE_RE = /^(t[0-9a-f]{20})\.sqlite(?:-wal|-shm)?$/;

const ALLOWED_PUSH_HOSTS = [
  "push.apple.com",
  "fcm.googleapis.com",
  "push.services.mozilla.com",
  "notify.windows.com",
] as const;

export class DemoLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DemoLimitError";
  }
}

export class DemoInstances {
  readonly options: DemoOptions;
  private readonly ipHits = new Map<string, number[]>();
  private readonly mcpHits = new Map<string, number[]>();
  private readonly expectedTokenDigest: Buffer;

  constructor(
    private readonly control: ControlStore,
    private readonly tenants: TenantManager,
    options: Partial<DemoOptions> = {},
    private readonly log: (event: Record<string, unknown>) => void = (event) => console.log(JSON.stringify(event)),
    private readonly now: () => Date = () => new Date(),
  ) {
    this.options = {
      token: options.token ?? DEFAULT_DEMO_OPTIONS.token,
      ttlMs: options.ttlMs ?? DEFAULT_DEMO_OPTIONS.ttlMs,
      maxInstances: Math.max(1, options.maxInstances ?? DEFAULT_DEMO_OPTIONS.maxInstances),
      perIpPerHour: Math.max(1, options.perIpPerHour ?? DEFAULT_DEMO_OPTIONS.perIpPerHour),
      mcpPerMinute: Math.max(1, options.mcpPerMinute ?? DEFAULT_DEMO_OPTIONS.mcpPerMinute),
      orphanGraceMs: Math.max(0, options.orphanGraceMs ?? DEFAULT_DEMO_OPTIONS.orphanGraceMs),
    };
    this.expectedTokenDigest = hmacToken(this.options.token);
  }

  get token(): string {
    return this.options.token;
  }

  get ttlMs(): number {
    return this.options.ttlMs;
  }

  get ttlHours(): number {
    return Math.max(1, Math.round(this.options.ttlMs / HOUR_MS));
  }

  isDemoAccount(account: Pick<Account, "email">): boolean {
    return account.email.endsWith(`@${DEMO_EMAIL_DOMAIN}`);
  }

  verifyToken(candidate: string): boolean {
    const actual = hmacToken(candidate);
    return timingSafeEqual(actual, this.expectedTokenDigest);
  }

  expiresAt(account: Pick<Account, "createdAt">): Date {
    return new Date(Date.parse(account.createdAt) + this.options.ttlMs);
  }

  isExpired(account: Pick<Account, "createdAt" | "email">, at: Date = this.now()): boolean {
    if (!this.isDemoAccount(account)) return false;
    return Date.parse(account.createdAt) + this.options.ttlMs <= at.getTime();
  }

  /** Sliding 1-minute per-tenant rate limit for `/mcp` in demo mode. */
  allowMcpCall(tenantId: string): boolean {
    const nowMs = this.now().getTime();
    const cutoff = nowMs - MINUTE_MS;
    const recent = (this.mcpHits.get(tenantId) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.options.mcpPerMinute) {
      this.mcpHits.set(tenantId, recent);
      return false;
    }
    recent.push(nowMs);
    this.mcpHits.set(tenantId, recent);
    return true;
  }

  /**
   * Opens a fresh seeded demo copy for a visitor: enforces the per-IP hourly sliding window,
   * reaps expired copies, evicts the oldest live copies when at capacity, creates a passwordless
   * account, runs migrations + `seedDemo`, and truncates the WAL so the file starts compact.
   */
  async open(ip: string): Promise<{ account: Account; expiresAt: Date }> {
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const ipCutoff = nowMs - HOUR_MS;
    const recentIp = (this.ipHits.get(ip) ?? []).filter((ts) => ts > ipCutoff);
    if (recentIp.length >= this.options.perIpPerHour) {
      this.ipHits.set(ip, recentIp);
      throw new DemoLimitError(
        `Too many demo copies opened from this network (limit: ${this.options.perIpPerHour} per hour). Wait a bit and try again.`,
      );
    }
    // Record synchronously before any await so concurrent bursts from one IP cannot race the cap.
    recentIp.push(nowMs);
    this.ipHits.set(ip, recentIp);

    this.reap();

    // Evict oldest demo accounts until there is room for one more.
    const liveDemo = this.control.list().filter((account) => this.isDemoAccount(account));
    let remaining = liveDemo.length;
    for (const oldest of liveDemo) {
      if (remaining < this.options.maxInstances) break;
      this.remove(oldest.id, "evicted");
      remaining -= 1;
    }

    const email = `visitor-${randomBytes(6).toString("hex")}@${DEMO_EMAIL_DOMAIN}`;
    const account = this.control.createDemoAccount(email);
    const started = Date.now();
    try {
      await this.tenants.withEnv(account.id, (env) => seedDemo(env.DB, this.now()));
      this.tenants.checkpoint(account.id);
    } catch (error) {
      this.remove(account.id, "seed_failed");
      throw error;
    }

    const live = this.control.list().filter((entry) => this.isDemoAccount(entry)).length;
    this.log({ event: "demo_opened", tenant: account.id, ms: Date.now() - started, live });
    return { account, expiresAt: this.expiresAt(account) };
  }

  /** Deletes every expired demo copy and drops stale in-memory rate-limit counters. */
  reap(): number {
    const nowMs = this.now().getTime();
    let removed = 0;
    for (const account of this.control.list()) {
      if (!this.isDemoAccount(account)) continue;
      if (Date.parse(account.createdAt) + this.options.ttlMs <= nowMs) {
        this.remove(account.id, "expired");
        removed += 1;
      }
    }

    const ipCutoff = nowMs - HOUR_MS;
    for (const [ip, hits] of this.ipHits) {
      const kept = hits.filter((ts) => ts > ipCutoff);
      if (kept.length === 0) this.ipHits.delete(ip);
      else if (kept.length !== hits.length) this.ipHits.set(ip, kept);
    }

    const mcpCutoff = nowMs - MINUTE_MS;
    for (const [tenantId, hits] of this.mcpHits) {
      const kept = hits.filter((ts) => ts > mcpCutoff);
      if (kept.length === 0) this.mcpHits.delete(tenantId);
      else if (kept.length !== hits.length) this.mcpHits.set(tenantId, kept);
    }

    return removed;
  }

  remove(id: string, reason: "expired" | "evicted" | "seed_failed"): void {
    this.control.deleteAccount(id);
    this.tenants.destroy(id);
    this.mcpHits.delete(id);
    this.log({ event: "demo_removed", tenant: id, reason });
  }

  /**
   * Deletes orphan `tenants/t*.sqlite*` files whose account row no longer exists (e.g. after a
   * crash mid-seed or mid-destroy) and whose newest file mtime is older than `orphanGraceMs`
   * (default 5 min), so a copy being created right now is never touched.
   */
  sweepOrphans(): number {
    const dir = this.tenants.tenantsDir();
    if (!dir || !existsSync(dir)) return 0;

    const known = new Set(this.control.list().map((account) => account.id));
    const grouped = new Map<string, string[]>();
    for (const name of readdirSync(dir)) {
      const match = name.match(TENANT_FILE_RE);
      if (!match) continue;
      const id = match[1]!;
      const list = grouped.get(id) ?? [];
      list.push(join(dir, name));
      grouped.set(id, list);
    }

    const nowMs = this.now().getTime();
    let removed = 0;
    for (const [id, files] of grouped) {
      if (known.has(id) || this.tenants.isOpen(id)) continue;
      let newestMtime = 0;
      for (const file of files) {
        try {
          const stat = statSync(file);
          if (stat.mtimeMs > newestMtime) newestMtime = stat.mtimeMs;
        } catch {
          // File disappeared concurrently; ignore.
        }
      }
      if (newestMtime === 0 || nowMs - newestMtime < this.options.orphanGraceMs) continue;
      let deletedAny = false;
      for (const file of files) {
        try {
          rmSync(file, { force: true });
          deletedAny = true;
        } catch {
          // Ignore best-effort cleanup errors.
        }
      }
      if (deletedAny) {
        removed += 1;
        this.log({ event: "demo_orphan_removed", tenant: id });
      }
    }
    return removed;
  }

  /** Exposed for tests and health telemetry. */
  stats(): { trackedIps: number; trackedMcpTenants: number } {
    return { trackedIps: this.ipHits.size, trackedMcpTenants: this.mcpHits.size };
  }
}

export function isAllowedDemoOutboundUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return ALLOWED_PUSH_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

export function createOutboundFetchGuard(baseFetch: typeof fetch): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (!isAllowedDemoOutboundUrl(rawUrl)) {
      return Promise.reject(new Error("Outbound network requests are disabled in demo mode."));
    }
    return baseFetch(input, init);
  }) as typeof fetch;
}

/**
 * Replaces `globalThis.fetch` with a guard that rejects every outbound request except HTTPS calls
 * to Web Push services. Call once at startup in demo mode. Returns a restore callback for tests.
 */
export function blockOutboundFetch(): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = createOutboundFetchGuard(original);
  return () => {
    globalThis.fetch = original;
  };
}

function hmacToken(value: string): Buffer {
  return createHmac("sha256", TOKEN_HMAC_KEY).update(value).digest();
}
