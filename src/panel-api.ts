// Typed JSON API layer & SPA bootstrap hydration for the React + Vite Linear-grade panel.
// Reuses every existing domain query & store so zero business logic is duplicated.

import { loadDeadlineSay, partitionDeadlines } from "./deadline-marks";
import {
  canCacheAcrossRequests,
  getBootstrapEpoch,
  getCachedBootstrap,
  getCachedUnitApi,
  getDataEpoch,
  setCachedBootstrap,
  setCachedUnitApi,
} from "./db-cache";
import { listCandidates } from "./memory-candidates";
import type { ActivityEntry, ActivityStats } from "./activity";
import { entryDate, MEMORY_ACTIVITY_NAMES, metaLines, MEMORY_TARGETS, type MemoryTarget, type MemoryView, rankNotes, readAllMemory, staleEntries } from "./agent-memory";
import type { Brief } from "./briefs";
import { bandFor, GRADE_SCALES, percentOf } from "./grade-scale";
import type { ItemSummary, Judged } from "./mcp/door-contracts";
import { attachJudgments } from "./mcp/door-repository";
import { isExpired, localDay, type MemoryHistoryEntry, type MemoryItem, type MemoryItemStore } from "./memory";
import { type Ask, type AskContext, askLibrary, decomposePrompt, playbookAsks } from "./asks";
import { clientMark, sourceMark } from "./marks";
import { NotificationStore, parsePrefs, type ChannelSummary, type NotificationPrefs } from "./notify/store";
import type { ChannelId } from "./notify/channels";
import type { PanelRuntime } from "./panel";
import { type BoardSlot, DEFAULT_BOARD, parseBoard, WIDGETS } from "./panel-board";
import { EMPTY_WIDGETS, inferTermStart, localDay as widgetLocalDay, parseWidgetState, termView } from "./panel-widgets";
import { AgentHooks, type HookSummary } from "./agent-hooks";
import { dreamsView } from "./dreams";
import { D1Notebook, type Note } from "./notebook";
import { inferTermFromClasses, type TimetableState, timetableView } from "./timetable";
import { type ChangeRow, isoWeek, PLANS_JOIN_SQL, type PlanRow, recentChanges, unitName } from "./panel-campus";
import { loadGrades, type GradeRow } from "./panel-grades";
import { isHandedIn, itemHref, MEMORY_PURPOSE, memoryTitle, panelPath, safeZone, SOURCE_NAMES } from "./panel-kit";
import { PLAYBOOKS } from "./playbooks";
import { HttpStatusError } from "./plugins/http-error";
import { computeCsrfToken } from "./settings";
import { loadTermCourses, type TermCourse } from "./term";
import { etagMatches, weakEtag } from "./ui";
import { type ChecklistStatus, checklistProgress, listChecklistItems } from "./widgets/checklist.js";

const WRITABLE_MEMORY = new Set<string>(["user", "notes", "corrections"]);
const CORRECTION_PREFIX = /^- \[\d{4}-\d{2}-\d{2}\] /;

const PLAYBOOK_COPY: Record<string, { ask: string; does: string }> = {
  "catch-up": { ask: "Catch me up.", does: "Every change since you were away, ranked into act now, read soon and background, with a 7-day recovery plan." },
  "decompose-assignment": { ask: "Break my next assignment into daily tasks.", does: "Reads the assessment and everything filed under it, then saves a dated task list as an assignment plan." },
  consolidate: { ask: "Tidy up your memory of me.", does: "Merges entries that say the same thing, retires finished follow-ups, and asks you about facts whose source changed. Every change can be undone." },
  "learn-habits": { ask: "Learn from how I work.", does: "Looks at what you do in the panel, such as deadlines you hide or tasks you tick, and suggests habits for you to keep or turn down. Nothing is saved without your yes." },
  "exam-prep": { ask: "Help me prep for my next exam.", does: "Collects exam notices, staff hints and assessments for one unit and builds a revision plan up to the exam." },
  "forum-brief": { ask: "What did staff post on the forums today?", does: "Staff notices and answers since the last forum brief, per unit." },
  onboard: { ask: "Get to know me.", does: "Reads your units, asks a few questions, and writes your profile and first notes to memory." },
  triage: { ask: "Sort my unsorted items.", does: "Files items that have no assignment group yet, leaving ambiguous ones for you." },
  "weekly-plan": { ask: "Plan my week.", does: "A 7-day checklist from due dates across every unit, saved as this week's plan." },
  "zoom-out": { ask: "Zoom out on my term.", does: "Steps back to the whole term: where each unit stands, the heavy weeks ahead, whether your goals still fit, and patterns in how you work, proposed for you to keep." },
  dream: { ask: "Tidy up and get things ready.", does: "Runs the housekeeping a dream would do now: tidies memory, catches up, and prepares briefs and plans, then leaves one note saying what changed." },
};

export interface StructuredMemoryItem {
  id: string;
  content: string;
  text: string;
  date: string | null;
  old: boolean;
  course: string | null;
  pinned: boolean;
  expiresAt: string | null;
  useCount: number;
  author: MemoryItem["author"];
  actor: string | null;
  stale: MemoryItem["stale"];
  /** Past its end date: kept here for the student, no longer shown to agents. */
  expired: boolean;
  /** Synced items this entry rests on, as "source:item_id". */
  evidences: string[];
  tags: string[];
  /** In the snapshot an agent reads when a session starts; otherwise found only by memory_search. */
  inSnapshot: boolean;
  updatedAt: string | null;
}

export interface StructuredMemoryStore {
  target: MemoryTarget;
  title: string;
  purpose: string;
  writable: boolean;
  updatedAt: string | null;
  items: StructuredMemoryItem[];
}

export interface StructuredMemoryChange {
  id: number;
  at: string;
  actor: string | null;
  actorId: string;
  actorName: string;
  target: string;
  storeTitle: string;
  verb: string;
  added: string[];
  removed: string[];
  /** Entries this change touched, so the page links a change to its entry without matching text. */
  ids: string[];
  /** Changes that left the words alone: "pinned", "confirmed as still true". */
  meta: Array<{ id: string; entry: string; what: string }>;
  reason: string | null;
  canUndo: boolean;
  undone: boolean;
}

export interface StructuredMemoryState {
  stores: StructuredMemoryStore[];
  changes: StructuredMemoryChange[];
  total: number;
  stale: number;
  /** Entries every new agent session starts with, out of `total`. */
  atStart: number;
}

export function buildStructuredMemory(views: MemoryView[], changes: ActivityEntry[], now: Date, focus: string[] = [], timeZone?: string): StructuredMemoryState {
  const ordered = [...views].sort((a, b) => Number(!WRITABLE_MEMORY.has(a.target)) - Number(!WRITABLE_MEMORY.has(b.target)));
  const stores: StructuredMemoryStore[] = ordered.map((view) => {
    const writable = WRITABLE_MEMORY.has(view.target);
    const oldSet = new Set(staleEntries(view, now));
    // The same ranking the door uses for the session snapshot, so the panel says what agents see.
    const shownIds = view.target === "notes" ? new Set(rankNotes(view.items, now, MEMORY_TARGETS.notes.snapshotTokens ?? 6000, { focus }).shown.map((i) => i.id)) : null;
    return {
      target: view.target,
      title: memoryTitle(view.title),
      purpose: MEMORY_PURPOSE[view.target] ?? view.purpose,
      writable,
      updatedAt: view.updatedAt ?? null,
      items: view.items.map((item) => {
        const prefix = view.target === "corrections" ? item.content.match(CORRECTION_PREFIX)?.[0] ?? "" : "";
        const text = writable ? item.content.slice(prefix.length) : item.content.replace(/^- /, "");
        return {
          id: item.id,
          content: item.content,
          text,
          date: prefix ? entryDate(item.content) : null,
          old: oldSet.has(item.content),
          course: item.course ?? null,
          pinned: item.pinned,
          expiresAt: item.expiresAt ?? null,
          useCount: item.useCount,
          author: item.author,
          actor: item.actor ?? null,
          stale: item.stale ?? null,
          expired: isExpired(item, now, timeZone),
          evidences: item.evidences ?? (item.evidence ? [item.evidence] : []),
          tags: item.tags ?? [],
          inSnapshot: shownIds ? shownIds.has(item.id) : true,
          updatedAt: item.updatedAt ?? null,
        };
      }),
    };
  });

  const asLines = (val: unknown): string[] => (Array.isArray(val) ? val.filter((v): v is string => typeof v === "string") : []);
  const relevant = changes.filter((change) => MEMORY_TARGETS[change.name as MemoryTarget] && (asLines(change.detail.added).length || asLines(change.detail.removed).length || metaLines(change.detail.meta).length));
  const undoneSet = new Set(relevant.map((c) => c.detail.undo).filter((id): id is number => typeof id === "number"));
  const strip = (entry: string) => entry.replace(CORRECTION_PREFIX, "");

  const mappedChanges: StructuredMemoryChange[] = relevant.slice(0, 35).map((change) => {
    const added = asLines(change.detail.added).map(strip);
    const removed = asLines(change.detail.removed).map(strip);
    const actor = change.actor ?? change.via;
    const mark = clientMark(actor);
    const actorName = mark.id === "unicorn" ? "You" : mark.id === "scheduler" ? "Unicorn" : mark.id === "other" || mark.id === "token" || !actor ? mark.name : actor;
    const storeTitle = memoryTitle(change.name);
    const meta = metaLines(change.detail.meta);
    const verb =
      typeof change.detail.undo === "number"
        ? `undid a change to ${storeTitle}`
        : added.length && removed.length
          ? `edited ${storeTitle}`
          : added.length
            ? `added to ${storeTitle}`
            : removed.length
              ? `removed from ${storeTitle}`
              : `changed a setting in ${storeTitle}`;
    const undone = undoneSet.has(change.id);
    return {
      id: change.id,
      at: change.at,
      actor,
      actorId: mark.id,
      actorName,
      target: change.name,
      storeTitle,
      verb,
      added,
      removed,
      ids: [...new Set([...asLines(change.detail.ids), ...asLines(change.detail.removedIds), ...meta.map((m) => m.id)])],
      meta: meta.map((m) => ({ ...m, entry: strip(m.entry) })),
      reason: typeof change.detail.reason === "string" ? change.detail.reason : null,
      canUndo: WRITABLE_MEMORY.has(change.name) && !undone,
      undone,
    };
  });

  return {
    stores,
    changes: mappedChanges,
    total: views.reduce((sum, v) => sum + v.items.length, 0),
    stale: views.reduce((sum, v) => sum + v.items.filter((i) => i.stale).length, 0),
    atStart: stores.reduce((sum, st) => sum + st.items.filter((i) => i.inSnapshot).length, 0),
  };
}

export type PlanBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "prose"; markdown: string }
  | { type: "tasks"; items: Array<{ line: number; checked: boolean; status: ChecklistStatus; text: string }> };

function parsePlanBlocks(content: string): PlanBlock[] {
  const lines = content.split("\n");
  const tasksByLine = new Map(listChecklistItems(content).map((item) => [item.line, item]));
  const blocks: PlanBlock[] = [];
  let proseBuf: string[] = [];
  let taskBuf: Array<{ line: number; checked: boolean; status: ChecklistStatus; text: string }> = [];

  const flushProse = () => {
    const joined = proseBuf.join("\n").trim();
    if (joined) blocks.push({ type: "prose", markdown: joined });
    proseBuf = [];
  };
  const flushTasks = () => {
    if (taskBuf.length) blocks.push({ type: "tasks", items: taskBuf });
    taskBuf = [];
  };

  lines.forEach((raw, idx) => {
    const task = tasksByLine.get(idx);
    if (task) {
      flushProse();
      taskBuf.push({ line: task.line, checked: task.checked, status: task.status, text: task.text });
      return;
    }
    const headingMatch = raw.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushTasks();
      flushProse();
      blocks.push({ type: "heading", level: headingMatch[1].length, text: headingMatch[2].trim() });
      return;
    }
    flushTasks();
    proseBuf.push(raw);
  });
  flushTasks();
  flushProse();
  return blocks;
}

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
    // A model's reading of a thread or announcement (ADR-0067); the panel labels it as one.
    judged: item.judged ?? null,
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
    // A demo item opens the panel's own item page; a real one opens Moodle.
    href: panelPath(row.url),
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

function serializeActivity(entry: ActivityEntry) {
  const actor = entry.actor ?? entry.via ?? (entry.kind === "sync" || entry.kind === "system" ? "scheduler" : null);
  const mark = clientMark(actor);
  const src = entry.kind === "sync" ? sourceMark(entry.name) : null;
  return {
    id: entry.id,
    at: entry.at,
    kind: entry.kind,
    name: entry.name,
    status: entry.status,
    durationMs: entry.durationMs,
    actor,
    actorId: mark.id,
    actorName: mark.id === "scheduler" ? "Hourly sync" : mark.id === "unicorn" ? "You" : mark.id === "other" || mark.id === "token" || !actor ? mark.name : actor,
    sourceName: src ? (SOURCE_NAMES[entry.name] ?? src.name) : null,
    sourceHue: src?.hue ?? null,
    detail: entry.detail,
  };
}

function buildOverviewAsks(overdue: ItemSummary[], ahead: ItemSummary[], hasPlan: boolean, hasProfile: boolean, ctx: AskContext): Ask[] {
  const library = playbookAsks(ctx);
  const asks: Ask[] = [];
  if (overdue.length > 0) asks.push(library["catch-up"]!);
  const focus = overdue[0] ?? ahead[0];
  if (focus) {
    const label = focus.course ? `${focus.course} ${focus.title}` : focus.title;
    asks.push({ label: `Break ${label} into daily tasks.`, prompt: decomposePrompt({ course: focus.course, title: focus.title, dueAt: focus.dueAt, ref: `${focus.source}:${focus.itemId}` }, ctx) });
  }
  if (!hasPlan) asks.push(library["weekly-plan"]!);
  if (!hasProfile && library.onboard) asks.push(library.onboard);
  asks.push(library["forum-brief"]!);
  return asks.filter((ask, i) => asks.findIndex((other) => other.label === ask.label) === i).slice(0, 3);
}

export async function buildPanelBootstrap(runtime: PanelRuntime, url: URL) {
  const now = runtime.now ? runtime.now() : new Date();
  const zone = safeZone(runtime.timezone);
  const currentWeek = isoWeek(now.toISOString(), zone);
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const in30 = new Date(now.getTime() + 30 * 86_400_000).toISOString();
  const notifications = new NotificationStore(runtime.db, runtime.adminToken, runtime.now);
  const notebookStore = new D1Notebook(runtime.db, () => now);

  // Batch flat D1 reads into a single roundtrip (settings IN (...) + plans + aggregates + outbox).
  const settingKeys = ["notifications", "overview_widgets", "timetable"];
  if (!runtime.preloadedBoard) settingKeys.push("overview_board");
  const batchedPromise = (async () => {
    const placeholders = settingKeys.map(() => "?").join(", ");
    const stmts: D1PreparedStatement[] = [
      runtime.db.prepare(`SELECT key, value_json FROM settings WHERE key IN (${placeholders})`).bind(...settingKeys),
      runtime.db.prepare(PLANS_JOIN_SQL),
      runtime.db.prepare("SELECT kind, MAX(created_at) AS last, COUNT(*) AS n FROM briefs GROUP BY kind"),
      runtime.db.prepare("SELECT course AS key, COUNT(*) AS n FROM items WHERE archived_at IS NULL AND course IS NOT NULL GROUP BY course"),
      runtime.db
        .prepare("SELECT i.course AS key, COUNT(*) AS n FROM changes c JOIN items i ON i.source = c.source AND i.item_id = c.item_id WHERE c.created_at >= ? AND i.course IS NOT NULL GROUP BY i.course")
        .bind(weekAgo),
      runtime.db
        .prepare("SELECT course AS key, COUNT(*) AS n FROM items WHERE archived_at IS NULL AND kind = 'assessment' AND timestamp >= ? AND timestamp <= ? AND course IS NOT NULL GROUP BY course")
        .bind(now.toISOString(), in30),
      runtime.db.prepare("SELECT id, channel, title, status, attempts, last_error, created_at, sent_at FROM notification_outbox ORDER BY created_at DESC LIMIT 15"),
    ];
    try {
      const results = typeof runtime.db.batch === "function" ? await runtime.db.batch(stmts) : await Promise.all(stmts.map((s) => s.all()));
      const settingsRows = (results[0]?.results ?? []) as Array<{ key: string; value_json: string }>;
      const settingsByKey = new Map(settingsRows.map((row) => [row.key, row.value_json]));
      const plansRaw = (results[1]?.results ?? []) as PlanRow[];
      const playbookRunsRaw = (results[2]?.results ?? []) as Array<{ kind: string; last: string; n: number }>;
      const unitItemCountsRaw = new Map(((results[3]?.results ?? []) as Array<{ key: string; n: number }>).map((x) => [String(x.key).toUpperCase(), Number(x.n)]));
      const unitChangeCountsRaw = new Map(((results[4]?.results ?? []) as Array<{ key: string; n: number }>).map((x) => [String(x.key).toUpperCase(), Number(x.n)]));
      const unitDueCountsRaw = new Map(((results[5]?.results ?? []) as Array<{ key: string; n: number }>).map((x) => [String(x.key).toUpperCase(), Number(x.n)]));
      const notifOutbox = (results[6]?.results ?? []) as Array<{
        id: string;
        channel: ChannelId;
        title: string;
        status: string;
        attempts: number;
        last_error: string | null;
        created_at: string;
        sent_at: string | null;
      }>;
      return { settingsByKey, plansRaw, playbookRunsRaw, unitItemCountsRaw, unitChangeCountsRaw, unitDueCountsRaw, notifOutbox };
    } catch {
      return {
        settingsByKey: new Map<string, string>(),
        plansRaw: [] as PlanRow[],
        playbookRunsRaw: [] as Array<{ kind: string; last: string; n: number }>,
        unitItemCountsRaw: new Map<string, number>(),
        unitChangeCountsRaw: new Map<string, number>(),
        unitDueCountsRaw: new Map<string, number>(),
        notifOutbox: [] as Array<{
          id: string;
          channel: ChannelId;
          title: string;
          status: string;
          attempts: number;
          last_error: string | null;
          created_at: string;
          sent_at: string | null;
        }>,
      };
    }
  })();

  // Single parallel wave: collapses former Waves 1, 2, and 3 (including notebook, hooks, and term inference).
  const [
    batched,
    csrf,
    courses,
    upcomingRaw,
    deadlineSay,
    changes,
    grades,
    briefs,
    stats,
    activityEntries,
    memoryViews,
    memoryChanges,
    notifChannels,
    notifVapid,
    notifSubs,
    suggestions,
    notebookLive,
    notebookArchived,
    wakeTargets,
    moodleStart,
  ] = await Promise.all([
    batchedPromise,
    computeCsrfToken(runtime.adminToken),
    loadTermCourses(runtime.db).catch((): TermCourse[] => []),
    runtime.repo.upcoming({ days: 60, includeOverdue: true, now }).catch((): ItemSummary[] => []),
    loadDeadlineSay(runtime.db),
    recentChanges(runtime.db, { limit: 60 }).catch((): ChangeRow[] => []),
    loadGrades(runtime.db).catch((): GradeRow[] => []),
    runtime.briefs.list({ unreadOnly: false, limit: 60 }).catch((): Brief[] => []),
    runtime.activity.stats(now),
    runtime.activity.list({ limit: 80 }),
    readAllMemory(runtime.memory),
    runtime.activity.list({ kind: "memory", names: MEMORY_ACTIVITY_NAMES, limit: 60 }),
    notifications.summaries(),
    notifications.peekVapid(),
    notifications.subscriptions(),
    listCandidates(runtime.db, "pending"),
    notebookStore.list({ limit: 200 }).catch((): Note[] => []),
    notebookStore.list({ archived: true, limit: 50 }).catch((): Note[] => []),
    new AgentHooks(runtime.db, runtime.adminToken).enabledNames().catch((): string[] => []),
    inferTermStart(runtime.db, zone),
  ]);

  const { plansRaw, playbookRunsRaw, unitItemCountsRaw, unitChangeCountsRaw, unitDueCountsRaw, notifOutbox } = batched;
  const { shown: upcoming60, hidden: hiddenDeadlines } = partitionDeadlines(upcomingRaw, deadlineSay.marks, deadlineSay.rules, now);

  let boardLayout: BoardSlot[] = runtime.preloadedBoard ?? DEFAULT_BOARD;
  if (!runtime.preloadedBoard) {
    const rawBoard = batched.settingsByKey.get("overview_board");
    if (rawBoard) {
      try {
        boardLayout = parseBoard(JSON.parse(rawBoard));
      } catch {
        boardLayout = DEFAULT_BOARD;
      }
    }
  }

  let notifPrefs = parsePrefs(null);
  const rawNotif = batched.settingsByKey.get("notifications");
  if (rawNotif) {
    try {
      notifPrefs = parsePrefs(JSON.parse(rawNotif));
    } catch {
      notifPrefs = parsePrefs(null);
    }
  }

  let widgetState = EMPTY_WIDGETS;
  const rawWidgets = batched.settingsByKey.get("overview_widgets");
  if (rawWidgets) {
    try {
      widgetState = parseWidgetState(JSON.parse(rawWidgets));
    } catch {
      widgetState = EMPTY_WIDGETS;
    }
  }

  let timetable: TimetableState | null = null;
  const rawTimetable = batched.settingsByKey.get("timetable");
  if (rawTimetable) {
    try {
      const parsed = JSON.parse(rawTimetable) as TimetableState;
      if (parsed && Array.isArray(parsed.classes) && parsed.source) timetable = parsed;
    } catch {
      timetable = null;
    }
  }

  const notebook = {
    notes: [...notebookLive, ...notebookArchived],
    openForAgent: notebookLive.filter((note) => note.forAgent && !note.reply).length,
    privateNote: widgetState.notes.trim() ? { text: widgetState.notes, updatedAt: widgetState.notesUpdatedAt } : null,
  };
  const fromTimetable = timetable ? inferTermFromClasses(timetable.classes, zone, widgetLocalDay(now.toISOString(), zone)) : null;
  const resolvedTermView = termView(
    widgetState,
    widgetState.term.start || fromTimetable ? null : moodleStart,
    fromTimetable,
    courses.find((course) => course.term)?.term ?? null,
  );

  const termCodes = new Set(courses.map((c) => c.code));
  const cutoff14 = now.getTime() + 14 * 86_400_000;
  const upcoming14 = upcoming60.filter((item) => {
    if (termCodes.size > 0 && item.course && !termCodes.has(item.course)) return false;
    return !item.dueAt || Date.parse(item.dueAt) <= cutoff14;
  });
  const overdue = upcoming14.filter((item) => item.dueAt && Date.parse(item.dueAt) < now.getTime() && !isHandedIn(item.state ?? null));
  const ahead = upcoming14.filter((item) => !item.dueAt || Date.parse(item.dueAt) >= now.getTime());
  const userView = memoryViews.find((v) => v.target === "user");
  const thisWeekPlan = plansRaw.find((p) => p.kind === "weekly" && p.subject === currentWeek) ?? null;

  const plans = plansRaw.map((p) => {
    const progress = checklistProgress(p.content);
    return {
      key: `${p.kind}:${p.subject}`,
      kind: p.kind,
      subject: p.subject,
      title: p.kind === "assignment" ? p.item_title ?? p.subject : p.subject,
      course: p.kind === "assignment" ? p.item_course ?? null : null,
      content: p.content,
      updatedAt: p.updated_at,
      done: progress.done,
      total: progress.total,
      blocks: parsePlanBlocks(p.content),
    };
  });

  const nextByCourse = new Map<string, ItemSummary>();
  for (const item of upcoming60) {
    if (!item.course || !item.dueAt) continue;
    if (Date.parse(item.dueAt) < now.getTime() && isHandedIn(item.state ?? null)) continue;
    const key = item.course.toUpperCase();
    if (!nextByCourse.has(key)) nextByCourse.set(key, item);
  }

  const units = courses.map((course) => {
    const key = course.code.toUpperCase();
    const nextItem = nextByCourse.get(key) ?? null;
    return {
      code: course.code,
      title: course.title,
      shortName: unitName(course.title, course.code, course.term),
      term: course.term,
      sources: course.sources.map((s) => {
        const mark = sourceMark(s);
        return { id: s, name: SOURCE_NAMES[s] ?? mark?.name ?? s, hue: mark?.hue ?? "#888894" };
      }),
      itemCount: unitItemCountsRaw.get(key) ?? 0,
      changed7d: unitChangeCountsRaw.get(key) ?? 0,
      due30d: unitDueCountsRaw.get(key) ?? 0,
      nextDue: nextItem ? serializeItem(nextItem) : null,
    };
  });

  const runsByKind = new Map(playbookRunsRaw.map((r) => [r.kind, r]));
  const playbooks = PLAYBOOKS.map((pb) => {
    const copy = PLAYBOOK_COPY[pb.id] ?? { ask: pb.title, does: pb.description };
    const schedule = pb.trigger
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s && s !== "on-demand")
      .map((s) => s.replace(/^routine /, ""));
    const run = runsByKind.get(pb.id);
    return {
      id: pb.id,
      title: pb.title,
      output: pb.output,
      ask: copy.ask,
      does: copy.does,
      arguments: pb.arguments,
      schedule,
      lastRunAt: run?.last ?? null,
      runCount: run?.n ?? 0,
    };
  });

  const allCourseCodes = [
    ...new Set([
      ...courses.map((c) => c.code),
      ...upcoming60.map((i) => i.course).filter((c): c is string => Boolean(c)),
      ...changes.map((c) => c.course).filter((c): c is string => Boolean(c)),
    ]),
  ].sort();

  const in7 = now.getTime() + 7 * 86_400_000;
  const focus = [...new Set(upcoming60.filter((i) => i.dueAt && Date.parse(i.dueAt) >= now.getTime() && Date.parse(i.dueAt) <= in7).map((i) => i.course).filter((c): c is string => Boolean(c)))];
  const memory = buildStructuredMemory(memoryViews, memoryChanges, now, focus, zone);
  const unreadBriefCount = briefs.filter((b) => !b.readAt).length;
  const serializedGrades = grades.map((g) => serializeGrade(g, runtime.gradeScale));
  const askContext: AskContext = { today: localDay(now, zone), courses: courses.map((c) => c.code), pass: Boolean(runtime.pass) };

  return {
    meta: {
      askClient: runtime.askClient ?? null,
      prompts: askLibrary(askContext),
      now: now.toISOString(),
      timezone: zone,
      gradeScale: runtime.gradeScale,
      gradeScaleName: GRADE_SCALES[runtime.gradeScale]?.name ?? runtime.gradeScale,
      demo: Boolean(runtime.demo),
      pass: Boolean(runtime.pass),
      demoExpiresAt: runtime.demoExpiresAt ?? null,
      demoSessionId: runtime.demoSessionId ?? null,
      hosted: Boolean(runtime.hosted),
      csrf,
      schedulerRunning: runtime.schedulerRunning,
      lastCycle: runtime.lastCycle,
      configuredSources: runtime.configuredSources,
      itemCounts: runtime.itemCounts,
      doorUrl: runtime.doorUrl,
      bearerLabel: runtime.bearerLabel,
      deployment: runtime.deployment ?? null,
      unreadBriefCount,
      overdueCount: overdue.length,
      upcomingCount: overdue.length + ahead.length,
    },
    overview: {
      boardLayout,
      widgetsMeta: WIDGETS,
      widgets: {
        term: resolvedTermView,
        prefs: widgetState.prefs,
      },
      timetable: timetableView(timetable, now),
      notebook: {
        openForAgent: notebook.openForAgent,
        wakeTargets,
        privateNote: notebook.privateNote,
        notes: notebook.notes.map((note) => ({
          ...note,
          authorId: note.author === "you" ? "unicorn" : clientMark(note.author).id,
          repliedById: note.repliedBy ? clientMark(note.repliedBy).id : null,
        })),
      },
      asks: buildOverviewAsks(overdue, ahead, Boolean(thisWeekPlan), Boolean(userView && userView.items.length > 0), askContext),
      overdue: overdue.map(serializeItem),
      ahead: ahead.map(serializeItem),
      recentChanges: changes.slice(0, 8).map(serializeChange),
      recentActivity: activityEntries.slice(0, 8).map(serializeActivity),
    },
    courses: allCourseCodes,
    changes: changes.map(serializeChange),
    deadlines: upcoming60.map(serializeItem),
    grades: serializedGrades,
    units,
    briefs: briefs.map((b) => ({
      id: b.id,
      title: b.title,
      kind: b.kind,
      body: b.body,
      createdAt: b.createdAt,
      readAt: b.readAt ?? null,
    })),
    plans: {
      currentWeek,
      items: plans,
    },
    activity: {
      stats: stats as ActivityStats,
      entries: activityEntries.map(serializeActivity),
    },
    memory,
    hiddenDeadlines: hiddenDeadlines.map((item) => ({ ...serializeItem(item), hiddenBy: item.hiddenBy })),
    suggestions: suggestions.map((c) => ({ id: c.id, kind: c.kind, target: c.target, content: c.content, count: c.count, evidences: c.evidences, rule: c.rule, proposedBy: c.proposedBy, createdAt: c.createdAt, updatedAt: c.updatedAt })),
    playbooks,
    notifications: {
      prefs: notifPrefs as NotificationPrefs,
      channels: notifChannels as ChannelSummary[],
      vapidPublicKey: notifVapid?.publicKey ?? "",
      subscriptions: notifSubs,
      outbox: notifOutbox,
    },
  };
}

export interface BootstrapCacheScope {
  hosted?: boolean;
  demo?: boolean;
  demoExpiresAt?: string | null;
  demoSessionId?: string | null;
  adminToken: string;
}

function bootstrapCacheKey(url: URL, scope: BootstrapCacheScope): string {
  return [
    url.origin,
    scope.hosted ? 1 : 0,
    scope.demo ? 1 : 0,
    scope.demoExpiresAt ?? "",
    scope.demoSessionId ?? "",
    scope.adminToken,
  ].join("|");
}

const UNIT_API_CODE_RE = /^[A-Za-z0-9._-]{2,24}$/;

/**
 * Matches `/panel/api/unit/:code` consistently for both the warm cache fast path and the cold
 * handler: percent-decodes the path segment first and then validates the decoded unit code.
 */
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

export function tryCachedBootstrapResponse(
  db: D1Database,
  request: Request,
  url: URL,
  scope: BootstrapCacheScope,
): Response | null {
  if (!canCacheAcrossRequests(db)) return null;
  const started = performance.now();
  const minute = Math.floor(Date.now() / 60_000);
  const key = bootstrapCacheKey(url, scope);
  const hit = getCachedBootstrap(db, key, getBootstrapEpoch(db), minute);
  if (!hit) return null;
  const durMs = performance.now() - started;
  const headers: Record<string, string> = {
    "cache-control": "private, no-cache",
    etag: hit.etag,
    vary: "Cookie, Authorization",
    "server-timing": `bootstrap;dur=${durMs.toFixed(1)};desc="hit"`,
  };
  if (etagMatches(request.headers.get("if-none-match"), hit.etag)) {
    return new Response(null, { status: 304, headers });
  }
  headers["content-type"] = "application/json; charset=utf-8";
  return new Response(hit.json, { status: 200, headers });
}

export function tryCachedUnitApiResponse(
  db: D1Database,
  request: Request,
  code: string,
): Response | null {
  if (!canCacheAcrossRequests(db)) return null;
  const started = performance.now();
  const normalizedCode = code.trim().toUpperCase();
  const minute = Math.floor(Date.now() / 60_000);
  const hit = getCachedUnitApi(db, normalizedCode, String(getDataEpoch(db)), minute);
  if (!hit) return null;
  const dur = (performance.now() - started).toFixed(1);
  const headers: Record<string, string> = {
    "cache-control": "private, no-cache",
    etag: hit.etag,
    vary: "Cookie, Authorization",
    "server-timing": `unit;dur=${dur};desc="hit"`,
  };
  if (etagMatches(request.headers.get("if-none-match"), hit.etag)) {
    return new Response(null, { status: 304, headers });
  }
  headers["content-type"] = "application/json; charset=utf-8";
  return new Response(hit.json, { status: 200, headers });
}

async function getBootstrapJson(
  runtime: PanelRuntime,
  url: URL,
): Promise<{ json: string; etag: string; cacheHit: boolean; durMs: number; epoch: string }> {
  const started = performance.now();
  const now = runtime.now ? runtime.now() : new Date();
  const minute = Math.floor(now.getTime() / 60_000);
  const canCache = canCacheAcrossRequests(runtime.db);
  const key = canCache ? bootstrapCacheKey(url, runtime) : "";
  const startEpoch = canCache ? (runtime.startBootstrapEpoch ?? getBootstrapEpoch(runtime.db)) : "";
  const currentEpoch = canCache ? getBootstrapEpoch(runtime.db) : "";

  if (canCache) {
    const hit = getCachedBootstrap(runtime.db, key, currentEpoch, minute);
    if (hit) {
      return { json: hit.json, etag: hit.etag, cacheHit: true, durMs: performance.now() - started, epoch: hit.epoch };
    }
  }

  const data = await buildPanelBootstrap(runtime, url);
  const json = JSON.stringify(data);
  const etag = weakEtag(json);

  // Only populate cache when the DB epoch has not advanced since before buildPanelRuntime(),
  // preventing stale runtime metadata (timezone, gradeScale, board, counts) from poisoning a newer epoch.
  if (canCache && getBootstrapEpoch(runtime.db) === startEpoch) {
    setCachedBootstrap(runtime.db, { key, epoch: startEpoch, minute, json, etag });
  }

  return { json, etag, cacheHit: false, durMs: performance.now() - started, epoch: startEpoch };
}

export async function handlePanelBootstrap(runtime: PanelRuntime, url: URL, request?: Request): Promise<Response> {
  const { json, etag, cacheHit, durMs } = await getBootstrapJson(runtime, url);
  const timing = `bootstrap;dur=${durMs.toFixed(1)};desc="${cacheHit ? "hit" : "miss"}"`;
  const headers: Record<string, string> = {
    "cache-control": "private, no-cache",
    etag,
    vary: "Cookie, Authorization",
    "server-timing": timing,
  };
  if (request && etagMatches(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  headers["content-type"] = "application/json; charset=utf-8";
  return new Response(json, { status: 200, headers });
}

export async function handlePanelUnitApi(runtime: PanelRuntime, code: string, request?: Request): Promise<Response> {
  const started = performance.now();
  const at = runtime.now ? runtime.now() : new Date();
  const normalizedCode = code.trim().toUpperCase();
  const minute = Math.floor(at.getTime() / 60_000);
  const canCache = canCacheAcrossRequests(runtime.db);
  const startEpoch = canCache ? String(runtime.startDataEpoch ?? getDataEpoch(runtime.db)) : "";
  const currentEpoch = canCache ? String(getDataEpoch(runtime.db)) : "";
  const cacheKey = normalizedCode;

  if (canCache) {
    const hit = getCachedUnitApi(runtime.db, cacheKey, currentEpoch, minute);
    if (hit) {
      const dur = (performance.now() - started).toFixed(1);
      const headers: Record<string, string> = {
        "cache-control": "private, no-cache",
        etag: hit.etag,
        vary: "Cookie, Authorization",
        "server-timing": `unit;dur=${dur};desc="hit"`,
      };
      if (request && etagMatches(request.headers.get("if-none-match"), hit.etag)) {
        return new Response(null, { status: 304, headers });
      }
      headers["content-type"] = "application/json; charset=utf-8";
      return new Response(hit.json, { status: 200, headers });
    }
  }

  const [view, initialUpcoming, initialChanges] = await Promise.all([
    runtime.repo.course(code).catch(() => null),
    runtime.repo.upcoming({ days: 60, course: normalizedCode, includeOverdue: true, now: at }).catch((): ItemSummary[] => []),
    recentChanges(runtime.db, { course: normalizedCode, limit: 15 }).catch((): ChangeRow[] => []),
  ]);
  if (!view || !view.code) {
    return Response.json({ ok: false, error: "Unit not found." }, { status: 404, headers: { "cache-control": "no-store" } });
  }
  const [upcoming, changes] =
    view.code === normalizedCode
      ? [initialUpcoming, initialChanges]
      : await Promise.all([
          runtime.repo.upcoming({ days: 60, course: view.code, includeOverdue: true, now: at }).catch((): ItemSummary[] => []),
          recentChanges(runtime.db, { course: view.code, limit: 15 }).catch((): ChangeRow[] => []),
        ]);
  const unitCode = view.code;
  const general = `course/${unitCode}/general`;
  const targets: Array<{ bucket: string; label: string }> = [
    ...view.buckets.filter((b) => b.bucket !== general).map((b) => ({ bucket: b.bucket, label: b.label })),
    { bucket: general, label: "General" },
    { bucket: "life/other", label: "Not this unit" },
  ];
  const buckets = view.buckets
    .map((bucket) => ({
      bucket: bucket.bucket,
      label: bucket.label,
      dueAt: bucket.dueAt ?? null,
      state: bucket.state ?? null,
      items: bucket.items.filter((i) => i.kind !== "course").map(serializeItem),
    }))
    .filter((b) => b.items.length > 0);
  const payload = {
    ok: true,
    unit: {
      code: view.code,
      title: view.title,
      shortName: unitName(view.title, view.code, view.term),
      term: view.term,
      sources: view.sources.map((s) => {
        const mark = sourceMark(s);
        return { id: s, name: SOURCE_NAMES[s] ?? mark?.name ?? s, hue: mark?.hue ?? "#888894" };
      }),
    },
    targets,
    buckets,
    unlabeled: view.unlabeled.map(serializeItem),
    judgedChanges: (view.judgedChanges ?? []).map(serializeItem),
    upcoming: upcoming.map(serializeItem),
    changes: changes.map(serializeChange),
  };
  const json = JSON.stringify(payload);
  const etag = weakEtag(json);
  if (canCache && String(getDataEpoch(runtime.db)) === startEpoch) {
    setCachedUnitApi(runtime.db, cacheKey, { epoch: startEpoch, minute, json, etag });
  }
  const dur = (performance.now() - started).toFixed(1);
  const headers: Record<string, string> = {
    "cache-control": "private, no-cache",
    etag,
    vary: "Cookie, Authorization",
    "server-timing": `unit;dur=${dur};desc="miss"`,
  };
  if (request && etagMatches(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  headers["content-type"] = "application/json; charset=utf-8";
  return new Response(json, { status: 200, headers });
}

export async function handlePanelEdApi(runtime: PanelRuntime, threadId: number): Promise<Response> {
  const [known, fetched] = await Promise.all([
    runtime.db
      .prepare("SELECT title, url, course FROM items WHERE source = 'campus-ed' AND item_id = ?")
      .bind(`thread:${threadId}`)
      .first<{ title: string; url: string | null; course: string | null }>()
      .catch(() => null),
    runtime.edThread
      ? runtime.edThread(threadId).then(
          (view) => ({ view, problem: null as string | null }),
          (error) => ({
            view: null,
            problem:
              error instanceof HttpStatusError && (error.status === 404 || error.status === 403)
                ? "Ed doesn't show this thread to your token any more. It may have been deleted or made private."
                : "Couldn't reach Ed just now. Try again in a minute.",
          }),
        )
      : Promise.resolve({
          view: null,
          problem: "Ed isn't connected. Add an Ed token in Sources to read threads here.",
        }),
  ]);
  // The forum judge's reading (ADR-0067), so the page that a "changes requirements" tag opens
  // says what was judged and that it can be wrong.
  const target: { source: string; itemId: string; kind: string; judged?: Judged } = { source: "campus-ed", itemId: `thread:${threadId}`, kind: "thread" };
  await attachJudgments(runtime.db, [target]).catch(() => undefined);
  return Response.json(
    { ok: true, threadId, known, judged: target.judged ?? null, view: fetched.view, problem: fetched.problem },
    { headers: { "cache-control": "private, no-store" } },
  );
}

/**
 * One item as unicorn holds it: what it is, its deadline, hand-in state, mark and feedback, and
 * what changed on it. The panel's item page shows it; the demo's Moodle items open there instead of
 * a Moodle that visitors can't sign in to.
 */
export async function handlePanelItemApi(runtime: PanelRuntime, key: string): Promise<Response> {
  const split = key.indexOf(":");
  const source = split > 0 ? key.slice(0, split) : "";
  const itemId = split > 0 ? key.slice(split + 1) : "";
  const noStore = { headers: { "cache-control": "private, no-store" } };
  if (!source || !itemId) return Response.json({ ok: false, error: "No such item." }, { status: 404, ...noStore });
  const row = await runtime.db
    .prepare("SELECT source, item_id, kind, title, url, timestamp, body, course, archived_at FROM items WHERE source = ? AND item_id = ?")
    .bind(source, itemId)
    .first<{ source: string; item_id: string; kind: string; title: string; url: string | null; timestamp: string; body: string | null; course: string | null; archived_at: string | null }>();
  if (!row) return Response.json({ ok: false, error: "unicorn has nothing stored under that link." }, { status: 404, ...noStore });
  const facetRows = await runtime.db
    .prepare("SELECT type, data_json FROM facets WHERE source = ? AND item_id = ?")
    .bind(source, itemId)
    .all<{ type: string; data_json: string }>();
  const facets: Record<string, Record<string, unknown>> = {};
  for (const facet of facetRows.results) {
    try {
      facets[facet.type] = JSON.parse(facet.data_json) as Record<string, unknown>;
    } catch {
      // A facet that doesn't parse is left out.
    }
  }
  // Moodle keeps an activity's mark as a separate gradebook item with the same module id.
  const twinId = itemId.startsWith("assessment:") ? `grade:${itemId.slice(11)}` : itemId.startsWith("grade:") ? `assessment:${itemId.slice(6)}` : null;
  const twin = twinId
    ? await runtime.db
        .prepare("SELECT i.item_id, i.kind, i.title, i.url, f.type, f.data_json FROM items i LEFT JOIN facets f ON f.source = i.source AND f.item_id = i.item_id WHERE i.source = ? AND i.item_id = ?")
        .bind(source, twinId)
        .all<{ item_id: string; kind: string; title: string; url: string | null; type: string | null; data_json: string | null }>()
    : null;
  const twinFacets: Record<string, Record<string, unknown>> = {};
  for (const facet of twin?.results ?? []) {
    if (!facet.type || !facet.data_json) continue;
    try {
      twinFacets[facet.type] = JSON.parse(facet.data_json) as Record<string, unknown>;
    } catch {
      // As above.
    }
  }
  const grade = (facets.grade && facets.grade.grade ? facets.grade : null) ?? (twinFacets.grade && twinFacets.grade.grade ? twinFacets.grade : null);
  const changes = await runtime.db
    .prepare("SELECT seq, type, field, before_json, after_json, created_at FROM changes WHERE source = ? AND item_id IN (?, ?) ORDER BY seq DESC LIMIT 20")
    .bind(source, itemId, twinId ?? itemId)
    .all<{ seq: number; type: string; field: string | null; before_json: string | null; after_json: string | null; created_at: string }>();
  const parse = (raw: string | null): unknown => {
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  };
  const src = sourceMark(row.source);
  const target = itemHref({ source: row.source, itemId: row.item_id, url: row.url });
  const twinRow = twin?.results[0];
  return Response.json(
    {
      ok: true,
      demo: Boolean(runtime.demo),
      item: {
        source: row.source,
        sourceName: SOURCE_NAMES[row.source] ?? src?.name ?? row.source,
        itemId: row.item_id,
        kind: row.kind,
        title: row.title,
        course: row.course,
        timestamp: row.timestamp,
        body: row.body,
        archived: Boolean(row.archived_at),
        // Only a link out to the campus system; a demo item has none.
        externalUrl: target?.external ? target.href : null,
        dueAt: typeof facets.deadline?.dueAt === "string" ? facets.deadline.dueAt : null,
        submission: typeof facets.submission?.status === "string" ? facets.submission.status : null,
        grade: grade
          ? {
              grade: String(grade.grade),
              range: typeof grade.range === "string" ? grade.range : null,
              percentage: typeof grade.percentage === "string" ? grade.percentage : null,
              feedback: typeof grade.feedback === "string" ? grade.feedback : null,
            }
          : null,
        related: twinRow ? { itemId: twinRow.item_id, kind: twinRow.kind, title: twinRow.title, href: itemHref({ source: row.source, itemId: twinRow.item_id, url: twinRow.url })?.href ?? null } : null,
      },
      changes: changes.results.map((change) => ({ seq: change.seq, type: change.type, field: change.field, before: parse(change.before_json), after: parse(change.after_json), createdAt: change.created_at })),
    },
    noStore,
  );
}

export async function handlePanelConnectApi(runtime: PanelRuntime, url: URL): Promise<Response> {
  const [csrf, hooks, dreams] = await Promise.all([
    computeCsrfToken(runtime.adminToken),
    new AgentHooks(runtime.db, runtime.adminToken).list().catch((): HookSummary[] => []),
    runtime.demo ? null : dreamsView(runtime.db, runtime.now ? runtime.now() : new Date(), runtime.timezone).catch(() => null),
  ]);
  return Response.json(
    {
      ok: true,
      csrf,
      doorUrl: runtime.doorUrl,
      bearerToken: runtime.bearerToken,
      bearerLabel: runtime.bearerLabel,
      hosted: runtime.hosted,
      demo: Boolean(runtime.demo),
      demoExpiresAt: runtime.demoExpiresAt ?? null,
      origin: url.origin,
      hooks,
      dreams,
      grants: runtime.grants.map((g) => ({
        id: g.id,
        clientId: g.clientId,
        createdAt: g.createdAt ?? null,
        expiresAt: g.expiresAt ?? null,
        scope: g.scope ?? [],
        clientName: (g.metadata as { clientName?: string } | undefined)?.clientName ?? null,
      })),
    },
    { headers: { "cache-control": "no-store" } },
  );
}

export async function handlePanelMemoryHistoryApi(runtime: PanelRuntime, id: string): Promise<Response> {
  const store = runtime.memory as Partial<MemoryItemStore>;
  if (typeof store.history !== "function" || !/^m_[0-9a-f]{8}$/.test(id)) {
    return Response.json({ ok: false, error: "Invalid entry id." }, { status: 400, headers: { "cache-control": "no-store" } });
  }
  const history: MemoryHistoryEntry[] = await store.history(id).catch(() => []);
  return Response.json({ ok: true, id, history }, { headers: { "cache-control": "private, no-store" } });
}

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

async function loadSpaTemplateParts(
  assets: Fetcher,
  url: URL,
  normalized: string,
): Promise<[string, string] | null> {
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

export async function tryServePanelSpaCached(
  assets: Fetcher,
  db: D1Database,
  url: URL,
  scope: BootstrapCacheScope,
): Promise<Response | null> {
  if (!canCacheAcrossRequests(db)) return null;
  const started = performance.now();
  const minute = Math.floor(Date.now() / 60_000);
  const cachedEpoch = getBootstrapEpoch(db);
  const hit = getCachedBootstrap(db, bootstrapCacheKey(url, scope), cachedEpoch, minute);
  if (!hit) return null;
  const normalized = url.pathname.replace(/\/+$/, "") || "/panel";
  const parts = await loadSpaTemplateParts(assets, url, normalized);
  if (!parts) return null;
  // Re-check epoch after awaiting the HTML template asset: if a mutation happened in-flight,
  // abort the warm path so the caller builds a fresh runtime + bootstrap instead of serving stale data.
  if (getBootstrapEpoch(db) !== cachedEpoch) return null;
  const durMs = performance.now() - started;
  const bootTag = `<script id="__unicorn_boot" type="application/json">${escapeJsonForScript(hit.json)}</script>`;
  const html = `${parts[0]}${bootTag}${parts[1]}`;
  return new Response(html, {
    status: 200,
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
      "server-timing": `bootstrap;dur=${durMs.toFixed(1)};desc="hit"`,
    },
  });
}

/**
 * Serves the Next.js + StyleX static-exported App Router page from Cloudflare Workers
 * Static Assets with the full workspace bootstrap embedded in <script id="__unicorn_boot"
 * type="application/json"> before async JS chunks so frame 0 renders with zero API waterfall.
 */
export async function servePanelSpa(assets: Fetcher, runtime: PanelRuntime, url: URL, request?: Request): Promise<Response | null> {
  const normalized = url.pathname.replace(/\/+$/, "") || "/panel";
  // Serve Next.js static-exported RSC segment payloads (.txt) directly with zero D1 hit.
  if (normalized.endsWith(".txt")) {
    const assetHeaders = new Headers();
    const inm = request?.headers.get("if-none-match");
    if (inm) assetHeaders.set("if-none-match", inm);
    const ae = request?.headers.get("accept-encoding");
    if (ae) assetHeaders.set("accept-encoding", ae);
    const rscRes = await assets.fetch(new Request(url, { method: "GET", headers: assetHeaders }));
    return rscRes.ok || rscRes.status === 304 ? rscRes : null;
  }
  // Redirect dynamic legacy paths (/panel/units/FIT2004, /panel/ed/123) to query-based Next.js static routes.
  const unitMatch = normalized.match(/^\/panel\/units\/([A-Za-z0-9._-]{2,24})$/);
  if (unitMatch) {
    const dest = new URL("/panel/units/", url);
    dest.searchParams.set("code", decodeURIComponent(unitMatch[1]));
    return Response.redirect(dest.toString(), 302);
  }
  const edMatch = normalized.match(/^\/panel\/ed\/(\d{1,12})$/);
  if (edMatch) {
    const dest = new URL("/panel/ed/", url);
    dest.searchParams.set("id", edMatch[1]);
    return Response.redirect(dest.toString(), 302);
  }

  const [parts, initialBoot] = await Promise.all([
    loadSpaTemplateParts(assets, url, normalized),
    getBootstrapJson(runtime, url),
  ]);
  if (!parts) return null;

  let boot = initialBoot;
  // If a cached bootstrap hit raced a mutation while awaiting the HTML template asset,
  // recompute fresh bootstrap data without caching under the newer epoch.
  if (boot.cacheHit && canCacheAcrossRequests(runtime.db) && getBootstrapEpoch(runtime.db) !== boot.epoch) {
    const recomputeStart = performance.now();
    const freshData = await buildPanelBootstrap(runtime, url);
    const freshJson = JSON.stringify(freshData);
    boot = {
      json: freshJson,
      etag: weakEtag(freshJson),
      cacheHit: false,
      durMs: boot.durMs + (performance.now() - recomputeStart),
      epoch: getBootstrapEpoch(runtime.db),
    };
  }

  const bootTag = `<script id="__unicorn_boot" type="application/json">${escapeJsonForScript(boot.json)}</script>`;
  const html = `${parts[0]}${bootTag}${parts[1]}`;
  return new Response(html, {
    status: 200,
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
      "server-timing": `bootstrap;dur=${boot.durMs.toFixed(1)};desc="${boot.cacheHit ? "hit" : "miss"}"`,
    },
  });
}
