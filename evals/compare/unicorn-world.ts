// unicorn's side of the comparison: a D1 database filled the way production fills it. Through
// the semester, once a day at 09:00 Melbourne, the real EdPlugin and MoodlePlugin pull from the
// same fake Ed and Moodle APIs the source servers read, the kernel ingests what they return, and
// the cycle's own steps follow (archive, label, TERM memory, daily digest, the last-cycle record
// that status() reads). After each cycle perception judges new items as it does in production,
// reading staff replies through the plugin. Nothing is injected, so unicorn's real gaps show:
// it has no OnTrack plugin, it reads Moodle's timeline and gradebook but not activity pages or
// announcements, and an Ed reply reaches it only through perception.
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
import { Kernel } from "../../src/kernel/kernel";
import { D1MemoryStore } from "../../src/memory";
import { GeminiDecisionJudge } from "../../src/perception/gemini-decision";
import type { Judge, Judgment, Question } from "../../src/perception/judge";
import { perceive, perceivedLinks } from "../../src/perception/perceive";
import { staffPosts } from "../../src/perception/run";
import { EdPlugin } from "../../src/plugins/campus/ed-plugin";
import { MoodlePlugin } from "../../src/plugins/campus/moodle-plugin";
import { archiveMissing } from "../../src/retention";
import { D1SettingsRepository } from "../../src/settings";
import { refreshTermMemory } from "../../src/term";
import { openMigratedFileDb } from "../support/world";
import { ED_API, fakeEdFetch } from "./fake-ed";
import { courseGrades, fakeMoodleFetch, MOODLE_BASE } from "./fake-moodle";
import { generateWorld, LAST_SYNC, mel, type SemesterWorld, syncTimes, ZONE } from "./semester";

/** One fixture: which sessions failed from when, and when the last sync ran. */
export interface Variant {
  id: string;
  /** Source id to the moment its session stopped working. */
  expired?: Partial<Record<"moodle" | "edstem", string>>;
  lastSync?: string;
  /** Perception off: arm C0, which prices the judgments. */
  perception?: boolean;
}

export const VARIANTS: Record<string, Variant> = {
  base: { id: "base" },
  "no-perception": { id: "no-perception", perception: false },
  "moodle-today": { id: "moodle-today", expired: { moodle: mel("2026-04-22 07:00") } },
  "ed-today": { id: "ed-today", expired: { edstem: mel("2026-04-22 07:00") } },
  "moodle-3d": { id: "moodle-3d", expired: { moodle: mel("2026-04-19 07:00") } },
  // Session 1 of the stale-fact memory scenario runs on Saturday 18 April.
  apr18: { id: "apr18", lastSync: mel("2026-04-18 09:00") },
};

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

/** Builds one variant's database at `dbPath`, syncing day by day through the semester. */
export async function buildUnicornFixture(variant: Variant, dbPath: string, judge: Judge | null, world: SemesterWorld = generateWorld()): Promise<FixtureReport> {
  const { db, closeSqlite } = await openMigratedFileDb(dbPath, true);
  let clock = new Date(mel("2026-03-02 09:00"));
  const now = () => clock;
  const at = () => clock.toISOString();
  const expiredSince = (source: "moodle" | "edstem") => () => {
    const since = variant.expired?.[source];
    return since !== undefined && at() >= since;
  };

  const settings = new D1SettingsRepository(db);
  await settings.save({ ...(await settings.get()), timezone: ZONE });

  const ed = new EdPlugin({ token: "eval-token", apiBaseUrl: ED_API, fetch: fakeEdFetch(world, { at, expired: expiredSince("edstem") }), now });
  const moodle = new MoodlePlugin({
    baseUrl: MOODLE_BASE,
    session: "eval-session",
    fetch: fakeMoodleFetch(world, { at, expired: expiredSince("moodle") }),
    now,
    readGrades: async (ids) => ids.map((id) => courseGrades(world, world.units.find((unit) => unit.moodleId === id)!, at())),
  });
  const plugins: Array<{ id: string; pull: () => Promise<import("../../src/kernel/types").ItemInput[]>; complete?: () => string[] }> = [ed, moodle];
  const kernel = new Kernel(new D1ItemStore(db), now);
  const memory = new D1MemoryStore(db, now);
  const briefs = new D1BriefStore(db, now);
  const failedSyncs: Record<string, number> = {};
  const perceptionOn = variant.perception !== false && judge !== null;
  const times = syncTimes(variant.lastSync ?? LAST_SYNC);

  for (const time of times) {
    clock = new Date(time);
    // runCycle's syncSources: pull every source, then ingest each in plugin order.
    const sources = [];
    for (const plugin of plugins) {
      try {
        const items = await plugin.pull();
        await kernel.ingest(items);
        const complete = plugin.complete?.() ?? [];
        if (complete.length > 0) await archiveMissing(db, plugin.id, complete, items.map((item) => item.id), at());
        sources.push({ plugin: plugin.id, lastSyncAt: at(), lastError: null, pulled: items.length, created: 0, updated: 0, unchanged: 0, events: 0 });
      } catch (error) {
        failedSyncs[plugin.id] = (failedSyncs[plugin.id] ?? 0) + 1;
        const status = (error as { status?: number }).status;
        const code = status === 401 || status === 403 ? "unauthorized" : status ? `http_${status}` : "sync_failed";
        sources.push({ plugin: plugin.id, lastSyncAt: at(), lastError: `pull:${code}`, pulled: 0, created: 0, updated: 0, unchanged: 0, events: 0 });
      }
    }
    const perceived = perceptionOn ? await perceivedLinks(db).catch(() => undefined) : undefined;
    const { labeled } = await labelStructure(db, { perceivedLinks: perceived });
    await refreshTermMemory(db, memory, briefs, now());
    const digest = await runDailyDigest(db, briefs, ZONE, now());
    await db
      .prepare(`INSERT INTO settings (key, value_json, updated_at) VALUES ('last_cycle', ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .bind(JSON.stringify({ at: at(), skipped: false, sources, labeled, digest, archived: 0 }), at())
      .run();

    // The perception step, a minute later, with its own budget (src/perception/run.ts). Production
    // runs it hourly at 20 items a run; a daily run takes the day's share at once.
    if (perceptionOn) {
      clock = new Date(clock.getTime() + 60_000);
      const edAlive = !expiredSince("edstem")();
      await perceive(db, judge!, {
        mode: "on",
        limit: 24 * 20,
        now,
        staffReplies: edAlive
          ? async ({ source, itemId, kind }) => {
              const id = Number(itemId.replace(/^thread:/, ""));
              if (source !== ed.id || kind !== "thread" || !Number.isInteger(id)) return null;
              const view = await ed.thread(id);
              return staffPosts([...view.answers, ...view.comments]);
            }
          : undefined,
      });
      await labelStructure(db, { perceivedLinks: await perceivedLinks(db) });
    }
  }

  // A student who uses unicorn has read the briefs it filed before today.
  const filed = await briefs.list();
  await briefs.markRead(filed.filter((brief) => brief.createdAt < mel("2026-04-22 00:00")).map((brief) => brief.id));

  const items = await db.prepare("SELECT COUNT(*) AS n FROM items WHERE archived_at IS NULL").first<{ n: number }>();
  const annotations = await db.prepare("SELECT COUNT(*) AS n FROM annotations").first<{ n: number }>().catch(() => ({ n: 0 }));
  closeSqlite();
  return { variant: variant.id, syncs: times.length, failedSyncs, items: items?.n ?? 0, annotations: annotations?.n ?? 0 };
}
