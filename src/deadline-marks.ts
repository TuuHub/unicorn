// A student's own word on a deadline the sources get wrong: "I've done this" when the LMS never
// records a hand-in (a quiz taken on paper, a lab marked in class), or "this isn't a real
// deadline" for an item with a date it doesn't need. Kept as one JSON row in `settings` so no
// schema change is needed, keyed by `source:itemId`. A sync never overwrites it.

import type { ActivityLog } from "./activity";
import { bumpDataEpoch, canCacheAcrossRequests, getTenantCache } from "./db-cache";
import { type DeadlineRule, detectDeadlineHabits, loadDeadlineRules, type MemoryCandidate, recordDeadlineAction, ruleMatches } from "./memory-candidates";

export type DeadlineMark = "done" | "ignored";
export type MarkedBy = DeadlineMark | "rule";

export interface DeadlineMarkEntry {
  mark: DeadlineMark;
  at: string;
}

export type DeadlineMarks = Record<string, DeadlineMarkEntry>;

const KEY = "deadline_marks";
// Old marks for items long past are dropped so the row cannot grow without bound.
const KEEP_DAYS = 180;

export function markKey(source: string, itemId: string): string {
  return `${source}:${itemId}`;
}

export async function loadDeadlineMarks(db: D1Database): Promise<DeadlineMarks> {
  try {
    const row = await db.prepare("SELECT value_json FROM settings WHERE key = ?").bind(KEY).first<{ value_json: string }>();
    if (!row) return {};
    const parsed = JSON.parse(row.value_json) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: DeadlineMarks = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = v as Partial<DeadlineMarkEntry> | null;
      if (entry && (entry.mark === "done" || entry.mark === "ignored") && typeof entry.at === "string") out[k] = { mark: entry.mark, at: entry.at };
    }
    return out;
  } catch {
    return {};
  }
}

export async function saveDeadlineMark(
  db: D1Database,
  source: string,
  itemId: string,
  mark: DeadlineMark | null,
  now: Date,
): Promise<DeadlineMarks> {
  const marks = await loadDeadlineMarks(db);
  const key = markKey(source, itemId);
  if (mark) marks[key] = { mark, at: now.toISOString() };
  else delete marks[key];
  const cutoff = now.getTime() - KEEP_DAYS * 86_400_000;
  for (const [k, v] of Object.entries(marks)) if (Date.parse(v.at) < cutoff) delete marks[k];
  await db
    .prepare(
      `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    )
    .bind(KEY, JSON.stringify(marks), now.toISOString())
    .run();
  bumpDataEpoch(db);
  return marks;
}

/**
 * Applies the student's marks: an ignored deadline leaves the list, a done one counts as handed in
 * (state "done") and keeps `markedBy` so the panel can offer to undo it. Then the habits they
 * accepted (ADR-0058): a lookalike of what they always hide is left out, and a lookalike of what
 * they always hand in elsewhere counts as done once its date has passed. A mark on the item
 * itself always wins over a habit.
 */
export function applyDeadlineMarks<T extends { source: string; itemId: string; state?: string | null; title?: string | null; course?: string | null; dueAt?: string | null }>(
  items: T[],
  marks: DeadlineMarks,
  rules: Array<{ kind: "deadline.hide" | "deadline.done"; rule: DeadlineRule }> = [],
  now: Date = new Date(),
): Array<T & { markedBy?: MarkedBy }> {
  if (Object.keys(marks).length === 0 && rules.length === 0) return items;
  const out: Array<T & { markedBy?: MarkedBy }> = [];
  const nowIso = now.toISOString();
  for (const item of items) {
    const entry = marks[markKey(item.source, item.itemId)];
    if (entry) {
      if (entry.mark === "done") out.push({ ...item, state: "done", markedBy: "done" });
      continue;
    }
    const habit = rules.find((r) => ruleMatches(r.rule, item));
    if (habit?.kind === "deadline.hide") continue;
    if (habit?.kind === "deadline.done" && item.dueAt && item.dueAt <= nowIso && !isFinished(item.state)) {
      out.push({ ...item, state: "done", markedBy: "rule" });
      continue;
    }
    out.push(item);
  }
  return out;
}

export type HiddenBy = "you" | "habit";

/**
 * The same marks and habits, keeping what they hide: the panel lists it under "Hidden" so a
 * deadline the student (or a habit they kept) took out can always be seen and brought back.
 */
export function partitionDeadlines<T extends { source: string; itemId: string; state?: string | null; title?: string | null; course?: string | null; dueAt?: string | null }>(
  items: T[],
  marks: DeadlineMarks,
  rules: Array<{ kind: "deadline.hide" | "deadline.done"; rule: DeadlineRule }> = [],
  now: Date = new Date(),
): { shown: Array<T & { markedBy?: MarkedBy }>; hidden: Array<T & { hiddenBy: HiddenBy }> } {
  const shown = applyDeadlineMarks(items, marks, rules, now);
  const kept = new Set(shown.map((item) => markKey(item.source, item.itemId)));
  const hidden = items
    .filter((item) => !kept.has(markKey(item.source, item.itemId)))
    .map((item) => ({ ...item, hiddenBy: (marks[markKey(item.source, item.itemId)]?.mark === "ignored" ? "you" : "habit") as HiddenBy }));
  return { shown, hidden };
}

/**
 * Loads the student's deadline marks and accepted deadline habits, reusing the per-tenant epoch
 * cache on single-process local SQLite handles until the next data mutation.
 */
export async function loadDeadlineSay(
  db: D1Database,
): Promise<{ marks: DeadlineMarks; rules: Awaited<ReturnType<typeof loadDeadlineRules>> }> {
  const cache = canCacheAcrossRequests(db) ? getTenantCache(db) : undefined;
  if (cache?.deadlineSay && cache.deadlineSay.epoch === cache.dataEpoch) {
    return {
      marks: cache.deadlineSay.marks as DeadlineMarks,
      rules: cache.deadlineSay.rules as Awaited<ReturnType<typeof loadDeadlineRules>>,
    };
  }
  const startEpoch = cache?.dataEpoch ?? 0;
  const [marks, rules] = await Promise.all([loadDeadlineMarks(db), loadDeadlineRules(db)]);
  if (cache && cache.dataEpoch === startEpoch) cache.deadlineSay = { epoch: startEpoch, marks, rules };
  return { marks, rules };
}

/**
 * Deadlines as the student has said they are, for every reader: the panel, the tools agents call
 * and the reminders. One function so the three can never disagree about what is due.
 */
export async function studentDeadlines<T extends { source: string; itemId: string; state?: string | null; title?: string | null; course?: string | null; dueAt?: string | null }>(
  db: D1Database,
  items: T[],
  now: Date = new Date(),
): Promise<{ shown: Array<T & { markedBy?: MarkedBy }>; hidden: Array<T & { hiddenBy: HiddenBy }> }> {
  const { marks, rules } = await loadDeadlineSay(db);
  return partitionDeadlines(items, marks, rules, now);
}

function isFinished(state: string | null | undefined): boolean {
  if (!state) return false;
  return /^(done|submitted|submitted_for_grading|graded|marked|complete|completed|finished)$/.test(state.trim().toLowerCase().replace(/[\s-]+/g, "_"));
}

export async function handleDeadlineMarkPost(db: D1Database, form: FormData, now: Date, activity?: ActivityLog): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  const source = String(form.get("source") ?? "");
  const itemId = String(form.get("itemId") ?? "");
  const raw = String(form.get("mark") ?? "");
  const mark: DeadlineMark | null = raw === "done" || raw === "ignored" ? raw : raw === "clear" ? null : (undefined as never);
  if (!source || !itemId || source.length > 64 || itemId.length > 256 || mark === undefined) {
    return Response.json({ ok: false, reason: "invalid" }, { status: 400, headers });
  }
  await saveDeadlineMark(db, source, itemId, mark, now);
  // Every mark is kept as an action so a repeated one can become a habit to suggest.
  let suggestions: MemoryCandidate[] = [];
  if (activity) {
    await recordDeadlineAction(db, activity, source, itemId, mark ?? "clear");
    suggestions = await detectDeadlineHabits(db, now).catch(() => []);
  }
  return Response.json({ ok: true, source, itemId, mark: mark ?? "clear", suggestions }, { headers });
}
