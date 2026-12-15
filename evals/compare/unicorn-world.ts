// unicorn's side of the comparison: a D1 database filled the way production fills it. Through
// the semester, once a day at 09:00 Melbourne, the real EdPlugin, MoodlePlugin and OnTrackPlugin
// pull from the same fake Ed, Moodle and OnTrack APIs the source servers read, the kernel ingests
// what they return, and the cycle's own steps follow (archive, label, TERM memory, daily digest,
// the last-cycle record that status() reads). After each cycle perception judges new items as it
// does in production, reading staff replies through the plugin. Nothing is injected, so unicorn's
// real gaps show: it reads Moodle's timeline, assignment intros/attachments and gradebook, OnTrack
// projects/tasks/comments, and Ed threads (with replies reaching it through perception).
//
// Perception calls Gemini Decision. Its answers are cached in evals/compare/judgments.json, keyed
// by input and questions, so fixtures rebuild the same everywhere without a key; a cache miss
// without GEMINI_API_KEY stops the build rather than leave a world with fewer judgments.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { D1BriefStore } from "../../src/briefs";
import { runDailyDigest } from "../../src/digest";
import { labelStructure } from "../../src/kernel/courses";
import { D1ItemStore } from "../../src/kernel/d1-item-store";
import { ingestFiles, type PulledFile } from "../../src/kernel/item-files";
import { Kernel } from "../../src/kernel/kernel";
import { D1MemoryStore } from "../../src/memory";
import { GeminiDecisionJudge } from "../../src/perception/gemini-decision";
import type { Judge, Judgment, Question } from "../../src/perception/judge";
import { perceive, perceivedLinks } from "../../src/perception/perceive";
import { staffReplyPosts } from "../../src/perception/run";
import { EdPlugin } from "../../src/plugins/campus/ed-plugin";
import { MoodlePlugin } from "../../src/plugins/campus/moodle-plugin";
import { OnTrackPlugin } from "../../src/plugins/campus/ontrack-plugin";
import { archiveMissing } from "../../src/retention";
import { D1SettingsRepository } from "../../src/settings";
import { refreshTermMemory } from "../../src/term";
import { openMigratedFileDb } from "../support/world";
import { ED_API, fakeEdFetch } from "./fake-ed";
import { courseGrades, fakeMoodleFetch, MOODLE_BASE } from "./fake-moodle";
import { fakeOnTrackFetch, ONTRACK_BASE } from "./fake-ontrack";
import { generateWorld, LAST_SYNC, mel, type SemesterWorld, syncTimes, ZONE } from "./semester";
import type { Variant } from "./variants";

export { VARIANTS, type Variant } from "./variants";

/** A judge that answers from the cache and asks Gemini Decision only on a miss. */
export class CachedJudge implements Judge {
  readonly name = "gemini-decision";
  readonly model = "gemini-decision-1";
  private readonly cache: Record<string, Judgment>;
  private readonly inner: Judge | null;
  misses = 0;

  constructor(private readonly file: string, apiKey = process.env.GEMINI_API_KEY) {
    this.cache = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    this.inner = apiKey ? new GeminiDecisionJudge(apiKey) : null;
  }

  async judge(input: string, questions: Question[]): Promise<Judgment> {
    const key = createHash("sha256").update(JSON.stringify([input, questions])).digest("hex").slice(0, 32);
    const hit = this.cache[key];
    if (hit) return hit;
    if (!this.inner) throw new Error("compare: a perception judgment is not cached; rebuild once with GEMINI_API_KEY set to fill evals/compare/judgments.json.");
    this.misses += 1;
    const judgment = await this.inner.judge(input, questions);
    this.cache[key] = judgment;
    return judgment;
  }

  save(): void {
    const sorted = Object.fromEntries(Object.entries(this.cache).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(this.file, `${JSON.stringify(sorted, null, 1)}\n`);
  }
}

export interface FixtureReport {
  variant: string;
  syncs: number;
  failedSyncs: Record<string, number>;
  items: number;
  annotations: number;
}

/** One unicorn install over the fake world: `sync(time)` runs one cycle and its perception step. */
export class UnicornSyncer {
  private clock = new Date(mel("2026-03-02 09:00"));
  readonly failedSyncs: Record<string, number> = {};
  private readonly now = () => this.clock;
  private readonly at = () => this.clock.toISOString();
  private readonly ed: EdPlugin;
  private readonly plugins: Array<{ id: string; pull: () => Promise<import("../../src/kernel/types").ItemInput[]>; complete?: () => string[]; files?: () => PulledFile[] }>;
  private readonly kernel: Kernel;
  private readonly memory: D1MemoryStore;
  readonly briefs: D1BriefStore;
  private readonly perceptionOn: boolean;

  constructor(private readonly db: D1Database, private readonly variant: Variant, private readonly judge: Judge | null, world: SemesterWorld = generateWorld()) {
    const at = this.at;
    this.ed = new EdPlugin({ token: "eval-token", apiBaseUrl: ED_API, fetch: fakeEdFetch(world, { at, expired: this.expiredSince("edstem") }), now: this.now });
    const moodle = new MoodlePlugin({
      baseUrl: MOODLE_BASE,
      session: "eval-session",
      fetch: fakeMoodleFetch(world, { at, expired: this.expiredSince("moodle") }),
      now: this.now,
      readGrades: async (ids) => ids.map((id) => courseGrades(world, world.units.find((unit) => unit.moodleId === id)!, at())),
    });
    const ontrack = new OnTrackPlugin({
      baseUrl: ONTRACK_BASE,
      username: "srivera",
      token: "eval-token",
      fetch: fakeOnTrackFetch(world, { at, expired: this.expiredSince("ontrack") }),
      now: this.now,
    });
    this.plugins = [this.ed, moodle, ontrack];
    this.kernel = new Kernel(new D1ItemStore(db), this.now);
    this.memory = new D1MemoryStore(db, this.now);
    this.briefs = new D1BriefStore(db, this.now);
    this.perceptionOn = variant.perception !== false && judge !== null;
  }

  private expiredSince(source: "moodle" | "edstem" | "ontrack") {
    return () => {
      const since = this.variant.expired?.[source];
      return since !== undefined && this.at() >= since;
    };
  }

  async init(): Promise<void> {
    const settings = new D1SettingsRepository(this.db);
    await settings.save({ ...(await settings.get()), timezone: ZONE });
  }

  async sync(time: string): Promise<void> {
    const db = this.db;
    this.clock = new Date(time);
    const at = this.at;
    const now = this.now;
    // Carry lastOkAt / failingSince forward across cycles so stale or expired sources report how old their data is.
    const previousRow = await db.prepare("SELECT value_json FROM settings WHERE key = 'last_cycle'").first<{ value_json: string }>();
    const previousByPlugin = new Map<string, { lastOkAt?: string | null; failingSince?: string | null }>();
    if (previousRow) {
      const parsed = JSON.parse(previousRow.value_json) as { sources?: Array<{ plugin: string; lastSyncAt?: string; lastError?: string | null; lastOkAt?: string | null; failingSince?: string | null }> };
      for (const entry of parsed.sources ?? []) {
        previousByPlugin.set(entry.plugin, {
          lastOkAt: entry.lastOkAt ?? (entry.lastError ? null : entry.lastSyncAt ?? null),
          failingSince: entry.failingSince ?? (entry.lastError ? entry.lastSyncAt ?? null : null),
        });
      }
    }
    // runCycle's syncSources: pull every source, then ingest each in plugin order.
    const sources = [];
    for (const plugin of this.plugins) {
      const prev = previousByPlugin.get(plugin.id);
      try {
        const items = await plugin.pull();
        await this.kernel.ingest(items);
        const pulledFiles = plugin.files?.() ?? [];
        if (pulledFiles.length > 0) await ingestFiles(db, pulledFiles, at());
        const complete = plugin.complete?.() ?? [];
        if (complete.length > 0) await archiveMissing(db, plugin.id, complete, items.map((item) => item.id), at());
        sources.push({ plugin: plugin.id, lastSyncAt: at(), lastOkAt: at(), failingSince: null, lastError: null, pulled: items.length, created: 0, updated: 0, unchanged: 0, events: 0 });
      } catch (error) {
        this.failedSyncs[plugin.id] = (this.failedSyncs[plugin.id] ?? 0) + 1;
        const status = (error as { status?: number }).status;
        const code = status === 401 || status === 403 ? "unauthorized" : status ? `http_${status}` : "sync_failed";
        sources.push({
          plugin: plugin.id,
          lastSyncAt: at(),
          lastOkAt: prev?.lastOkAt ?? null,
          failingSince: prev?.failingSince ?? at(),
          lastError: `pull:${code}`,
          pulled: 0,
          created: 0,
          updated: 0,
          unchanged: 0,
          events: 0,
        });
      }
    }
    const perceived = this.perceptionOn ? await perceivedLinks(db).catch(() => undefined) : undefined;
    const { labeled } = await labelStructure(db, { perceivedLinks: perceived });
    await refreshTermMemory(db, this.memory, this.briefs, now());
    const digest = await runDailyDigest(db, this.briefs, ZONE, now());
    await db
      .prepare(`INSERT INTO settings (key, value_json, updated_at) VALUES ('last_cycle', ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .bind(JSON.stringify({ at: at(), skipped: false, sources, labeled, digest, archived: 0 }), at())
      .run();

    // The perception step, a minute later, with its own budget (src/perception/run.ts). Production
    // runs it hourly at 20 items a run; a daily run takes the day's share at once.
    if (this.perceptionOn) {
      this.clock = new Date(this.clock.getTime() + 60_000);
      const edAlive = !this.expiredSince("edstem")();
      const ed = this.ed;
      await perceive(db, this.judge!, {
        mode: "on",
        limit: 24 * 20,
        now,
        staffReplies: edAlive
          ? async ({ source, itemId, kind }) => {
              const id = Number(itemId.replace(/^thread:/, ""));
              if (source !== ed.id || kind !== "thread" || !Number.isInteger(id)) return null;
              const view = await ed.thread(id);
              return staffReplyPosts([...view.answers, ...view.comments]);
            }
          : undefined,
      });
      await labelStructure(db, { perceivedLinks: await perceivedLinks(db) });
    }
  }
}

/** Builds one variant's database at `dbPath`, syncing day by day through the semester. */
export async function buildUnicornFixture(variant: Variant, dbPath: string, judge: Judge | null, world: SemesterWorld = generateWorld()): Promise<FixtureReport> {
  const { db, closeSqlite } = await openMigratedFileDb(dbPath, true);
  const syncer = new UnicornSyncer(db, variant, judge, world);
  await syncer.init();
  const times = [...syncTimes(variant.lastSync ?? LAST_SYNC), ...(variant.extraSyncs ?? [])];
  for (const time of times) await syncer.sync(time);

  // A student who uses unicorn has read the briefs it filed before today.
  const filed = await syncer.briefs.list();
  await syncer.briefs.markRead(filed.filter((brief) => brief.createdAt < mel("2026-04-22 00:00")).map((brief) => brief.id));

  const items = await db.prepare("SELECT COUNT(*) AS n FROM items WHERE archived_at IS NULL").first<{ n: number }>();
  const annotations = await db.prepare("SELECT COUNT(*) AS n FROM annotations").first<{ n: number }>().catch(() => ({ n: 0 }));
  closeSqlite();
  return { variant: variant.id, syncs: times.length, failedSyncs: syncer.failedSyncs, items: items?.n ?? 0, annotations: annotations?.n ?? 0 };
}

/** Runs more cycles on an existing database, as unicorn would between two of the student's checks. */
export async function syncDatabaseAt(dbPath: string, times: string[], judge: Judge | null, variant: Variant = { id: "base" }, world: SemesterWorld = generateWorld()): Promise<void> {
  const { db, closeSqlite } = await openMigratedFileDb(dbPath, false);
  try {
    const syncer = new UnicornSyncer(db, variant, judge, world);
    for (const time of times) await syncer.sync(time);
  } finally {
    closeSqlite();
  }
}
