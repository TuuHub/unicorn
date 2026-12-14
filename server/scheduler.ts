// The hosted counterpart of the Worker's self-renewing Durable Object alarm (ADR-0021): one loop
// in the server process that runs each tenant's cycle (src/runtime/cycle.ts runCycle, unchanged)
// once an hour, a few tenants at a time so one slow Moodle doesn't hold up everyone else.

import { runCycle as defaultRunCycle, type CycleResult, type Env } from "../src/runtime/cycle";
import { runPerception } from "../src/perception/run";
import type { ControlStore } from "./control";
import type { DemoInstances } from "./demo";
import type { TenantManager } from "./tenants";

export interface SchedulerOptions {
  control: ControlStore;
  tenants: TenantManager;
  demo?: DemoInstances;
  intervalMs?: number; // how often to look for due tenants (or reap demo copies)
  cycleMs?: number; // how often each tenant syncs
  orphanSweepIntervalMs?: number; // how often demo mode sweeps orphan files and compacts control.sqlite
  idleEvictMs?: number; // close idle tenant SQLite handles after this long in demo mode
  concurrency?: number;
  runCycle?: (env: Env) => Promise<CycleResult>;
  log?: (event: Record<string, unknown>) => void;
  now?: () => Date;
}

const DEFAULT_ORPHAN_SWEEP_MS = 60 * 60 * 1000;
const DEFAULT_DEMO_IDLE_EVICT_MS = 5 * 60 * 1000;

export class HostedScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly running = new Set<string>();
  private ticking = false;
  private lastHourlyMaintenanceAt = -Infinity;

  constructor(private readonly options: SchedulerOptions) {}

  start(): void {
    if (this.timer) return;
    const interval = setInterval(() => void this.tick(), this.options.intervalMs ?? 60_000);
    interval.unref?.();
    this.timer = interval;
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Runs every due tenant once (or reaps demo copies in demo mode). Exposed for tests. */
  async tick(): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    try {
      const now = (this.options.now ?? (() => new Date()))();
      if (this.options.demo) {
        const reaped = this.options.demo.reap();
        this.options.control.pruneSessions();
        const idleMs = this.options.idleEvictMs ?? DEFAULT_DEMO_IDLE_EVICT_MS;
        this.options.tenants.evictIdleOlderThan(idleMs, now.getTime());
        const sweepEvery = this.options.orphanSweepIntervalMs ?? DEFAULT_ORPHAN_SWEEP_MS;
        if (now.getTime() - this.lastHourlyMaintenanceAt >= sweepEvery) {
          this.lastHourlyMaintenanceAt = now.getTime();
          this.options.demo.sweepOrphans();
          this.options.control.compact();
        }
        return reaped;
      }
      const cycleMs = this.options.cycleMs ?? 60 * 60 * 1000;
      const due = this.options.control
        .list()
        .filter((account) => !this.running.has(account.id))
        .filter((account) => !account.lastCycleAt || now.getTime() - Date.parse(account.lastCycleAt) >= cycleMs);
      const queue = [...due];
      const workers = Array.from({ length: Math.min(this.options.concurrency ?? 3, queue.length) }, async () => {
        while (queue.length > 0) {
          const account = queue.shift()!;
          await this.runOne(account.id);
        }
      });
      await Promise.all(workers);
      this.options.control.pruneSessions();
      return due.length;
    } finally {
      this.ticking = false;
    }
  }

  private async runOne(id: string): Promise<void> {
    const log = this.options.log ?? ((event) => console.log(JSON.stringify(event)));
    // Perception (ADR-0067) follows the cycle; it does nothing without a judge key. Tenant envs
    // (server/tenants.ts) carry no key on purpose: hosted stays off until the operator decides
    // who pays for the calls, and then the key is wired through TenantConfig.
    const run = this.options.runCycle ?? ((env: Env) => defaultRunCycle(env, false).then(async (cycle) => (await runPerception(env), cycle)));
    this.running.add(id);
    const started = Date.now();
    try {
      if (!this.options.control.get(id)) return; // deleted while queued
      const cycle = await this.options.tenants.withEnv(id, (env) => run(env));
      // Counts only — never titles or content (same rule as the Worker's alarm log).
      log({
        event: "tenant_cycle_completed",
        tenant: id,
        ms: Date.now() - started,
        sources: cycle.sources.length,
        errors: cycle.sources.filter((source) => source.lastError).length,
      });
    } catch (error) {
      log({ event: "tenant_cycle_failed", tenant: id, message: error instanceof Error ? error.message : String(error) });
    } finally {
      // Marked even on failure, so a broken tenant retries next hour rather than every minute.
      if (this.options.control.get(id)) this.options.control.markCycle(id, new Date().toISOString());
      this.running.delete(id);
    }
  }
}
