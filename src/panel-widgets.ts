// State behind the Overview's small widgets: the Notes pad and when the semester's week 1 starts.
//
// One JSON row in `settings` (key "overview_widgets"), next to the board layout. Notes are the
// student's own scratchpad: kept as typed, never shown to an agent. The term start is what the
// student set; when they have not, it is read off Moodle, whose units carry a start date.

import { bumpDataEpoch } from "./db-cache";
import { normalizeCourseCode, parseTerm, termOrder } from "./kernel/courses";

export const NOTES_LIMIT = 4000;
export const DEFAULT_TEACHING_WEEKS = 12;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface WidgetState {
  notes: string;
  notesUpdatedAt: string | null;
  term: {
    /** Monday of week 1 as YYYY-MM-DD, when the student set it. */
    start: string | null;
    weeks: number;
    /** A one-week mid-semester break after this teaching week; null when there is none. */
    breakAfter: number | null;
  };
}

export interface TermView {
  start: string | null;
  /** Who said when week 1 starts. */
  source: "you" | "moodle" | null;
  weeks: number;
  breakAfter: number | null;
  /** "S2 2026", when the units say. */
  name: string | null;
}

export const EMPTY_WIDGETS: WidgetState = {
  notes: "",
  notesUpdatedAt: null,
  term: { start: null, weeks: DEFAULT_TEACHING_WEEKS, breakAfter: null },
};

function validDate(value: unknown): string | null {
  if (typeof value !== "string" || !DATE_RE.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? value : null;
}

function clampWeeks(value: unknown): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= 1 && n <= 26 ? n : DEFAULT_TEACHING_WEEKS;
}

function clampBreak(value: unknown, weeks: number): number | null {
  if (value === null || value === undefined || value === "" || value === "none") return null;
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= 1 && n < weeks ? n : null;
}

/** Keeps what is valid; anything else falls back to empty. */
export function parseWidgetState(value: unknown): WidgetState {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const term = (raw.term && typeof raw.term === "object" ? raw.term : {}) as Record<string, unknown>;
  const weeks = clampWeeks(term.weeks);
  return {
    notes: typeof raw.notes === "string" ? raw.notes.slice(0, NOTES_LIMIT) : "",
    notesUpdatedAt: typeof raw.notesUpdatedAt === "string" ? raw.notesUpdatedAt : null,
    term: { start: validDate(term.start), weeks, breakAfter: clampBreak(term.breakAfter, weeks) },
  };
}

export async function loadWidgetState(db: D1Database): Promise<WidgetState> {
  try {
    const row = await db.prepare("SELECT value_json FROM settings WHERE key = 'overview_widgets'").first<{ value_json: string }>();
    return row ? parseWidgetState(JSON.parse(row.value_json)) : EMPTY_WIDGETS;
  } catch {
    return EMPTY_WIDGETS;
  }
}

async function saveWidgetState(db: D1Database, state: WidgetState, now: Date): Promise<void> {
  await db
    .prepare(
      `INSERT INTO settings (key, value_json, updated_at) VALUES ('overview_widgets', ?, ?)
       ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    )
    .bind(JSON.stringify(state), now.toISOString())
    .run();
  bumpDataEpoch(db);
}

/** The calendar day an instant falls on in `zone`, as YYYY-MM-DD. */
export function localDay(iso: string, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** The Monday of the week a YYYY-MM-DD day is in. */
export function mondayOf(day: string): string {
  const ms = Date.parse(`${day}T00:00:00Z`);
  const dow = (new Date(ms).getUTCDay() + 6) % 7;
  return new Date(ms - dow * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Week 1 as Moodle has it: the start date most of this term's Moodle units share, moved to that
 * week's Monday in the student's time zone. Null when no Moodle unit carries one.
 */
export async function inferTermStart(db: D1Database, zone: string): Promise<string | null> {
  try {
    const rows = await db
      .prepare(
        `SELECT i.timestamp AS ts, json_extract(f.data_json, '$.code') AS code, json_extract(f.data_json, '$.term') AS term, i.title AS title
         FROM items i
         JOIN facets f ON f.source = i.source AND f.item_id = i.item_id AND f.type = 'course-identity'
         WHERE i.archived_at IS NULL AND i.kind = 'course' AND i.source = 'campus-moodle'`,
      )
      .all<{ ts: string; code: string | null; term: string | null; title: string | null }>();
    const units = rows.results
      .filter((row) => row.ts && !row.ts.startsWith("1970") && normalizeCourseCode(String(row.code ?? "")))
      .map((row) => ({ ts: row.ts, term: parseTerm(row.term ?? "") ?? parseTerm(String(row.code ?? "")) ?? parseTerm(row.title ?? "") }));
    if (units.length === 0) return null;
    // Only this term's units: last semester's leftovers start months earlier.
    const terms = units.map((u) => u.term).filter((t): t is string => Boolean(t));
    const latest = terms.length ? terms.sort((a, b) => termOrder(a).localeCompare(termOrder(b))).at(-1)! : null;
    const current = latest ? units.filter((u) => !u.term || u.term === latest) : units;
    const votes = new Map<string, number>();
    for (const unit of current) {
      const monday = mondayOf(localDay(unit.ts, zone));
      votes.set(monday, (votes.get(monday) ?? 0) + 1);
    }
    // Most units agree; on a tie the later Monday wins (an early one is usually an orientation week).
    return [...votes.entries()].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]![0];
  } catch {
    return null;
  }
}

export function termView(state: WidgetState, inferred: string | null, name: string | null): TermView {
  const start = state.term.start ?? inferred;
  return {
    start,
    source: state.term.start ? "you" : inferred ? "moodle" : null,
    weeks: state.term.weeks,
    breakAfter: state.term.breakAfter,
    name,
  };
}

/**
 * POST /panel/widgets. Each field present is changed and the rest kept: `notes`; `termStart`
 * (YYYY-MM-DD, or empty to go back to Moodle's date), `termWeeks`, `termBreak` (a week number
 * or "none").
 */
export async function handleWidgetsPost(db: D1Database, form: FormData, now: Date, zone: string, termName: () => Promise<string | null>): Promise<Response> {
  const state = await loadWidgetState(db);
  const next: WidgetState = { notes: state.notes, notesUpdatedAt: state.notesUpdatedAt, term: { ...state.term } };
  const bad = (error: string) => Response.json({ ok: false, error }, { status: 400, headers: { "cache-control": "no-store" } });

  if (form.has("notes")) {
    const notes = String(form.get("notes") ?? "");
    if (notes.length > NOTES_LIMIT) return bad(`Notes are limited to ${NOTES_LIMIT} characters.`);
    next.notes = notes;
    next.notesUpdatedAt = now.toISOString();
  }
  if (form.has("termStart")) {
    const raw = String(form.get("termStart") ?? "").trim();
    if (raw === "") next.term.start = null;
    else {
      const date = validDate(raw);
      if (!date) return bad("Pick the date week 1 starts.");
      next.term.start = mondayOf(date);
    }
  }
  if (form.has("termWeeks")) next.term.weeks = clampWeeks(form.get("termWeeks"));
  if (form.has("termBreak") || form.has("termWeeks")) {
    next.term.breakAfter = clampBreak(form.has("termBreak") ? form.get("termBreak") : next.term.breakAfter, next.term.weeks);
  }

  await saveWidgetState(db, next, now);
  const inferred = next.term.start ? null : await inferTermStart(db, zone);
  return Response.json(
    { ok: true, widgets: { notes: next.notes, notesUpdatedAt: next.notesUpdatedAt, term: termView(next, inferred, await termName()) } },
    { headers: { "cache-control": "no-store" } },
  );
}
