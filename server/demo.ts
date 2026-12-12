// Per-visitor isolated demo mode for the hosted server (docs/DEMO-PER-VISITOR.md in
// unicorn-internal). Each visitor browser gets its own seeded SQLite tenant file that lives for
// a bounded TTL (default 24 h), capped in total count and per-IP creation rate, with outbound
// network blocked and automatic garbage collection of expired copies, orphan files, and in-memory
// rate-limit state.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { copyFile, rename } from "node:fs/promises";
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
  registerPerIpPerHour: number;
  mcpPerMinute: number;
  panelWritesPerMinute: number;
  maxOAuthClients: number;
  orphanGraceMs: number;
}

export const DEFAULT_DEMO_OPTIONS: DemoOptions = {
  token: "unicorn-demo",
  ttlMs: 24 * 60 * 60 * 1000,
  maxInstances: 500,
  perIpPerHour: 12,
  registerPerIpPerHour: 20,
  mcpPerMinute: 60,
  panelWritesPerMinute: 120,
  maxOAuthClients: 2_000,
  orphanGraceMs: 5 * 60 * 1000,
};

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const TOKEN_HMAC_KEY = randomBytes(32);
const TENANT_FILE_RE = /^(t[0-9a-f]{20})\.sqlite(?:-wal|-shm)?$/;
const DEMO_TEMPLATE_FILE = "_demo-template.sqlite";

export class DemoLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DemoLimitError";
  }
}

export class DemoInstances {
  readonly options: DemoOptions;
  private readonly ipHits = new Map<string, number[]>();
  private readonly registerHits = new Map<string, number[]>();
  private readonly mcpHits = new Map<string, number[]>();
  private readonly panelWriteHits = new Map<string, number[]>();
  private readonly provisioning = new Set<string>();
  private readonly expectedTokenDigest: Buffer;
  private templateDay: string | null = null;
  private templateBuild: Promise<string> | null = null;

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
      registerPerIpPerHour: Math.max(1, options.registerPerIpPerHour ?? DEFAULT_DEMO_OPTIONS.registerPerIpPerHour),
      mcpPerMinute: Math.max(1, options.mcpPerMinute ?? DEFAULT_DEMO_OPTIONS.mcpPerMinute),
      panelWritesPerMinute: Math.max(1, options.panelWritesPerMinute ?? DEFAULT_DEMO_OPTIONS.panelWritesPerMinute),
      maxOAuthClients: Math.max(10, options.maxOAuthClients ?? DEFAULT_DEMO_OPTIONS.maxOAuthClients),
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

  /** Sliding 1-hour per-IP rate limit for unauthenticated OAuth DCR (`POST /register`). */
  allowRegister(ip: string): boolean {
    const nowMs = this.now().getTime();
    const cutoff = nowMs - HOUR_MS;
    const recent = (this.registerHits.get(ip) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.options.registerPerIpPerHour) {
      this.registerHits.set(ip, recent);
      return false;
    }
    recent.push(nowMs);
    this.registerHits.set(ip, recent);
    return true;
  }

  /** Sliding 1-minute per-tenant write rate limit for `/panel/*` & `/settings/*` POSTs in demo mode. */
  allowPanelWrite(tenantId: string): boolean {
    const nowMs = this.now().getTime();
    const cutoff = nowMs - MINUTE_MS;
    const recent = (this.panelWriteHits.get(tenantId) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.options.panelWritesPerMinute) {
      this.panelWriteHits.set(tenantId, recent);
      return false;
    }
    recent.push(nowMs);
    this.panelWriteHits.set(tenantId, recent);
    return true;
  }

  private async ensureTemplate(dir: string, at: Date): Promise<string> {
    const day = at.toISOString().slice(0, 10);
    const templatePath = join(dir, DEMO_TEMPLATE_FILE);
    for (;;) {
      if (this.templateDay === day && existsSync(templatePath)) {
        return templatePath;
      }
      if (this.templateBuild) {
        await this.templateBuild.catch(() => undefined);
        continue;
      }
      const tmpPath = join(dir, `_demo-template-${randomBytes(4).toString("hex")}.tmp.sqlite`);
      const build = (async () => {
        try {
          await this.tenants.buildDemoTemplateFile(tmpPath, at);
          await rename(tmpPath, templatePath);
          this.templateDay = day;
          return templatePath;
        } catch (error) {
          for (const suffix of ["", "-wal", "-shm"]) {
            if (existsSync(tmpPath + suffix)) rmSync(tmpPath + suffix, { force: true });
          }
          throw error;
        }
      })().finally(() => {
        if (this.templateBuild === build) {
          this.templateBuild = null;
        }
      });
      this.templateBuild = build;
      return build;
    }
  }

  private pruneRateLimits(nowMs: number): void {
    const ipCutoff = nowMs - HOUR_MS;
    for (const [ip, hits] of this.ipHits) {
      const kept = hits.filter((ts) => ts > ipCutoff);
      if (kept.length === 0) this.ipHits.delete(ip);
      else if (kept.length !== hits.length) this.ipHits.set(ip, kept);
    }

    for (const [ip, hits] of this.registerHits) {
      const kept = hits.filter((ts) => ts > ipCutoff);
      if (kept.length === 0) this.registerHits.delete(ip);
      else if (kept.length !== hits.length) this.registerHits.set(ip, kept);
    }

    const mcpCutoff = nowMs - MINUTE_MS;
    for (const [tenantId, hits] of this.mcpHits) {
      const kept = hits.filter((ts) => ts > mcpCutoff);
      if (kept.length === 0) this.mcpHits.delete(tenantId);
      else if (kept.length !== hits.length) this.mcpHits.set(tenantId, kept);
    }

    for (const [tenantId, hits] of this.panelWriteHits) {
      const kept = hits.filter((ts) => ts > mcpCutoff);
      if (kept.length === 0) this.panelWriteHits.delete(tenantId);
      else if (kept.length !== hits.length) this.panelWriteHits.set(tenantId, kept);
    }
  }

  /**
   * Opens a fresh seeded demo copy for a visitor: enforces the per-IP hourly sliding window,
   * reaps expired copies, evicts the oldest live copies when at capacity, creates a passwordless
   * account, and clones the reusable daily golden SQLite template asynchronously (falling back
   * to in-memory seeding when no filesystem directory is configured).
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
    // Single control.list() pass: reap expired demo copies and collect live ones in creation order.
    // Accounts actively being provisioned are protected from expiry and eviction.
    const liveDemo: Account[] = [];
    for (const existing of this.control.list()) {
      if (!this.isDemoAccount(existing)) continue;
      if (!this.provisioning.has(existing.id) && Date.parse(existing.createdAt) + this.options.ttlMs <= nowMs) {
        this.remove(existing.id, "expired");
      } else {
        liveDemo.push(existing);
      }
    }
    this.pruneRateLimits(nowMs);

    // Evict oldest non-provisioning demo accounts until there is room for one more.
    let remaining = liveDemo.length;
    for (const oldest of liveDemo) {
      if (remaining < this.options.maxInstances) break;
      if (this.provisioning.has(oldest.id)) continue;
      this.remove(oldest.id, "evicted");
      remaining -= 1;
    }
    if (remaining >= this.options.maxInstances) {
      throw new DemoLimitError(
        "Too many demo copies are opening at once. Wait a moment and try again.",
      );
    }

    // Record synchronously before any await so concurrent bursts from one IP cannot race the cap.
    recentIp.push(nowMs);
    this.ipHits.set(ip, recentIp);

    const email = `visitor-${randomBytes(6).toString("hex")}@${DEMO_EMAIL_DOMAIN}`;
    const account = this.control.createDemoAccount(email);
    this.provisioning.add(account.id);
    const started = Date.now();
    try {
      const dir = this.tenants.tenantsDir();
      const destPath = this.tenants.tenantFilePath(account.id);
      if (dir && destPath) {
        const templatePath = await this.ensureTemplate(dir, nowDate);
        await copyFile(templatePath, destPath);
        // Open handle to apply runtime PRAGMAs (WAL, max_page_count, trusted_schema) and warm LRU.
        this.tenants.database(account.id);
      } else {
        await this.tenants.withEnv(account.id, (env) => seedDemo(env.DB, nowDate, { origin: this.tenants.publicUrl }));
        this.tenants.checkpoint(account.id);
      }
    } catch (error) {
      this.remove(account.id, "seed_failed");
      throw error;
    } finally {
      this.provisioning.delete(account.id);
    }

    const live = remaining + 1;
    this.log({ event: "demo_opened", tenant: account.id, ms: Date.now() - started, live });
    return { account, expiresAt: this.expiresAt(account) };
  }

  /** Deletes every expired demo copy and drops stale in-memory rate-limit counters. */
  reap(): number {
    const nowMs = this.now().getTime();
    let removed = 0;
    for (const account of this.control.list()) {
      if (!this.isDemoAccount(account) || this.provisioning.has(account.id)) continue;
      if (Date.parse(account.createdAt) + this.options.ttlMs <= nowMs) {
        this.remove(account.id, "expired");
        removed += 1;
      }
    }

    this.pruneRateLimits(nowMs);

    return removed;
  }

  remove(id: string, reason: "expired" | "evicted" | "seed_failed"): void {
    this.control.deleteAccount(id);
    this.tenants.destroy(id);
    this.mcpHits.delete(id);
    this.panelWriteHits.delete(id);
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
      if (known.has(id) || this.tenants.isOpen(id) || this.provisioning.has(id)) continue;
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
  stats(): { trackedIps: number; trackedRegisters: number; trackedMcpTenants: number; trackedPanelTenants: number } {
    return {
      trackedIps: this.ipHits.size,
      trackedRegisters: this.registerHits.size,
      trackedMcpTenants: this.mcpHits.size,
      trackedPanelTenants: this.panelWriteHits.size,
    };
  }
}

export function createOutboundFetchGuard(_baseFetch?: typeof fetch): typeof fetch {
  return ((_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
    return Promise.reject(new Error("Outbound network requests are disabled in demo mode."));
  }) as typeof fetch;
}

/**
 * Replaces `globalThis.fetch` with a strict guard that rejects every outbound network request
 * in demo mode (zero SSRF, zero credential probing, zero Web Push relay). Call once at startup
 * in demo mode. Returns a restore callback for tests.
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
