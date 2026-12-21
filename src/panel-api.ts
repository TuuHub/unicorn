// The panel app's data: everything its pages need on load in one bootstrap, embedded in the page
// itself, and the few reads that wait for a page (one unit, one Ed thread, the connections).

import { AgentHooks, type HookSummary } from "./agent-hooks";
import { type Ask, type AskContext, askLibrary, catchUpAsk, decomposeAsk, planAsk } from "./asks";
import { loadDeadlineMarks, partitionDeadlines } from "./deadline-marks";
import { etagMatches, weakEtag } from "./etag";
import { bandFor, GRADE_SCALES, percentOf } from "./grade-scale";
import { ItemReader, type ItemSummary } from "./items";
import { clientMark, sourceMark } from "./marks";
import { MePage, readSection } from "./me";
import type { ChannelId } from "./notify/channels";
import { NotificationStore, parsePrefs } from "./notify/store";
import type { PanelRuntime } from "./panel";
import { DEFAULT_BOARD, parseBoard, WIDGETS } from "./panel-board";
import { type ChangeRow, recentChanges, unitName } from "./panel-campus";
import { type GradeRow, loadGrades } from "./panel-grades";
import { isHandedIn, itemHref, safeZone, SOURCE_NAMES } from "./panel-kit";
import { meView } from "./panel-me";
import { EMPTY_WIDGETS, inferTermStart, localDay, parseWidgetState, termView } from "./panel-widgets";
import { HttpStatusError } from "./plugins/http-error";
import { computeCsrfToken } from "./settings";
import { loadTermCourses, type TermCourse } from "./term";
import { inferTermFromClasses, type TimetableState, timetableView } from "./timetable";

const DAY = 86_400_000;

function serializeItem(item: ItemSummary) {
  const target = itemHref(item);
  const src = sourceMark(item.source);
  return {
    source: item.source,
    sourceName: SOURCE_NAMES[item.source] ?? src?.name ?? item.source,
    sourceId: src?.id ?? "other",
    sourceHue: src?.hue ?? "#888894",
    itemId: item.itemId,
    kind: item.kind,
    title: item.title,
    url: item.url,
    href: target?.href ?? null,
    external: target?.external ?? false,
    course: item.course ?? null,
    bucket: item.bucket ?? null,
    dueAt: item.dueAt ?? null,
    state: item.state ?? null,
    handedIn: isHandedIn(item.state ?? null),
    markedBy: (item as { markedBy?: string }).markedBy ?? null,
    staff: Boolean(item.staff),
    snippet: item.snippet ?? null,
    timestamp: item.timestamp,
  };
}

function serializeChange(row: ChangeRow) {
  const target = itemHref({ source: row.source, itemId: row.item_id, url: row.url });
  const src = sourceMark(row.source);
  const parse = (raw: string | null): unknown => {
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  };
  return {
    seq: row.seq,
    type: row.type,
    source: row.source,
    sourceName: SOURCE_NAMES[row.source] ?? src?.name ?? row.source,
    sourceId: src?.id ?? "other",
    sourceHue: src?.hue ?? "#888894",
    itemId: row.item_id,
    kind: row.kind,
    title: row.title,
    course: row.course ?? null,
    href: target?.href ?? null,
    external: target?.external ?? false,
    field: row.field,
    before: parse(row.before_json),
    after: parse(row.after_json),
    createdAt: row.created_at,
  };
}

function serializeGrade(row: GradeRow, scale: PanelRuntime["gradeScale"]) {
  const percent = row.grade ? percentOf(row.grade, row.range) : null;
  const band = percent !== null ? bandFor(percent, scale) : null;
  return {
    itemId: row.itemId,
    title: row.title,
    url: row.url,
    course: row.course,
    updatedAt: row.updatedAt,
    grade: row.grade,
    range: row.range,
    status: row.status,
    feedback: row.feedback,
    order: row.order,
    percent,
    band: band ? { label: band.label, tier: band.tier } : null,
  };
}

function serializeSources(ids: string[]) {
  return ids.map((id) => {
    const mark = sourceMark(id);
    return { id, name: SOURCE_NAMES[id] ?? mark?.name ?? id, hue: mark?.hue ?? "#888894" };
  });
}

/** Up to three things worth asking an agent now. */
function overviewAsks(overdue: ItemSummary[], ahead: ItemSummary[], me: string, ctx: AskContext): Ask[] {
  const next = overdue[0] ?? ahead[0];
  const library = askLibrary(ctx);
  const fixed = (label: string): Ask => ({ label, prompt: library[label]! });
  return [
    ...(overdue.length ? [catchUpAsk(ctx)] : []),
    ...(next ? [decomposeAsk(next, ctx)] : []),
    ...(readSection(me, "This week") ? [] : [planAsk(ctx)]),
    ...(me.trim() ? [] : [fixed("Get to know me.")]),
    fixed("What did staff post on the forums today?"),
  ].slice(0, 3);
}

interface OutboxRow {
  id: string;
  channel: ChannelId;
  title: string;
  status: string;
  attempts: number;
  last_error: string | null;
  created_at: string;
  sent_at: string | null;
}

/** A settings row as its owner parses it, or the fallback when it is missing or damaged. */
function parsedSetting<T>(raw: string | undefined, parse: (value: unknown) => T, otherwise: T): T {
  if (!raw) return otherwise;
  try {
    return parse(JSON.parse(raw));
  } catch {
    return otherwise;
  }
}

/** The settings rows, the counts per unit and the last messages, in one trip to D1. */
async function readBatch(db: D1Database, now: Date) {
  const [settings, items, changed, due, outbox] = await db.batch<Record<string, unknown>>([
    db.prepare("SELECT key, value_json FROM settings WHERE key IN ('notifications', 'overview_widgets', 'overview_board', 'timetable')"),
    db.prepare("SELECT course AS key, COUNT(*) AS n FROM items WHERE archived_at IS NULL AND course IS NOT NULL GROUP BY course"),
    db
      .prepare("SELECT i.course AS key, COUNT(*) AS n FROM changes c JOIN items i ON i.source = c.source AND i.item_id = c.item_id WHERE c.created_at >= ? AND i.course IS NOT NULL GROUP BY i.course")
      .bind(new Date(now.getTime() - 7 * DAY).toISOString()),
    db
      .prepare("SELECT course AS key, COUNT(*) AS n FROM items WHERE archived_at IS NULL AND due_at >= ? AND due_at <= ? AND course IS NOT NULL GROUP BY course")
      .bind(now.toISOString(), new Date(now.getTime() + 30 * DAY).toISOString()),
    db.prepare("SELECT id, channel, title, status, attempts, last_error, created_at, sent_at FROM notification_outbox ORDER BY created_at DESC LIMIT 15"),
  ]);
  const counts = (result: D1Result<Record<string, unknown>>) => new Map(result.results.map((row) => [String(row.key).toUpperCase(), Number(row.n)]));
  return {
    settings: new Map(settings!.results.map((row) => [String(row.key), String(row.value_json)])),
    itemCounts: counts(items!),
    changeCounts: counts(changed!),
    dueCounts: counts(due!),
    outbox: outbox!.results as unknown as OutboxRow[],
  };
}

export async function buildPanelBootstrap(runtime: PanelRuntime) {
  const { db } = runtime;
  const now = runtime.now?.() ?? new Date();
  const zone = safeZone(runtime.timezone);
  const notifications = new NotificationStore(db, runtime.adminToken, runtime.now);
  const [batch, csrf, courses, dated, marks, changes, grades, me, channels, subscriptions, moodleStart] = await Promise.all([
    readBatch(db, now),
    computeCsrfToken(runtime.adminToken),
    loadTermCourses(db),
    new ItemReader(db).upcoming({ days: 60, includeOverdue: true, now }),
    loadDeadlineMarks(db),
    recentChanges(db, { limit: 60 }),
    loadGrades(db),
    new MePage(db, runtime.now).current(),
    notifications.summaries(),
    notifications.subscriptions(),
    inferTermStart(db, zone),
  ]);

  const { shown: deadlines, hidden } = partitionDeadlines(dated, marks);
  const widgets = parsedSetting(batch.settings.get("overview_widgets"), parseWidgetState, EMPTY_WIDGETS);
  const timetable = parsedSetting(
    batch.settings.get("timetable"),
    (value) => {
      const state = value as TimetableState | null;
      return state && Array.isArray(state.classes) && state.source ? state : null;
    },
    null,
  );
  const fromTimetable = timetable ? inferTermFromClasses(timetable.classes, zone, localDay(now.toISOString(), zone)) : null;
  const term = termView(widgets, widgets.term.start || fromTimetable ? null : moodleStart, fromTimetable, courses.find((course) => course.term)?.term ?? null);

  // The Overview shows two weeks of this term's units.
  const termCodes = new Set(courses.map((course) => course.code));
  const soon = deadlines.filter((item) => (!termCodes.size || !item.course || termCodes.has(item.course)) && (!item.dueAt || Date.parse(item.dueAt) <= now.getTime() + 14 * DAY));
  const past = (item: ItemSummary) => item.dueAt !== null && Date.parse(item.dueAt) < now.getTime();
  const overdue = soon.filter((item) => past(item) && !isHandedIn(item.state));
  const ahead = soon.filter((item) => !past(item));

  const nextDue = new Map<string, ItemSummary>();
  for (const item of deadlines) {
    if (item.course && item.dueAt && !(past(item) && isHandedIn(item.state)) && !nextDue.has(item.course.toUpperCase())) nextDue.set(item.course.toUpperCase(), item);
  }
  const askContext: AskContext = { today: localDay(now.toISOString(), zone), courses: courses.map((course) => course.code) };

  return {
    meta: {
      askClient: runtime.askClient,
      prompts: askLibrary(askContext),
      now: now.toISOString(),
      timezone: zone,
      gradeScale: runtime.gradeScale,
      gradeScaleName: GRADE_SCALES[runtime.gradeScale].name,
      csrf,
      schedulerRunning: runtime.schedulerRunning,
      lastCycle: runtime.lastCycle,
      configuredSources: runtime.configuredSources,
      itemCounts: runtime.itemCounts,
      doorUrl: runtime.doorUrl,
      deployment: runtime.deployment,
      overdueCount: overdue.length,
      upcomingCount: overdue.length + ahead.length,
    },
    overview: {
      boardLayout: parsedSetting(batch.settings.get("overview_board"), parseBoard, DEFAULT_BOARD),
      widgetsMeta: WIDGETS,
      widgets: { term, prefs: widgets.prefs },
      timetable: timetableView(timetable, now),
      asks: overviewAsks(overdue, ahead, me.content, askContext),
      overdue: overdue.map(serializeItem),
      ahead: ahead.map(serializeItem),
    },
    me: meView(me),
    courses: [...new Set([...courses, ...deadlines, ...changes].map((entry) => ("code" in entry ? entry.code : entry.course)).filter((code): code is string => Boolean(code)))].sort(),
    changes: changes.map(serializeChange),
    deadlines: deadlines.map(serializeItem),
    hiddenDeadlines: hidden.map(serializeItem),
    grades: grades.map((row) => serializeGrade(row, runtime.gradeScale)),
    units: courses.map((course: TermCourse) => {
      const key = course.code.toUpperCase();
      const next = nextDue.get(key);
      return {
        code: course.code,
        title: course.title,
        shortName: unitName(course.title, course.code, course.term),
        term: course.term,
        sources: serializeSources(course.sources),
        itemCount: batch.itemCounts.get(key) ?? 0,
        changed7d: batch.changeCounts.get(key) ?? 0,
        due30d: batch.dueCounts.get(key) ?? 0,
        nextDue: next ? serializeItem(next) : null,
      };
    }),
    notifications: {
      prefs: parsedSetting(batch.settings.get("notifications"), parsePrefs, parsePrefs(null)),
      channels,
      subscriptions: subscriptions.map(({ endpoint, label, createdAt }) => ({ endpoint, label, createdAt })),
      outbox: batch.outbox,
    },
  };
}

export async function handlePanelBootstrap(runtime: PanelRuntime): Promise<Response> {
  return Response.json(await buildPanelBootstrap(runtime), { headers: { "cache-control": "private, no-store" } });
}

const UNIT_API_CODE_RE = /^[A-Za-z0-9._-]{2,24}$/;

/** The unit code in `/panel/api/unit/:code`, percent-decoded and checked. */
export function matchPanelUnitApiCode(path: string): string | null {
  const match = path.match(/^\/panel\/api\/unit\/([^/]+)$/);
  if (!match) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  return UNIT_API_CODE_RE.test(decoded) ? decoded : null;
}

export async function handlePanelUnitApi(runtime: PanelRuntime, code: string, request: Request): Promise<Response> {
  const reader = new ItemReader(runtime.db);
  const now = runtime.now?.() ?? new Date();
  const view = await reader.course(code);
  if (!view.code) return Response.json({ ok: false, error: "Unit not found." }, { status: 404, headers: { "cache-control": "no-store" } });
  const [upcoming, changes] = await Promise.all([
    reader.upcoming({ days: 60, course: view.code, includeOverdue: true, now }),
    recentChanges(runtime.db, { course: view.code, limit: 15 }),
  ]);
  const general = `course/${view.code}/general`;
  const body = JSON.stringify({
    ok: true,
    unit: { code: view.code, title: view.title, shortName: unitName(view.title, view.code, view.term), term: view.term, sources: serializeSources(view.sources) },
    /** Where an item can be moved to. */
    targets: [...view.buckets.filter((entry) => entry.bucket !== general).map((entry) => ({ bucket: entry.bucket, label: entry.label })), { bucket: general, label: "General" }],
    buckets: view.buckets
      .map((entry) => ({ bucket: entry.bucket, label: entry.label, dueAt: entry.dueAt, state: entry.state, items: entry.items.filter((item) => item.kind !== "course").map(serializeItem) }))
      .filter((entry) => entry.items.length > 0),
    unlabeled: view.unlabeled.map(serializeItem),
    upcoming: upcoming.map(serializeItem),
    changes: changes.map(serializeChange),
  });
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-cache", etag: weakEtag(body), vary: "Cookie, Authorization" };
  return etagMatches(request.headers.get("if-none-match"), headers.etag) ? new Response(null, { status: 304, headers }) : new Response(body, { headers });
}

export async function handlePanelEdApi(runtime: PanelRuntime, threadId: number): Promise<Response> {
  const [known, { view, problem }] = await Promise.all([
    runtime.db
      .prepare("SELECT title, url, course FROM items WHERE source = 'campus-ed' AND item_id = ?")
      .bind(`thread:${threadId}`)
      .first<{ title: string; url: string | null; course: string | null }>(),
    runtime.edThread
      ? runtime.edThread(threadId).then(
          (view) => ({ view, problem: null }),
          (error) => ({
            view: null,
            problem:
              error instanceof HttpStatusError && (error.status === 404 || error.status === 403)
                ? "Ed doesn't show this thread to you any more. It may have been deleted or made private."
                : "Couldn't reach Ed just now. Try again in a minute.",
          }),
        )
      : { view: null, problem: "Ed isn't connected. Sign in to Ed on Connect to read threads here." },
  ]);
  return Response.json({ ok: true, threadId, known, view, problem }, { headers: { "cache-control": "private, no-store" } });
}

/** GET /panel/api/connect: the address and token agents connect with, the apps that have, and what unicorn wakes. */
export async function handlePanelConnectApi(runtime: PanelRuntime, url: URL): Promise<Response> {
  const [csrf, hooks] = await Promise.all([
    computeCsrfToken(runtime.adminToken),
    new AgentHooks(runtime.db, runtime.adminToken).list().catch((): HookSummary[] => []),
  ]);
  return Response.json(
    {
      ok: true,
      csrf,
      doorUrl: runtime.doorUrl,
      bearerToken: runtime.bearerToken,
      origin: url.origin,
      hooks,
      grants: runtime.grants.map((grant) => {
        const name = (grant.metadata as { clientName?: string } | undefined)?.clientName ?? grant.clientId;
        return { id: grant.id, name, logo: clientMark(name).id, createdAt: grant.createdAt };
      }),
    },
    { headers: { "cache-control": "no-store" } },
  );
}

// --- the page itself -----------------------------------------------------------------------------

function escapeJsonForScript(json: string): string {
  return json.replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function splitSpaTemplate(template: string): [string, string] {
  const headCloseIdx = template.indexOf("</head>");
  if (headCloseIdx !== -1) {
    const headOpenIdx = template.indexOf("<head");
    const searchFrom = headOpenIdx !== -1 ? headOpenIdx : 0;
    const firstScriptInHead = template.indexOf("<script", searchFrom);
    if (firstScriptInHead !== -1 && firstScriptInHead < headCloseIdx) {
      return [template.slice(0, firstScriptInHead), template.slice(firstScriptInHead)];
    }
    return [template.slice(0, headCloseIdx), `\n${template.slice(headCloseIdx)}`];
  }
  return ["", template];
}

interface CachedSpaTemplate {
  etag: string;
  parts: [string, string];
}

const SPA_TEMPLATE_CACHE_LIMIT = 64;
const spaTemplateCaches = new WeakMap<Fetcher, Map<string, CachedSpaTemplate>>();

function getSpaTemplateMap(assets: Fetcher): Map<string, CachedSpaTemplate> {
  let map = spaTemplateCaches.get(assets);
  if (!map) {
    map = new Map();
    spaTemplateCaches.set(assets, map);
  }
  return map;
}

async function loadSpaTemplateParts(assets: Fetcher, url: URL, normalized: string): Promise<[string, string] | null> {
  const cache = getSpaTemplateMap(assets);
  const candidates = normalized === "/panel" ? ["/panel/index.html"] : [`${normalized}/index.html`, "/panel/index.html"];

  for (const assetPath of candidates) {
    const existing = cache.get(assetPath);
    const headers = existing ? { "if-none-match": existing.etag } : undefined;
    const res = await assets.fetch(new Request(new URL(assetPath, url), { method: "GET", headers }));
    if (res.status === 304 && existing) {
      return existing.parts;
    }
    if (!res.ok) continue;

    const etag = res.headers.get("etag");
    if (etag && existing && existing.etag === etag) {
      void res.body?.cancel().catch(() => undefined);
      return existing.parts;
    }
    const text = await res.text();
    const parts = splitSpaTemplate(text);
    if (etag) {
      if (cache.has(assetPath)) {
        cache.delete(assetPath);
      } else if (cache.size >= SPA_TEMPLATE_CACHE_LIMIT) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(assetPath, { etag, parts });
    }
    return parts;
  }
  return null;
}

/** A page of the panel app with its data embedded before the scripts, so it draws at once. Null when the files are missing. */
export async function servePanelSpa(assets: Fetcher, runtime: PanelRuntime, url: URL): Promise<Response | null> {
  const [parts, bootstrap] = await Promise.all([loadSpaTemplateParts(assets, url, url.pathname.replace(/\/+$/, "") || "/panel"), buildPanelBootstrap(runtime)]);
  if (!parts) return null;
  return new Response(`${parts[0]}<script id="__unicorn_boot" type="application/json">${escapeJsonForScript(JSON.stringify(bootstrap))}</script>${parts[1]}`, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
      "x-frame-options": "DENY",
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "strict-transport-security": "max-age=63072000; includeSubDomains",
      "cache-control": "private, no-store",
    },
  });
}
