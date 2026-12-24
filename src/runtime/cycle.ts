// The hourly cycle, run by one Durable Object alarm: sync the sources, file what is new, tell the
// student what their notification rules ask for, wake their agent when an assessment appeared or
// changed, and keep the logs short. No model runs here.

import { labelStructure } from "../kernel/courses";
import { D1ItemStore } from "../kernel/d1-item-store";
import { ingestFiles } from "../kernel/item-files";
import { Kernel, type InvalidItemError } from "../kernel/kernel";
import type { BrowserRunBinding } from "../moodle-browser";
import { MoodleProbeError } from "../moodle-probe";
import { runNotifications, type NotifyOutcome } from "../notify/run";
import { AgentLog } from "../pass/agent-log";
import { KeptLists } from "../pass/lists";
import { Transfers } from "../pass/transfers";
import { PASS_SOURCES, type PassSource } from "../pass/upstream";
import { wakeForAssignments } from "../pass/wake";
import { archiveMissing, D1RetentionRepository, runRetention } from "../retention";
import { D1SettingsRepository, type AppSettings } from "../settings";
import { buildSourcePlugins, D1SourceCredentialStore, PLUGIN_ID } from "../sources";
import { refreshTimetableIfStale } from "../timetable";

export interface Env {
  ADMIN_TOKEN: string;
  MCP_TOKEN: string;
  DB: D1Database;
  SCHEDULER: DurableObjectNamespace;
  // The OAuth authorization server's token/grant/client store (src/oauth-server.ts), and the
  // short-lived files behind one-time links (src/pass/transfers.ts).
  OAUTH_KV: KVNamespace;
  /** The panel, a static export of web/ (npm run web:build). */
  ASSETS?: Fetcher;
  // Cloudflare's version metadata binding: which deployment is running (src/build-info.ts).
  CF_VERSION_METADATA?: { id: string; tag?: string; timestamp?: string };
  ED_API_TOKEN?: string;
  MOODLE_BASE_URL?: string;
  MOODLE_SESSION?: string;
  // Optional: the Worker signs in to Moodle and OnTrack through Okta by itself (src/moodle-okta.ts).
  OKTA_USERNAME?: string;
  OKTA_PASSWORD?: string;
  OKTA_TOTP_SECRET?: string;
  /** Cloudflare Browser Run, for signing in to a Moodle that Okta can't (src/moodle-browser.ts). */
  BROWSER?: BrowserRunBinding;
  /** Reads the text out of PDF, Word and Excel files for the agent (src/pass/file-text.ts). */
  AI?: Ai;
  /** "catalog" lists every source Operation as its own tool instead of the tree (src/pass/tree.ts). */
  PASS_SHAPE?: string;
}

export interface SourceCycleResult {
  plugin: string;
  /** When it was tried; when that failed, `lastGoodAt` says how old what unicorn has is. */
  lastSyncAt: string;
  lastError: string | null;
  lastGoodAt?: string;
  /** When the site was read for the first time: changes are known from then on. */
  since?: string;
  pulled: number;
  created: number;
  updated: number;
  unchanged: number;
  archived?: number;
  events: number;
}
export interface CycleResult {
  at: string;
  skipped: boolean;
  sources: SourceCycleResult[];
  labeled: number;
  archived: number;
  notify?: NotifyOutcome;
}

export class HourlySync {
  /** While its handler runs, Cloudflare says there is no alarm. */
  private checking = false;

  constructor(
    protected readonly state: DurableObjectState,
    protected readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/start") {
      await this.state.storage.setAlarm(Date.now() + 5_000);
      return Response.json({ scheduled: true });
    }
    if (request.method === "DELETE" && url.pathname === "/stop") {
      await this.state.storage.deleteAlarm();
      return Response.json({ scheduled: false });
    }
    if (request.method === "GET" && url.pathname === "/status") {
      const nextAlarm = await this.state.storage.getAlarm();
      return Response.json({ scheduled: nextAlarm !== null || this.checking, nextAlarm });
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  /** What else to do each hour with the sites that could be read. */
  protected async afterSync(_sources: PassSource[]): Promise<void> {}

  async alarm(): Promise<void> {
    const nextCycle = Date.now() + 60 * 60 * 1000;
    this.checking = true;
    try {
      const cycle = await runCycle(this.env, false);
      // Counts only, never item titles: observability logs are long-lived and this is personal
      // academic content.
      console.log(
        JSON.stringify({
          event: "scheduler_cycle_completed",
          sources: cycle.sources.length,
          events: cycle.sources.reduce((total, source) => total + source.events, 0),
          errors: cycle.sources.filter((source) => source.lastError).length,
          labeled: cycle.labeled,
          archived: cycle.archived,
          notified: cycle.notify?.delivered ?? 0,
          skipped: cycle.skipped,
        }),
      );
      await this.afterSync(sitesRead(cycle.sources));
    } catch (error) {
      // The message (server-side, low-sensitivity) tells a first-tick schema or config failure
      // from a transient network blip.
      console.error(JSON.stringify({ event: "scheduler_cycle_failed", code: "cycle_failed", message: errorMessage(error) }));
    } finally {
      await this.state.storage.setAlarm(nextCycle);
      this.checking = false;
    }
  }
}

function sitesRead(sources: SourceCycleResult[]): PassSource[] {
  return PASS_SOURCES.filter((id) => sources.some((source) => source.plugin === PLUGIN_ID[id] && !source.lastError));
}

export async function runCycle(env: Env, forceSync: boolean, now: () => Date = () => new Date()): Promise<CycleResult> {
  const [settings, previousCycle] = await Promise.all([
    new D1SettingsRepository(env.DB).get(),
    loadPreviousCycle(env.DB),
  ]);
  const skipped = !forceSync && !settings.syncEnabled;
  const sources = skipped ? [] : await syncSources(env, settings);
  for (const source of sources) if (source.lastError && previousCycle.good[source.plugin]) source.lastGoodAt = previousCycle.good[source.plugin];
  for (const source of sources) source.since ??= previousCycle.since[source.plugin];
  const lists = new KeptLists(env.DB, now);
  await lists.outdate(sitesRead(sources)).catch(() => undefined);

  const anyMutated =
    previousCycle.archived > 0 ||
    sources.some((source) => source.created > 0 || source.updated > 0 || source.events > 0 || (source.archived ?? 0) > 0);
  const needsLabel =
    anyMutated ||
    (await env.DB.prepare(
      `SELECT 1
       WHERE EXISTS (SELECT 1 FROM items WHERE archived_at IS NULL AND labeled_by IS NULL LIMIT 1)
          OR EXISTS (
            SELECT 1 FROM items i
            WHERE i.archived_at IS NULL
              AND i.labeled_by = 'structure'
              AND i.bucket LIKE 'course/%/%'
              AND i.bucket NOT LIKE 'course/%/general'
              AND NOT EXISTS (
                SELECT 1 FROM items a
                WHERE a.archived_at IS NULL
                  AND a.bucket = i.bucket
                  AND a.kind IN ('assessment', 'assignment', 'quiz')
              )
            LIMIT 1
          )`,
    )
      .first()
      .then((row) => row !== null)
      .catch(() => true));

  const labeled = needsLabel
    ? await labelStructure(env.DB).then((result) => result.labeled).catch((error) => {
        console.error(JSON.stringify({ event: "label_structure_failed", message: errorMessage(error) }));
        return 0;
      })
    : 0;

  // After labelling, so messages can name the unit. Never fails the cycle.
  const notify = await runNotifications({
    db: env.DB,
    adminToken: env.ADMIN_TOKEN,
    timeZone: settings.timezone,
    sources,
    previousErrors: previousCycle.errors,
    now: now(),
  }).catch((error): NotifyOutcome | undefined => {
    console.error(JSON.stringify({ event: "notify_failed", message: errorMessage(error) }));
    return undefined;
  });

  const archived = await runRetention(new D1RetentionRepository(env.DB), settings.retentionDays, now());

  // An assessment that appeared or changed wakes the student's agent once (src/pass/wake.ts).
  const importedSources = new Set(sources.filter((source) => source.pulled > 0 && source.created === source.pulled).map((source) => source.plugin));
  const woke = await wakeForAssignments({ db: env.DB, adminToken: env.ADMIN_TOKEN, now: now(), importedSources }).catch((error) => {
    console.error(JSON.stringify({ event: "assignment_wake_failed", message: errorMessage(error) }));
    return null;
  });
  if (woke?.status === "woke") console.log(JSON.stringify({ event: "assignment_wake", type: woke.event, items: woke.items, ok: woke.outcomes.filter((o) => o.ok).length }));
  await new AgentLog(env.DB, now).prune().catch(() => undefined);
  await new Transfers({ db: env.DB, files: env.OAUTH_KV, origin: "https://unicorn.invalid", now }).prune().catch(() => undefined);
  await lists.prune().catch(() => undefined);
  // A linked class timetable is fetched again twice a day; a failure keeps the last copy.
  await refreshTimetableIfStale(env.DB, now(), settings.timezone);

  const cycle: CycleResult = { at: now().toISOString(), skipped, sources, labeled, archived, ...(notify ? { notify } : {}) };
  await recordCycle(env.DB, cycle);
  return cycle;
}

// A compact summary of the last cycle, so the panel can say whether the last sync worked, and
// when, without digging through logs. A write failure never breaks the cycle itself.
async function recordCycle(db: D1Database, cycle: CycleResult): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at)
         VALUES ('last_cycle', ?, ?)
         ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .bind(JSON.stringify(cycle), cycle.at)
      .run();
  } catch (error) {
    console.error(JSON.stringify({ event: "cycle_record_failed", message: errorMessage(error) }));
  }
}

// Each source's error, last good and first read, and archived count from the last cycle, so a notification fires
// when a source starts failing and retention-archived assessments trigger relabeling next cycle.
async function loadPreviousCycle(db: D1Database): Promise<{ errors: Record<string, string | null>; good: Record<string, string | undefined>; since: Record<string, string | undefined>; archived: number }> {
  try {
    const row = await db.prepare("SELECT value_json FROM settings WHERE key = 'last_cycle'").first<{ value_json: string }>();
    const previous = row ? (JSON.parse(row.value_json) as Partial<CycleResult>) : null;
    return {
      errors: Object.fromEntries((previous?.sources ?? []).map((source) => [source.plugin, source.lastError])),
      good: Object.fromEntries((previous?.sources ?? []).map((source) => [source.plugin, source.lastError ? source.lastGoodAt : source.lastSyncAt])),
      since: Object.fromEntries((previous?.sources ?? []).map((source) => [source.plugin, source.since])),
      archived: typeof previous?.archived === "number" ? previous.archived : 0,
    };
  } catch {
    return { errors: {}, good: {}, since: {}, archived: 0 };
  }
}

async function syncSources(env: Env, settings: AppSettings): Promise<SourceCycleResult[]> {
  const credentials = new D1SourceCredentialStore(env.DB, env.ADMIN_TOKEN);
  // A paused source keeps its credential; the cycle just leaves it out.
  const paused = new Set(settings.disabledSources.map((id) => PLUGIN_ID[id]));
  const plugins = (await buildSourcePlugins(env, credentials)).filter((plugin) => !paused.has(plugin.id));

  // Pull all enabled sources in parallel over the network, then ingest sequentially
  // in deterministic plugin order so changes.seq stays strictly ordered with zero write contention.
  const pulled = await Promise.allSettled(
    plugins.map(async (plugin) => ({
      lastSyncAt: new Date().toISOString(),
      items: await plugin.pull(),
    })),
  );

  const kernel = new Kernel(new D1ItemStore(env.DB));
  const results: SourceCycleResult[] = [];
  for (let index = 0; index < plugins.length; index++) {
    const plugin = plugins[index]!;
    const outcome = pulled[index]!;
    if (outcome.status === "rejected") {
      const code = syncErrorCode(outcome.reason);
      console.error(JSON.stringify({ event: "plugin_sync_failed", plugin: plugin.id, stage: "pull", code }));
      results.push({
        plugin: plugin.id,
        lastSyncAt: new Date().toISOString(),
        lastError: `pull:${code}`,
        pulled: 0,
        created: 0,
        updated: 0,
        unchanged: 0,
        events: 0,
      });
      continue;
    }

    const { lastSyncAt, items } = outcome.value;
    try {
      const baseline = (await env.DB.prepare("SELECT 1 FROM items WHERE source = ? LIMIT 1").bind(plugin.id).first()) === null;
      const result = await kernel.ingest(items, { baseline });
      const pulledFiles = plugin.files?.() ?? [];
      if (pulledFiles.length > 0) {
        await ingestFiles(env.DB, pulledFiles, lastSyncAt, { baseline }).catch((error) => {
          console.error(JSON.stringify({ event: "ingest_files_failed", plugin: plugin.id, message: errorMessage(error) }));
        });
      }
      const complete = plugin.complete?.() ?? [];
      let archived = 0;
      if (complete.length > 0) {
        archived = await archiveMissing(env.DB, plugin.id, complete, items.map((item) => item.id), new Date().toISOString()).catch((error) => {
          console.error(JSON.stringify({ event: "archive_missing_failed", plugin: plugin.id, message: errorMessage(error) }));
          return 0;
        });
      }
      results.push({
        plugin: plugin.id,
        lastSyncAt,
        lastError: null,
        ...(baseline && items.length > 0 ? { since: lastSyncAt } : {}),
        pulled: items.length,
        created: result.created,
        updated: result.updated,
        unchanged: result.unchanged,
        ...(archived > 0 ? { archived } : {}),
        events: result.events.length,
      });
    } catch (error) {
      const code = syncErrorCode(error);
      console.error(JSON.stringify({ event: "plugin_sync_failed", plugin: plugin.id, stage: "ingest", code }));
      results.push({ plugin: plugin.id, lastSyncAt, lastError: `ingest:${code}`, pulled: items.length, created: 0, updated: 0, unchanged: 0, events: 0 });
    }
  }
  return results;
}

export function syncErrorCode(error: unknown): string {
  if (error instanceof MoodleProbeError) {
    return error.code;
  }
  // DOMException carries a legacy numeric `code` (23 for a timeout) — name it instead.
  if (error instanceof Error && error.name === "TimeoutError") {
    return "timeout";
  }
  if (error instanceof Error && error.name === "AbortError") {
    return "aborted";
  }
  if (error && typeof error === "object" && "rateLimited" in error && (error as { rateLimited?: unknown }).rateLimited === true) {
    return "rate_limited";
  }
  if (error && typeof error === "object" && "code" in error && typeof (error as InvalidItemError).code === "string") {
    return (error as InvalidItemError).code;
  }
  if (error && typeof error === "object" && "status" in error && typeof error.status === "number") {
    return error.status === 401 || error.status === 403 ? "unauthorized" : `http_${error.status}`;
  }
  if (error instanceof TypeError) {
    return "network";
  }
  return "sync_failed";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
