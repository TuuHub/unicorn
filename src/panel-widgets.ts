// State behind the Overview's small widgets: the Notes pad and when the semester's week 1 starts.
//
// One JSON row in `settings` (key "overview_widgets"), next to the board layout. Notes are the
// student's own scratchpad: kept as typed, never shown to an agent. The term start is what the
// student set; when they have not, it is read off Moodle, whose units carry a start date.

import { bumpDataEpoch } from "./db-cache";
import { normalizeCourseCode, parseTerm, termOrder } from "./kernel/courses";
import { type InferredTerm, inferTermFromClasses, type TimetableState } from "./timetable";

export const NOTES_LIMIT = 4000;
export const DEFAULT_TEACHING_WEEKS = 12;
export const DEFAULT_SWOT_WEEKS = 1;
export const DEFAULT_EXAM_WEEKS = 3;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface TermBreak {
  /** The break starts after this teaching week. */
  after: number;
  weeks: number;
}

/** What the student set. Null means "work it out": from the timetable, then Moodle, then defaults. */
export interface TermSettings {
  /** Monday of week 1 as YYYY-MM-DD. */
  start: string | null;
  weeks: number | null;
  breaks: TermBreak[] | null;
  swotWeeks: number | null;
  examWeeks: number | null;
}

/** Per-widget display options ("hour12", "seconds"…), small and flat: the panel owns their meaning. */
export type WidgetPrefs = Record<string, Record<string, string | number | boolean>>;

export interface WidgetState {
  notes: string;
  notesUpdatedAt: string | null;
  term: TermSettings;
  prefs: WidgetPrefs;
}

export interface TermView {
  start: string | null;
  /** Who said when week 1 starts. */
  source: "you" | "timetable" | "moodle" | null;
  weeks: number;
  breaks: TermBreak[];
  swotWeeks: number;
  examWeeks: number;
  /** Which of the above the student set themselves; the rest are worked out. */
  set: { start: boolean; weeks: boolean; breaks: boolean; swotWeeks: boolean; examWeeks: boolean };
  /** "S2 2026", when the units say. */
  name: string | null;
}

const NO_TERM: TermSettings = { start: null, weeks: null, breaks: null, swotWeeks: null, examWeeks: null };

export const EMPTY_WIDGETS: WidgetState = { notes: "", notesUpdatedAt: null, term: NO_TERM, prefs: {} };

const PREF_KEY = /^[a-z][a-zA-Z0-9]{0,31}$/;

/** Keeps one widget's options: at most 16 keys of short strings, finite numbers or booleans. */
export function cleanPrefs(value: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, v] of Object.entries(value as Record<string, unknown>).slice(0, 16)) {
    if (!PREF_KEY.test(key)) continue;
    if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) out[key] = v;
    else if (typeof v === "string" && v.length <= 40) out[key] = v;
  }
  return out;
}

function parsePrefs(value: unknown): WidgetPrefs {
  const out: WidgetPrefs = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [id, prefs] of Object.entries(value as Record<string, unknown>).slice(0, 32)) {
    if (!PREF_KEY.test(id)) continue;
    const clean = cleanPrefs(prefs);
    if (Object.keys(clean).length) out[id] = clean;
  }
  return out;
}

function validDate(value: unknown): string | null {
  if (typeof value !== "string" || !DATE_RE.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? value : null;
}

function intIn(value: unknown, min: number, max: number): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

/** At most two breaks of one or two weeks, inside the teaching weeks, one per week, in order. */
export function cleanBreaks(value: unknown, weeks: number): TermBreak[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<number>();
  const out: TermBreak[] = [];
  for (const raw of value) {
    const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const after = intIn(b.after, 1, weeks - 1);
    const length = intIn(b.weeks, 1, 2);
    if (after === null || length === null || seen.has(after)) continue;
    seen.add(after);
    out.push({ after, weeks: length });
  }
  return out.sort((a, b) => a.after - b.after).slice(0, 2);
}

/** Keeps what is valid; anything else falls back to empty. */
export function parseWidgetState(value: unknown): WidgetState {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const term = (raw.term && typeof raw.term === "object" ? raw.term : {}) as Record<string, unknown>;
  let weeks = intIn(term.weeks, 1, 26);
  let breaks: TermBreak[] | null = Array.isArray(term.breaks) ? cleanBreaks(term.breaks, weeks ?? 26) : null;
  if ("breakAfter" in term) {
    // The first version always stored 12 weeks and one optional one-week break.
    if (weeks === DEFAULT_TEACHING_WEEKS) weeks = null;
    const after = intIn(term.breakAfter, 1, 25);
    breaks = after === null ? null : [{ after, weeks: 1 }];
  }
  return {
    notes: typeof raw.notes === "string" ? raw.notes.slice(0, NOTES_LIMIT) : "",
    notesUpdatedAt: typeof raw.notesUpdatedAt === "string" ? raw.notesUpdatedAt : null,
    term: { start: validDate(term.start), weeks, breaks, swotWeeks: intIn(term.swotWeeks, 0, 3), examWeeks: intIn(term.examWeeks, 0, 4) },
    prefs: parsePrefs(raw.prefs),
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

export async function saveWidgetState(db: D1Database, state: WidgetState, now: Date): Promise<void> {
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

export function termView(state: WidgetState, moodleStart: string | null, timetable: InferredTerm | null, name: string | null): TermView {
  const t = state.term;
  const start = t.start ?? timetable?.start ?? moodleStart;
  const weeks = t.weeks ?? timetable?.weeks ?? DEFAULT_TEACHING_WEEKS;
  return {
    start,
    source: t.start ? "you" : timetable ? "timetable" : moodleStart ? "moodle" : null,
    weeks,
    breaks: cleanBreaks(t.breaks ?? timetable?.breaks ?? [], weeks),
    swotWeeks: t.swotWeeks ?? DEFAULT_SWOT_WEEKS,
    examWeeks: t.examWeeks ?? DEFAULT_EXAM_WEEKS,
    set: { start: t.start !== null, weeks: t.weeks !== null, breaks: t.breaks !== null, swotWeeks: t.swotWeeks !== null, examWeeks: t.examWeeks !== null },
    name,
  };
}

/** The term the Overview shows: what the student set, else the timetable, else Moodle. */
export async function resolveTerm(
  db: D1Database,
  state: WidgetState,
  timetable: TimetableState | null,
  zone: string,
  now: Date,
  name: string | null,
): Promise<TermView> {
  const fromTimetable = timetable ? inferTermFromClasses(timetable.classes, zone, localDay(now.toISOString(), zone)) : null;
  const moodle = state.term.start || fromTimetable ? null : await inferTermStart(db, zone);
  return termView(state, moodle, fromTimetable, name);
}

/**
 * POST /panel/widgets. Each field present is changed and the rest kept: `notes`; `termStart`
 * (YYYY-MM-DD), `termWeeks`, `termBreaks` (JSON, [{after, weeks}]), `termSwot`, `termExams`.
 * An empty value goes back to working that one out; `termReset=1` does it for all of them.
 */
export async function handleWidgetsPost(
  db: D1Database,
  form: FormData,
  now: Date,
  term: (state: WidgetState) => Promise<TermView>,
): Promise<Response> {
  const state = await loadWidgetState(db);
  const next: WidgetState = { notes: state.notes, notesUpdatedAt: state.notesUpdatedAt, term: { ...state.term }, prefs: { ...state.prefs } };
  const bad = (error: string) => Response.json({ ok: false, error }, { status: 400, headers: { "cache-control": "no-store" } });
  const field = (name: string) => (form.has(name) ? String(form.get(name) ?? "").trim() : undefined);

  if (form.has("notes")) {
    const notes = String(form.get("notes") ?? "");
    if (notes.length > NOTES_LIMIT) return bad(`Notes are limited to ${NOTES_LIMIT} characters.`);
    next.notes = notes;
    next.notesUpdatedAt = now.toISOString();
  }
  if (form.get("termReset")) next.term = NO_TERM;

  // One widget's options at a time, so two widgets saved at once do not overwrite each other.
  const prefsFor = field("prefsFor");
  if (prefsFor !== undefined) {
    if (!PREF_KEY.test(prefsFor)) return bad("Unknown widget.");
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(form.get("prefs") ?? "{}"));
    } catch {
      return bad("Those options don't make sense.");
    }
    const clean = cleanPrefs(parsed);
    if (Object.keys(clean).length) next.prefs[prefsFor] = clean;
    else delete next.prefs[prefsFor];
  }

  const start = field("termStart");
  if (start !== undefined) {
    if (start === "") next.term.start = null;
    else {
      const date = validDate(start);
      if (!date) return bad("Pick the date week 1 starts.");
      next.term.start = mondayOf(date);
    }
  }
  const weeks = field("termWeeks");
  if (weeks !== undefined) {
    next.term.weeks = weeks === "" ? null : intIn(weeks, 1, 26);
    if (weeks !== "" && next.term.weeks === null) return bad("Teaching weeks go from 1 to 26.");
  }
  const breaks = field("termBreaks");
  if (breaks !== undefined) {
    if (breaks === "") next.term.breaks = null;
    else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(breaks);
      } catch {
        return bad("Those breaks don't make sense.");
      }
      next.term.breaks = cleanBreaks(parsed, next.term.weeks ?? 26);
    }
  } else if (next.term.breaks && next.term.weeks) {
    next.term.breaks = cleanBreaks(next.term.breaks, next.term.weeks);
  }
  const swot = field("termSwot");
  if (swot !== undefined) next.term.swotWeeks = swot === "" ? null : intIn(swot, 0, 3);
  const exams = field("termExams");
  if (exams !== undefined) next.term.examWeeks = exams === "" ? null : intIn(exams, 0, 4);

  await saveWidgetState(db, next, now);
  return Response.json(
    { ok: true, widgets: { notes: next.notes, notesUpdatedAt: next.notesUpdatedAt, term: await term(next), prefs: next.prefs } },
    { headers: { "cache-control": "no-store" } },
  );
}
