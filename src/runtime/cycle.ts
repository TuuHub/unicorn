import { D1BriefStore } from "../briefs";
import { bumpDataEpoch } from "../db-cache";
import { runDailyDigest, type DigestOutcome } from "../digest";
import { D1ItemStore } from "../kernel/d1-item-store";
import { ingestFiles } from "../kernel/item-files";
import { labelStructure } from "../kernel/courses";
import { Kernel, type InvalidItemError } from "../kernel/kernel";
import { DeclarativePlugin, pluginBindings } from "../plugins/declarative/plugin";
import { D1ManifestStore } from "../plugins/declarative/store";
import { buildGmailQuery, defaultUniversityDomains, loadKnownCourseCodes, withGmailQuery } from "../plugins/gmail-query";
import type { Plugin } from "../plugins/plugin";
import { archiveMissing, D1RetentionRepository, runRetention } from "../retention";
import type { BrowserRunBinding } from "../moodle-browser";
import { buildSourcePlugins, D1SourceCredentialStore, PLUGIN_ID } from "../sources";
import { D1SettingsRepository, type AppSettings } from "../settings";
import { getAccessToken } from "../oauth";
import { MoodleProbeError } from "../moodle-probe";
import { ACTIVITY_RETENTION_DAYS, D1ActivityLog } from "../activity";
import { detectHabits } from "../memory-candidates";
import { D1MemoryStore } from "../memory";
import { checkMemoryMaintenance } from "../memory-maintenance";
import { dream, type DreamOutcome } from "../dreams";
import { refreshTermMemory } from "../term";
import { refreshTimetableIfStale } from "../timetable";
import { DEMO_SOURCES, reseedDemoIfStale, seedDemoVia, type DemoSeedResult } from "../demo/seed";
import { scratchD1 } from "../demo/scratch-d1";
import { runNotifications, type NotifyOutcome } from "../notify/run";
import { perceivedLinks, perceptionMode } from "../perception/perceive";
import { runPerception } from "../perception/run";
import { withJudgeKey } from "../perception/judge-key";

// Durable Object storage key: set while the perception alarm is pending; holds the next cycle time.
const PERCEIVE_NEXT = "perceive_next_cycle_at";

// ADR-0034: no model runtime. ADR-0055 brought notifications back as deterministic rules; their
// channels are configured in the panel and stored in D1, so they need nothing here.
export interface Env {
  ADMIN_TOKEN: string;
  // Optional perception at ingest (ADR-0067): a Gemini Decision key turns on typed judgments about
  // new forum posts, stored as annotations. PERCEPTION_MODE is on (default with a key:
  // confident assessment links file threads), shadow (store only) or off. No key means off.
  GEMINI_API_KEY?: string;
  PERCEPTION_MODE?: string;
  PERCEPTION_MAX_PER_RUN?: string;
  // Cloudflare's version metadata binding: which deployment is running (src/build-info.ts).
  CF_VERSION_METADATA?: { id: string; tag?: string; timestamp?: string };
  DB: D1Database;
  ED_API_TOKEN?: string;
  MCP_TOKEN: string;
  // Optional Cloudflare Access login for the human pages (src/access.ts).
  MOODLE_BASE_URL?: string;
  MOODLE_SESSION?: string;
  // Optional: the Worker signs in to Moodle through Okta by itself (src/moodle-okta.ts).
  OKTA_USERNAME?: string;
  OKTA_PASSWORD?: string;
  OKTA_TOTP_SECRET?: string;
  CANVAS_BASE_URL?: string;
  PLUGIN_SECRET_CANVAS_TOKEN?: string;
  ONTRACK_BASE_URL?: string;
  ONTRACK_USERNAME?: string;
  PLUGIN_SECRET_ONTRACK_TOKEN?: string;
  SCHEDULER: DurableObjectNamespace;
  PLUGIN_SECRET_GOOGLE_CLIENT_ID?: string;
  PLUGIN_SECRET_GOOGLE_CLIENT_SECRET?: string;
  // The OAuth authorization server's token/grant/client store (ADR-0035, src/oauth-server.ts).
  OAUTH_KV: KVNamespace;
  // Set only by the hosted server (ADR-0046): the tenant id grants are issued to, and a marker
  // that changes a few user-facing labels. A self-deployed Worker leaves both unset.
  DOOR_USER_ID?: string;
  HOSTED?: string;
  // Cloudflare Browser Run, for "Sign in to Moodle" (src/moodle-browser.ts). Optional: without it
  // the Sources page offers only the push command and the cookie paste.
  BROWSER?: BrowserRunBinding;
  // "1" on the public demo deployment: no sources are synced; the cycle reseeds the demo semester
  // (src/demo/seed.ts) once a day so its dates always read as now.
  UNICORN_DEMO?: string;
  /** The demo deployment's public origin: its made-up items link into its own panel. */
  DEMO_ORIGIN?: string;
  // Optional ISO timestamp when a per-visitor demo copy expires (set by server/tenants.ts).
  DEMO_EXPIRES_AT?: string;
  // Optional non-secret 8-hex public reference handle shown in the demo UI footer.
  DEMO_SESSION_ID?: string;
  // Optional Cloudflare Workers Static Assets binding serving the React + Vite SPA panel bundle.
  ASSETS?: Fetcher;
}

export interface SourceCycleResult {
  plugin: string;
  lastSyncAt: string;
  lastOkAt?: string | null;
  failingSince?: string | null;
  lastError: string | null;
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
  digest: DigestOutcome;
  archived: number;
  notify?: NotifyOutcome;
}

export class Scheduler {
  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/start") {
      await this.state.storage.delete(PERCEIVE_NEXT);
      await this.state.storage.setAlarm(Date.now() + 5_000);
      return Response.json({ scheduled: true });
    }
    if (request.method === "DELETE" && url.pathname === "/stop") {
      await this.state.storage.deleteAlarm();
      return Response.json({ scheduled: false });
    }
    // The demo deployment's reseed runs here, in its own instance ("demo-seed", never the
    // scheduler's), whose storage is only scratch space: see seedDemoVia.
    if (request.method === "POST" && url.pathname === "/demo-seed" && this.env.UNICORN_DEMO === "1") {
      await this.state.storage.deleteAll();
      const at = url.searchParams.get("at");
      const result = await seedDemoVia(this.env.DB, scratchD1(this.state.storage), at ? new Date(at) : new Date(), { origin: this.env.DEMO_ORIGIN });
      await this.state.storage.deleteAll();
      return Response.json(result);
    }
    if (request.method === "GET" && url.pathname === "/status") {
      const nextAlarm = await this.state.storage.getAlarm();
      return Response.json({ scheduled: nextAlarm !== null, nextAlarm });
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  async alarm(): Promise<void> {
    // ADR-0067: perception is its own alarm, a minute after the cycle, with its own subrequest
    // budget. The next hourly cycle keeps the time the cycle set for it.
    const nextCycleAt = await this.state.storage.get<number>(PERCEIVE_NEXT);
    if (nextCycleAt !== undefined) {
      await this.state.storage.delete(PERCEIVE_NEXT);
      try {
        await runPerception(this.env);
      } finally {
        await this.state.storage.setAlarm(Math.max(nextCycleAt, Date.now() + 60_000));
      }
      return;
    }
    const nextCycle = Date.now() + 60 * 60 * 1000;
    try {
      const cycle = await runCycle(this.env, false);
      // Log counts only, never item titles or digest prose — observability logs
      // are long-lived and this is personal academic content.
      console.log(
        JSON.stringify({
          event: "scheduler_cycle_completed",
          sources: cycle.sources.length,
          events: cycle.sources.reduce((total, source) => total + source.events, 0),
          errors: cycle.sources.filter((source) => source.lastError).length,
          labeled: cycle.labeled,
          digest: cycle.digest.status,
          archived: cycle.archived,
          notified: cycle.notify?.delivered ?? 0,
          skipped: cycle.skipped,
        }),
      );
    } catch (error) {
      // Log the message (server-side, low-sensitivity) so a first-tick schema or
      // config failure is distinguishable from a transient network blip.
      const message = error instanceof Error ? error.message : "unknown";
      console.error(JSON.stringify({ event: "scheduler_cycle_failed", code: "cycle_failed", message }));
    } finally {
      if (this.env.UNICORN_DEMO !== "1" && perceptionMode(await withJudgeKey(this.env).catch(() => this.env)) !== "off") {
        await this.state.storage.put(PERCEIVE_NEXT, nextCycle);
        await this.state.storage.setAlarm(Date.now() + 60_000);
      } else {
        await this.state.storage.setAlarm(nextCycle);
      }
    }
  }
}

// Cycle shape (ADR-0034, ADR-0055): sync sources -> ingest -> label structure -> notify -> digest
// -> retention -> record last_cycle. No triage, no playbooks — those moved out of the Worker.
export async function runCycle(env: Env, forceSync: boolean, now: () => Date = () => new Date()): Promise<CycleResult> {
  if (env.UNICORN_DEMO === "1") {
    return runDemoCycle(env, now);
  }
  const [settings, previousCycle] = await Promise.all([
    new D1SettingsRepository(env.DB).get(),
    loadPreviousCycle(env.DB),
  ]);
  const previousErrors = previousCycle.errors;
  const skipped = !forceSync && !settings.syncEnabled;
  const sources = skipped ? [] : await syncSources(env, settings, previousCycle.sources);

  const activity = new D1ActivityLog(env.DB, now);
  // ADR-0048: one activity row per source sync, batched into a single write.
  if (sources.length > 0) {
    await activity
      .recordBatch(
        sources.map((source) => ({
          kind: "sync" as const,
          name: source.plugin,
          status: source.lastError ? ("error" as const) : ("ok" as const),
          errorCode: source.lastError,
          via: forceSync ? "manual" : "scheduler",
          detail: { pulled: source.pulled, created: source.created, updated: source.updated, events: source.events },
        })),
      )
      .catch(() => undefined);
  }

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
                  AND a.kind IN ('assessment', 'assignment', 'quiz', 'task')
              )
            LIMIT 1
          )`,
    )
      .first()
      .then((row) => row !== null)
      .catch(() => true));

  const mode = perceptionMode(await withJudgeKey(env).catch(() => env));
  const label = async (): Promise<{ labeled: number }> => {
    const perceived = mode === "on" ? await perceivedLinks(env.DB).catch(() => undefined) : undefined;
    return labelStructure(env.DB, { perceivedLinks: perceived }).catch((error): { labeled: number } => {
      console.error(JSON.stringify({ event: "label_structure_failed", message: errorMessage(error) }));
      return { labeled: 0 };
    });
  };
  // Perception runs in its own alarm step after the cycle (src/perception/run.ts); in mode "on"
  // its confident links take part in every labelling pass, or this pass would undo them.
  const { labeled } = needsLabel ? await label() : { labeled: 0 };

  // ADR-0047: keep the TERM memory store in step with the units the user is enrolled in now.
  if (sources.length > 0) {
    try {
      const term = await refreshTermMemory(env.DB, new D1MemoryStore(env.DB, now), new D1BriefStore(env.DB), now());
      if (term.status === "initialized" || term.status === "changed") {
        await activity.record({ kind: "memory", name: "term", status: "ok", via: "scheduler", detail: { status: term.status, added: term.added, removed: term.removed } });
      }
    } catch (error) {
      console.error(JSON.stringify({ event: "term_refresh_failed", message: errorMessage(error) }));
    }
  }

  // ADR-0055: after labelling, so messages can name the unit. Never fails the cycle.
  const notify = await runNotifications({
    db: env.DB,
    adminToken: env.ADMIN_TOKEN,
    timeZone: settings.timezone,
    sources,
    previousErrors,
    now: now(),
  }).catch((error): NotifyOutcome | undefined => {
    console.error(JSON.stringify({ event: "notify_failed", message: errorMessage(error) }));
    return undefined;
  });

  const digest = await runDailyDigest(env.DB, new D1BriefStore(env.DB), settings.timezone, now()).catch(
    (error): DigestOutcome => {
      console.error(JSON.stringify({ event: "digest_failed", message: errorMessage(error) }));
      return { status: "skipped", reason: "empty" };
    },
  );

  const archived = await runRetention(new D1RetentionRepository(env.DB), settings.retentionDays, now());
  const maintenance = await checkMemoryMaintenance(new D1MemoryStore(env.DB, now), new D1BriefStore(env.DB, now), now()).catch((error) => {
    console.error(JSON.stringify({ event: "memory_maintenance_failed", message: errorMessage(error) }));
    return null;
  });
  // Dreams: when the student's level allows it and there is work, wake their agent. Never fails
  // the cycle, and logs counts only.
  const dreamed = await dream({ db: env.DB, adminToken: env.ADMIN_TOKEN, now: now(), timeZone: settings.timezone, health: maintenance?.health ?? null }).catch((error): DreamOutcome => {
    console.error(JSON.stringify({ event: "dream_failed", message: errorMessage(error) }));
    return { status: "failed" };
  });
  if (dreamed.status === "woke" || (dreamed.status === "failed" && dreamed.run)) {
    console.log(JSON.stringify({ event: "dream", status: dreamed.status, jobs: dreamed.run?.jobs.length ?? 0, tokens: dreamed.run?.tokens ?? 0 }));
  }
  await new D1BriefStore(env.DB).prune(settings.retentionDays);
  await activity.prune(ACTIVITY_RETENTION_DAYS).catch(() => 0);
  // ADR-0058: count what the student did in the panel; repeated actions become suggestions.
  await detectHabits(env.DB, now(), settings.timezone);
  // A linked class timetable is fetched again twice a day; a failure keeps the last copy.
  await refreshTimetableIfStale(env.DB, now(), settings.timezone);

  const cycle: CycleResult = { at: now().toISOString(), skipped, sources, labeled, digest, archived, ...(notify ? { notify } : {}) };
  await recordCycle(env.DB, cycle);
  return cycle;
}

// The demo deployment has no sources: a cycle refreshes the seeded semester when it is a day old,
// never more than once a day, and records a cycle that looks like a healthy sync of Moodle and Ed.
async function runDemoCycle(env: Env, now: () => Date): Promise<CycleResult> {
  const seed = async (at: Date): Promise<DemoSeedResult> => {
    const stub = env.SCHEDULER.get(env.SCHEDULER.idFromName("demo-seed"));
    const response = await stub.fetch(new Request(`https://scheduler/demo-seed?at=${encodeURIComponent(at.toISOString())}`, { method: "POST" }));
    if (!response.ok) throw new Error(`demo seed failed: ${response.status}`);
    return (await response.json()) as DemoSeedResult;
  };
  // One reseed rewrites about 4,800 D1 rows (indexes included), so it runs once a day at most,
  // never on demand: Sync now on the demo only refreshes the cycle stamp. A free account has
  // 100,000 row writes a day across all its databases.
  const seeded = await reseedDemoIfStale(env.DB, now(), seed);
  const at = now().toISOString();
  const sources: SourceCycleResult[] = DEMO_SOURCES.map((plugin) => ({ plugin, lastSyncAt: at, lastOkAt: at, failingSince: null, lastError: null, pulled: plugin === "campus-ed" ? 26 : 45, created: 0, updated: 0, unchanged: 0, events: 0 }));
  const cycle: CycleResult = { at, skipped: false, sources, labeled: 0, digest: { status: "skipped", reason: "empty" }, archived: 0 };
  if (seeded) console.log(JSON.stringify({ event: "demo_seeded", ...seeded }));
  await recordCycle(env.DB, cycle);
  return cycle;
}

// Persist a compact summary of the last cycle so /settings and the MCP
// get_sync_status tool can answer "did the last sync work, and when?" without
// digging through observability logs. Best-effort: a write failure never
// breaks the cycle itself.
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
    bumpDataEpoch(db);
  } catch (error) {
    console.error(JSON.stringify({ event: "cycle_record_failed", message: errorMessage(error) }));
  }
}

interface PreviousSourceSync {
  lastOkAt: string | null;
  failingSince: string | null;
}

// Each source's error, last successful sync, and archived count from the last cycle, so
// notifications fire on new failures, stale sources report when their data was last refreshed,
// and retention-archived assessments trigger relabeling next cycle.
async function loadPreviousCycle(db: D1Database): Promise<{ errors: Record<string, string | null>; sources: Map<string, PreviousSourceSync>; archived: number }> {
  try {
    const row = await db.prepare("SELECT value_json FROM settings WHERE key = 'last_cycle'").first<{ value_json: string }>();
    const previous = row ? (JSON.parse(row.value_json) as Partial<CycleResult>) : null;
    const sources = new Map<string, PreviousSourceSync>();
    for (const source of previous?.sources ?? []) {
      sources.set(source.plugin, {
        lastOkAt: source.lastOkAt !== undefined ? source.lastOkAt : (source.lastError ? null : source.lastSyncAt ?? null),
        failingSince: source.failingSince !== undefined ? source.failingSince : (source.lastError ? source.lastSyncAt ?? null : null),
      });
    }
    return {
      errors: Object.fromEntries((previous?.sources ?? []).map((source) => [source.plugin, source.lastError])),
      sources,
      archived: typeof previous?.archived === "number" ? previous.archived : 0,
    };
  } catch {
    return { errors: {}, sources: new Map(), archived: 0 };
  }
}

async function syncSources(env: Env, settings: AppSettings, previousSources: Map<string, PreviousSourceSync>): Promise<SourceCycleResult[]> {
  // Ed, Moodle, Canvas, OnTrack: built from env-or-D1 credentials (ADR-0038 onboarding by
  // source) — see src/sources.ts for the precedence rule.
  const credentials = new D1SourceCredentialStore(env.DB, env.ADMIN_TOKEN);
  // A paused source keeps its credential; the cycle just leaves it out.
  const paused = new Set(settings.disabledSources.map((id) => PLUGIN_ID[id]));
  const [builtPlugins, manifests] = await Promise.all([
    buildSourcePlugins(env, credentials),
    new D1ManifestStore(env.DB).list(true),
  ]);
  const plugins: Plugin[] = builtPlugins.filter((plugin) => !paused.has(plugin.id));

  const bindings = pluginBindings(env as unknown as Record<string, unknown>);
  // Gmail scope (ADR-0036): only query known course codes when Gmail is actually enabled.
  const hasGmail = manifests.some(({ manifest }) => manifest.id === "gmail");
  const knownCourseCodes = hasGmail ? await loadKnownCourseCodes(env.DB) : [];
  const gmailDomains =
    settings.gmailDomains.length > 0 ? settings.gmailDomains : defaultUniversityDomains([env.MOODLE_BASE_URL, env.CANVAS_BASE_URL, env.ONTRACK_BASE_URL]);
  // OAuth-backed MCP sources (ADR-0033) resolve their access token from D1 at pull time.
  plugins.push(
    ...manifests.map(({ manifest }) => {
      const effectiveManifest =
        manifest.id === "gmail"
          ? withGmailQuery(
              manifest,
              buildGmailQuery({ domains: gmailDomains, courseCodes: knownCourseCodes, allowlist: settings.gmailAllowlist, windowDays: 14 }),
            )
          : manifest;
      return new DeclarativePlugin(effectiveManifest, bindings, undefined, (pluginId) => getAccessToken(pluginId, env));
    }),
  );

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
    const prev = previousSources.get(plugin.id);
    if (outcome.status === "rejected") {
      const code = syncErrorCode(outcome.reason);
      const failedAt = new Date().toISOString();
      console.error(JSON.stringify({ event: "plugin_sync_failed", plugin: plugin.id, stage: "pull", code }));
      results.push({
        plugin: plugin.id,
        lastSyncAt: failedAt,
        lastOkAt: prev?.lastOkAt ?? null,
        failingSince: prev?.failingSince ?? failedAt,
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
      const result = await kernel.ingest(items);
      const pulledFiles = plugin.files?.() ?? [];
      if (pulledFiles.length > 0) {
        await ingestFiles(env.DB, pulledFiles, lastSyncAt).catch((error) => {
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
        lastOkAt: lastSyncAt,
        failingSince: null,
        lastError: null,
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
      results.push({
        plugin: plugin.id,
        lastSyncAt,
        lastOkAt: prev?.lastOkAt ?? null,
        failingSince: prev?.failingSince ?? lastSyncAt,
        lastError: `ingest:${code}`,
        pulled: items.length,
        created: 0,
        updated: 0,
        unchanged: 0,
        events: 0,
      });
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
    return error.status === 401 || error.status === 403 || error.status === 419 ? "unauthorized" : `http_${error.status}`;
  }
  if (error instanceof TypeError) {
    return "network";
  }
  return "sync_failed";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
