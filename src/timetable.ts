// The student's class timetable, imported from an iCalendar feed (Allocate+'s "Subscribe to your
// timetable" link) or an .ics file, and kept as one JSON row in `settings` (key "timetable").
//
// A feed link carries a private token, so it is stored but never sent back to the panel: the
// panel sees only its host. A linked feed is fetched again by the hourly cycle twice a day.

import { bumpDataEpoch } from "./db-cache";

const DAY = 86_400_000;
const MAX_BYTES = 2_000_000;
const MAX_CLASSES = 1500;
const REFRESH_MS = 12 * 3_600_000;
const FETCH_TIMEOUT_MS = 15_000;

export interface TimetableClass {
  id: string;
  title: string;
  /** Unit code in the title, e.g. FIT2004. */
  unit: string | null;
  /** Lecture, Workshop, Tutorial, Lab, Applied… when the title says. */
  kind: string | null;
  start: string;
  end: string;
  location: string | null;
}

export type TimetableSource = { kind: "url"; url: string } | { kind: "file"; name: string } | { kind: "demo" };

export interface TimetableState {
  source: TimetableSource;
  importedAt: string;
  classes: TimetableClass[];
}

/** What the panel gets: the classes near now and where they came from, never the feed's token. */
export interface TimetableView {
  source: { kind: "url" | "file" | "demo"; label: string };
  importedAt: string;
  classes: TimetableClass[];
}

// --- iCalendar --------------------------------------------------------------------------------

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

function unfold(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
}

function parseLine(line: string): Prop | null {
  // NAME;PARAM=VALUE;PARAM="VAL:UE":value — the first colon outside quotes ends the parameters.
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ":" && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon < 0) return null;
  const [rawName, ...rawParams] = line.slice(0, colon).split(";");
  const params: Record<string, string> = {};
  for (const p of rawParams) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: rawName!.toUpperCase(), params, value: line.slice(colon + 1) };
}

function unescapeText(value: string): string {
  return value.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1").trim();
}

/** The UTC offset of `zone` at an instant, in minutes. */
function offsetMinutes(ms: number, zone: string): number {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(ms));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
    return Math.round((asUtc - ms) / 60_000);
  } catch {
    return 0;
  }
}

/** Wall-clock time in `zone` to a UTC instant (two passes settle a DST edge). */
export function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, zone: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let ms = guess - offsetMinutes(guess, zone) * 60_000;
  ms = guess - offsetMinutes(ms, zone) * 60_000;
  return ms;
}

function parseDate(prop: Prop | undefined, fallbackZone: string): number | null {
  if (!prop) return null;
  const m = prop.value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h = "0", mi = "0", s = "0", z] = m;
  if (z) return Date.UTC(+y!, +mo! - 1, +d!, +h, +mi, +s);
  return zonedToUtc(+y!, +mo!, +d!, +h, +mi, +s, prop.params.TZID || fallbackZone);
}

interface RawEvent {
  uid: string;
  summary: string;
  location: string | null;
  start: number;
  end: number;
  rrule: Record<string, string> | null;
  exdates: Set<number>;
  recurrenceId: number | null;
  cancelled: boolean;
}

const BYDAY: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/** Each occurrence of a weekly or daily rule, inside [from, to). */
function expand(ev: RawEvent, from: number, to: number, zone: string): Array<{ start: number; end: number }> {
  const length = ev.end - ev.start;
  if (!ev.rrule) return ev.start < to && ev.end > from ? [{ start: ev.start, end: ev.end }] : [];
  const freq = ev.rrule.FREQ;
  if (freq !== "WEEKLY" && freq !== "DAILY") return ev.start < to && ev.end > from ? [{ start: ev.start, end: ev.end }] : [];
  const interval = Math.max(1, Number(ev.rrule.INTERVAL) || 1);
  const count = ev.rrule.COUNT ? Number(ev.rrule.COUNT) : Infinity;
  const until = ev.rrule.UNTIL ? (parseDate({ name: "UNTIL", params: {}, value: ev.rrule.UNTIL }, zone) ?? Infinity) : Infinity;
  // Walk in the event's wall-clock time so a class stays at 9:00 across a DST change.
  const offset = offsetMinutes(ev.start, zone) * 60_000;
  const local = new Date(ev.start + offset);
  const h = local.getUTCHours();
  const mi = local.getUTCMinutes();
  const baseDay = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const days =
    freq === "WEEKLY" && ev.rrule.BYDAY
      ? ev.rrule.BYDAY.split(",")
          .map((d) => BYDAY[d.replace(/^[+-]?\d+/, "").trim()])
          .filter((d): d is number => d !== undefined)
      : [new Date(baseDay).getUTCDay()];
  const out: Array<{ start: number; end: number }> = [];
  let made = 0;
  const weekStart = baseDay - new Date(baseDay).getUTCDay() * DAY;
  for (let step = 0; step < 800 && made < count; step++) {
    const candidates =
      freq === "DAILY" ? [baseDay + step * interval * DAY] : days.map((d) => weekStart + step * interval * 7 * DAY + d * DAY).sort((a, b) => a - b);
    for (const dayMs of candidates) {
      if (dayMs < baseDay) continue;
      const day = new Date(dayMs);
      const start = zonedToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, mi, 0, zone);
      if (start > until || made >= count) return out;
      made++;
      if (ev.exdates.has(start)) continue;
      if (start >= to) return out;
      if (start + length > from) out.push({ start, end: start + length });
    }
  }
  return out;
}

const KINDS: Array<[RegExp, string]> = [
  [/\blec(ture)?s?\b|\bLE\d/i, "Lecture"],
  [/\bwork ?shops?\b|\bWS\d|\bWK\d/i, "Workshop"],
  [/\btut(orial)?s?\b|\bTU\d/i, "Tutorial"],
  [/\blab(oratory|oratories|s)?\b|\bLA\d/i, "Lab"],
  [/\bapplied\b|\bAP\d/i, "Applied"],
  [/\bseminars?\b|\bSE\d/i, "Seminar"],
  [/\bstudio\b/i, "Studio"],
  [/\bprac(tical)?s?\b|\bPR\d/i, "Practical"],
  [/\bPASS\b/, "PASS"],
];

function kindOf(text: string): string | null {
  const flat = text.replace(/[_-]/g, " ");
  return KINDS.find(([re]) => re.test(flat))?.[1] ?? null;
}

/**
 * Classes in an iCalendar text between `from` and `to`, sorted by start. Recurring events are
 * expanded; moved and cancelled occurrences (RECURRENCE-ID, EXDATE, STATUS:CANCELLED) are honoured.
 */
export function parseIcs(text: string, zone: string, from: number, to: number): TimetableClass[] {
  const lines = unfold(text);
  const events: RawEvent[] = [];
  let cur: Prop[] | null = null;
  let depth = 0;
  for (const line of lines) {
    if (/^BEGIN:VEVENT$/i.test(line.trim())) {
      cur = [];
      depth = 0;
      continue;
    }
    if (!cur) continue;
    if (/^BEGIN:/i.test(line)) depth++;
    else if (/^END:VEVENT$/i.test(line.trim()) && depth === 0) {
      const get = (name: string) => cur!.find((p) => p.name === name);
      const start = parseDate(get("DTSTART"), zone);
      if (start !== null) {
        const endProp = parseDate(get("DTEND"), zone);
        const duration = get("DURATION")?.value.match(/^P(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/);
        const end = endProp ?? (duration ? start + (Number(duration[1] ?? 0) * 60 + Number(duration[2] ?? 0)) * 60_000 : start + 3_600_000);
        const rruleProp = get("RRULE");
        const exdates = new Set<number>();
        for (const p of cur.filter((x) => x.name === "EXDATE")) {
          for (const v of p.value.split(",")) {
            const ms = parseDate({ ...p, value: v.trim() }, zone);
            if (ms !== null) exdates.add(ms);
          }
        }
        events.push({
          uid: get("UID")?.value ?? `${start}`,
          summary: unescapeText(get("SUMMARY")?.value ?? "Class"),
          location: get("LOCATION") ? unescapeText(get("LOCATION")!.value) || null : null,
          start,
          end: Math.max(end, start),
          rrule: rruleProp ? Object.fromEntries(rruleProp.value.split(";").map((kv) => kv.split("=") as [string, string])) : null,
          exdates,
          recurrenceId: parseDate(get("RECURRENCE-ID"), zone),
          cancelled: /^CANCELLED$/i.test(get("STATUS")?.value ?? ""),
        });
      }
      cur = null;
      continue;
    } else if (/^END:/i.test(line)) depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      const prop = parseLine(line);
      if (prop) cur.push(prop);
    }
  }

  // An occurrence moved or cancelled on its own replaces the one its series would have made.
  const overrides = new Map<string, Set<number>>();
  for (const ev of events) {
    if (ev.recurrenceId === null) continue;
    const set = overrides.get(ev.uid) ?? new Set<number>();
    set.add(ev.recurrenceId);
    overrides.set(ev.uid, set);
  }
  const classes: TimetableClass[] = [];
  for (const ev of events) {
    if (ev.cancelled) continue;
    const skip = ev.recurrenceId === null ? overrides.get(ev.uid) : undefined;
    for (const occ of expand(ev, from, to, zone)) {
      if (skip?.has(occ.start)) continue;
      const unit = ev.summary.match(/(?<![A-Za-z])([A-Z]{3,4}\d{4})(?!\d)/)?.[1] ?? null;
      classes.push({
        id: `${ev.uid}:${occ.start}`,
        title: ev.summary,
        unit,
        kind: kindOf(ev.summary),
        start: new Date(occ.start).toISOString(),
        end: new Date(occ.end).toISOString(),
        location: ev.location,
      });
      if (classes.length >= MAX_CLASSES) break;
    }
  }
  return classes.sort((a, b) => a.start.localeCompare(b.start)).slice(0, MAX_CLASSES);
}

// --- inference --------------------------------------------------------------------------------

function localDay(ms: number, zone: string): string {
  return new Date(ms + offsetMinutes(ms, zone) * 60_000).toISOString().slice(0, 10);
}

function mondayMs(day: string): number {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY;
}

export interface InferredTerm {
  start: string;
  weeks: number;
  breaks: Array<{ after: number; weeks: number }>;
}

/**
 * The teaching weeks a timetable implies: the weeks that have weekday classes, around today.
 * Empty weeks between them are breaks. A gap of more than four weeks separates two semesters;
 * the one that holds today wins, else the next one, else the last.
 */
export function inferTermFromClasses(classes: TimetableClass[], zone: string, today: string): InferredTerm | null {
  const weeks = new Set<number>();
  for (const c of classes) {
    const day = localDay(Date.parse(c.start), zone);
    const dow = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
    if (dow < 5) weeks.add(mondayMs(day));
  }
  const sorted = [...weeks].sort((a, b) => a - b);
  if (sorted.length < 3) return null;
  const clusters: number[][] = [];
  for (const w of sorted) {
    const last = clusters.at(-1);
    if (last && (w - last.at(-1)!) / (7 * DAY) <= 5) last.push(w);
    else clusters.push([w]);
  }
  const now = mondayMs(today);
  const pick =
    clusters.find((c) => c[0]! <= now && now <= c.at(-1)! + 7 * DAY * 6) ?? clusters.find((c) => c[0]! > now) ?? clusters.at(-1)!;
  if (pick.length < 3) return null;
  const breaks: Array<{ after: number; weeks: number }> = [];
  for (let i = 1; i < pick.length; i++) {
    const gap = Math.round((pick[i]! - pick[i - 1]!) / (7 * DAY)) - 1;
    if (gap > 0) breaks.push({ after: i, weeks: gap });
  }
  return { start: new Date(pick[0]!).toISOString().slice(0, 10), weeks: pick.length, breaks: breaks.slice(0, 2) };
}

// --- storage ----------------------------------------------------------------------------------

export async function loadTimetable(db: D1Database): Promise<TimetableState | null> {
  try {
    const row = await db.prepare("SELECT value_json FROM settings WHERE key = 'timetable'").first<{ value_json: string }>();
    if (!row) return null;
    const parsed = JSON.parse(row.value_json) as TimetableState;
    return parsed && Array.isArray(parsed.classes) && parsed.source ? parsed : null;
  } catch {
    return null;
  }
}

export async function saveTimetable(db: D1Database, state: TimetableState | null, now: Date): Promise<void> {
  if (!state) await db.prepare("DELETE FROM settings WHERE key = 'timetable'").run();
  else
    await db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES ('timetable', ?, ?)
         ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .bind(JSON.stringify(state), now.toISOString())
      .run();
  bumpDataEpoch(db);
}

export function timetableView(state: TimetableState | null, now: Date): TimetableView | null {
  if (!state) return null;
  const from = now.getTime() - 120 * DAY;
  const to = now.getTime() + 200 * DAY;
  let label = "your file";
  if (state.source.kind === "url") {
    try {
      label = new URL(state.source.url).host;
    } catch {
      label = "a calendar link";
    }
  } else if (state.source.kind === "file") label = state.source.name;
  else label = "the demo";
  return {
    source: { kind: state.source.kind, label },
    importedAt: state.importedAt,
    classes: state.classes.filter((c) => Date.parse(c.end) >= from && Date.parse(c.start) <= to),
  };
}

export class TimetableError extends Error {}

/** A feed link as a fetchable https URL; webcal:// is the same feed. */
export function feedUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim().replace(/^webcals?:\/\//i, "https://"));
  } catch {
    throw new TimetableError("That doesn't look like a link. Copy the whole calendar link and paste it here.");
  }
  if (url.protocol !== "https:") throw new TimetableError("The calendar link has to start with https:// or webcal://.");
  return url;
}

export async function fetchFeed(url: URL, fetcher: typeof fetch = fetch): Promise<string> {
  let res: Response;
  try {
    res = await fetcher(url.toString(), { headers: { accept: "text/calendar, */*;q=0.5" }, redirect: "follow", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch {
    throw new TimetableError("Couldn't reach that link. Check it opens in your browser, then try again.");
  }
  if (!res.ok) throw new TimetableError(`The link answered with an error (${res.status}). It may have expired: copy a fresh one.`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new TimetableError("That calendar is too big to import.");
  return text;
}

function windowFor(now: Date): [number, number] {
  return [now.getTime() - 200 * DAY, now.getTime() + 300 * DAY];
}

export function importText(text: string, zone: string, now: Date): TimetableClass[] {
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new TimetableError("That isn't a calendar file. Use the .ics file or the calendar link your timetable gives you.");
  const [from, to] = windowFor(now);
  const classes = parseIcs(text, zone, from, to);
  if (classes.length === 0) throw new TimetableError("The calendar has no classes in it yet.");
  return classes;
}

/**
 * POST /panel/timetable: `url` (a feed link), `ics` with `name` (a file's text), `refresh=1`
 * (fetch the linked feed again) or `clear=1`.
 */
export async function handleTimetablePost(db: D1Database, form: FormData, now: Date, zone: string, fetcher: typeof fetch = fetch): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  try {
    let state: TimetableState | null;
    if (form.get("clear")) state = null;
    else if (form.has("url")) {
      const url = feedUrl(String(form.get("url") ?? ""));
      state = { source: { kind: "url", url: url.toString() }, importedAt: now.toISOString(), classes: importText(await fetchFeed(url, fetcher), zone, now) };
    } else if (form.has("ics")) {
      const text = String(form.get("ics") ?? "");
      if (text.length > MAX_BYTES) throw new TimetableError("That calendar is too big to import.");
      const name = String(form.get("name") ?? "timetable.ics").slice(0, 80) || "timetable.ics";
      state = { source: { kind: "file", name }, importedAt: now.toISOString(), classes: importText(text, zone, now) };
    } else if (form.get("refresh")) {
      const current = await loadTimetable(db);
      if (!current || current.source.kind !== "url") throw new TimetableError("Only a linked timetable can be refreshed. Import the file again instead.");
      state = { ...current, importedAt: now.toISOString(), classes: importText(await fetchFeed(new URL(current.source.url), fetcher), zone, now) };
    } else {
      throw new TimetableError("Nothing to import.");
    }
    await saveTimetable(db, state, now);
    return json({ ok: true, timetable: timetableView(state, now) });
  } catch (error) {
    if (error instanceof TimetableError) return json({ ok: false, error: error.message }, 400);
    throw error;
  }
}

/** For the hourly cycle: fetches a linked feed again when it is more than 12 hours old. Never throws. */
export async function refreshTimetableIfStale(db: D1Database, now: Date, zone: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const current = await loadTimetable(db);
    if (!current || current.source.kind !== "url") return false;
    if (now.getTime() - Date.parse(current.importedAt) < REFRESH_MS) return false;
    const classes = importText(await fetchFeed(new URL(current.source.url), fetcher), zone, now);
    await saveTimetable(db, { ...current, importedAt: now.toISOString(), classes }, now);
    return true;
  } catch {
    return false;
  }
}

export { localDay as timetableLocalDay };
