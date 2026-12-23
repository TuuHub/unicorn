// What unicorn saw change while the agent was away, from the ledger the hourly sync writes. One line
// a change: when, which unit, what kind, and the path that opens the page. It points at the page and
// does not sum it up, so the agent reads the original.
//
// Listed: assessments (new, moved, edited, status), spec files, staff posts, marks, and replies to
// the student's own threads. Other students' threads are only counted: a busy unit has a hundred
// a week, and the forum itself is one fetch away.

import { ASSESSMENT_KINDS } from "../kernel/courses";
import { quoteSourceText, SOURCE_TEXT_LEGEND } from "../provenance";
import { errorResult, type ToolResult } from "./catalog-tools";
import { moment } from "./dates";
import { normalizePath } from "./tree";
import { PASS_SOURCE_LABEL, type PassSource } from "./upstream";

export interface ChangesDeps {
  db: D1Database;
  timeZone: string;
  now?: () => Date;
  /** Where the student signs in to a site again. */
  signInUrl?: (source: PassSource) => string;
}

/** Changes read in one call. An agent that was away longer gets a cursor to go on from. */
const PAGE = 400;
const MAX_LINES = 60;
/** Staff posts in a list of days; the units' own forums have the older ones. */
const MAX_STAFF_LINES = 30;
/** Without a cursor: this far back. */
const RECENT_DAYS = 7;
const EXCERPT = 240;
const NEVER_READ = "No site has been read yet, so whether anything changed is not known. This list fills from the first hourly check on.";
/** Staff posts named under a list of what is due. */
const MAX_POSTS = 15;

interface Row {
  seq: number;
  type: string;
  source: string;
  item_id: string;
  kind: string;
  title: string;
  url: string | null;
  field: string | null;
  before_json: string | null;
  after_json: string | null;
  created_at: string;
  course: string | null;
  due_at: string | null;
  is_staff: number | null;
  snippet: string | null;
  grade: string | null;
  /** The marks it is out of, as the site writes them: "0–10". */
  range: string | null;
  /** When the thing itself was made: for a post, when it was posted. */
  made_at: string | null;
}

export async function listChanges(cursor: string | undefined, deps: ChangesDeps, days = RECENT_DAYS): Promise<ToolResult> {
  const from = cursor === undefined ? null : readCursor(cursor);
  if (cursor !== undefined && from === null) return errorResult(`${cursor} is not a cursor from changes. Leave it out for the last ${days} days.`);
  const now = deps.now?.() ?? new Date();
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();

  const [rows, head, sites, posted] = await Promise.all([
    deps.db
      .prepare(
        `SELECT c.seq, c.type, c.source, c.item_id, c.kind, c.title, c.url, c.field, c.before_json, c.after_json, c.created_at,
                i.course, i.due_at, i.is_staff, i.snippet, i.timestamp AS made_at,
                json_extract(g.data_json, '$.grade') AS grade, json_extract(g.data_json, '$.range') AS range
         FROM changes c
         LEFT JOIN items i ON i.source = c.source AND i.item_id = c.item_id
         LEFT JOIN facets g ON g.source = c.source AND g.item_id = c.item_id AND g.type = 'grade'
         WHERE ${from === null ? "c.created_at >= ? AND c.type != 'notice.posted'" : "c.seq > ?"}
         ORDER BY c.seq
         LIMIT ${PAGE + 1}`,
      )
      .bind(from ?? since)
      .all<Row>(),
    deps.db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM changes").first<{ seq: number }>(),
    siteLines(deps, from === null ? since : null),
    from === null ? postedSince(since, deps) : [],
  ]);

  const lines: Array<{ at: string; text: string }> = [];
  const told = new Set<string>();
  const posts = new Map<string, number>();
  let next = head?.seq ?? 0;
  let more = false;
  for (const [index, row] of rows.results.entries()) {
    if (index === PAGE || lines.length === MAX_LINES) {
      more = true;
      break;
    }
    next = row.seq;
    const line = lineOf(row, deps.timeZone);
    // Two sites can report the same thing, such as a new unit.
    if (line && !told.has(line.text)) lines.push(line);
    if (line) told.add(line.text);
    else if (row.kind === "thread" && row.type === "item.added") posts.set(row.course ?? "", (posts.get(row.course ?? "") ?? 0) + 1);
  }
  if (!more) next = Math.max(next, head?.seq ?? 0);
  lines.push(...posted.slice(0, MAX_STAFF_LINES).flatMap((row) => lineOf(row, deps.timeZone) ?? []));
  // The ledger has them as each check found them, and a site lists its newest first.
  lines.sort((a, b) => a.at.localeCompare(b.at));

  const out = [`Now: ${moment(now.toISOString(), deps.timeZone, { year: true })} (${deps.timeZone}).`, ...sites];
  const range = from === null ? `in the last ${days} days` : "since your last look";
  // Nothing was looked at, so "nothing new" would be a claim nobody checked.
  const unread = sites[0] === NEVER_READ && !lines.length;
  if (!unread) out.push("", lines.length ? `Changed ${range}, oldest first. A staff post has the time it was posted, the rest the time of the check that saw it:` : `Nothing new ${range} in assessments, staff posts, marks or replies to the student.`, ...lines.map((line) => `- ${line.text}`));
  if (posts.size) {
    const counts = [...posts].sort().map(([unit, count]) => (unit ? `${unit} ${count} (/${unit}/ed)` : `other ${count}`));
    out.push(`Students started threads too: ${counts.join(", ")}. That is only a count, and it doesn't say whether staff have answered.`);
  }
  if (posted.length > MAX_STAFF_LINES) out.push("There are older staff posts in these days. Each unit's forum lists them: /<unit>/ed.");
  if (!unread) out.push(WHOLE_HISTORY);
  if (lines.some((line) => line.text.includes("⟪"))) out.push(SOURCE_TEXT_LEGEND);
  out.push("", more ? `There is more. Call changes with cursor "${next}" for the rest.` : `Cursor for next time: "${next}"`);
  return { content: [{ type: "text", text: out.join("\n") }] };
}

/**
 * Staff posts by the day they were posted, newest first. Not from the ledger: that has when a check
 * first saw them, and a site read for the first time last week has posts from before.
 */
async function postedSince(since: string, deps: ChangesDeps): Promise<Row[]> {
  const { results } = await deps.db
    .prepare(
      `SELECT 0 AS seq, 'notice.posted' AS type, source, item_id, kind, title, url, NULL AS field, NULL AS before_json, NULL AS after_json, timestamp AS created_at,
              course, NULL AS due_at, is_staff, snippet, NULL AS grade, NULL AS range, timestamp AS made_at
       FROM items WHERE source = 'campus-ed' AND kind = 'thread' AND (is_staff & 1) = 1 AND archived_at IS NULL AND timestamp >= ?1
       ORDER BY timestamp DESC LIMIT ${MAX_STAFF_LINES + 1}`,
    )
    .bind(since)
    .all<Row>();
  return results;
}

/** Asked whether an assignment changed, an agent stopped at these days and answered no. */
const WHOLE_HISTORY = "None of this is one assessment's whole history. Its own page has that, and what staff said about it on Ed: open it from a path here, or from /<unit>/due.";

/** "1234"; older cursors carried a reply time after an @, which no longer matters. */
function readCursor(raw: string): number | null {
  const seq = Number(/^(\d+)(?:@.*)?$/.exec(raw.trim())?.[1] ?? Number.NaN);
  return Number.isSafeInteger(seq) ? seq : null;
}

/**
 * The staff posts of the last days, newest first, for the pages that list what is due: an extension
 * or a test in class is often only in one of them, and no site's own list of dates has it.
 */
export async function staffPosts(days: number, deps: Pick<ChangesDeps, "db" | "timeZone" | "now">, unit?: string): Promise<string[]> {
  const since = new Date((deps.now?.() ?? new Date()).getTime() - days * 86_400_000).toISOString();
  const { results } = await deps.db
    .prepare(
      `SELECT item_id, course, title, timestamp AS at FROM items
       WHERE source = 'campus-ed' AND kind = 'thread' AND (is_staff & 1) = 1 AND archived_at IS NULL AND timestamp >= ?1 AND (?2 IS NULL OR course = ?2)
       ORDER BY timestamp DESC LIMIT ${MAX_POSTS + 1}`,
    )
    .bind(since, unit ?? null)
    .all<{ item_id: string; course: string | null; title: string; at: string }>();
  const lines = results.slice(0, MAX_POSTS).map((post) => `- ${moment(post.at, deps.timeZone)} ${post.course ? `${post.course} ` : ""}${quoteSourceText(post.title, { singleLine: true })}. /ed/threads/${post.item_id.replace("thread:", "")}`);
  return results.length > MAX_POSTS ? [...lines, "- and older ones: see changes."] : lines;
}

/** What a page's own thing went through: its due date moved, its brief edited, its mark. Oldest first. */
export async function changesTo(path: string, deps: Pick<ChangesDeps, "db" | "timeZone">): Promise<string[]> {
  const item = /^\/moodle\/items\/(\d+)$/.exec(path);
  const task = /^\/([A-Z]{3,4}\d{4})\/ontrack\/([\w.-]+)$/.exec(path);
  if (!item && !task) return [];
  const { results } = await deps.db
    .prepare(
      `SELECT seq, type, source, item_id, kind, title, url, field, before_json, after_json, created_at, ?3 AS course, NULL AS due_at, NULL AS is_staff, NULL AS snippet, NULL AS grade, NULL AS range, NULL AS made_at
       FROM changes WHERE source = ?1 AND url LIKE ?2 AND type IN ('deadline.changed', 'content.changed', 'grade.changed', 'state.changed') ORDER BY seq`,
    )
    .bind(item ? "campus-moodle" : "campus-ontrack", item ? `%id=${item[1]}` : `%/dashboard/${task![2]}`, task?.[1] ?? null)
    .all<Row>();
  const lines = results.flatMap((row) => {
    const told = pathOf(row) === path ? describe(row, deps.timeZone) : null;
    return told ? [`- seen ${moment(row.created_at, deps.timeZone)}: ${told.what}${told.detail ?? "."}${told.more ?? ""}`] : [];
  });
  return [...new Set(lines)];
}

/** Already old when unicorn first saw it: a site or unit read for the first time, not something that happened. */
function wasThere(row: Row): boolean {
  if (row.type === "notice.posted") return row.made_at !== null && Date.parse(row.created_at) - Date.parse(row.made_at) > RECENT_DAYS * 86_400_000;
  return row.type === "item.added" && ASSESSMENT_KINDS.has(row.kind) && row.due_at !== null && row.due_at < row.created_at;
}

/** A change on its own: when, which unit, what, and the path that opens it. */
function lineOf(row: Row, timeZone: string): { at: string; text: string } | null {
  if (wasThere(row)) return null;
  const told = describe(row, timeZone);
  if (!told) return null;
  const title = quoteSourceText(row.title.replace(/\s+(?:is due|closes)$/i, ""), { singleLine: true });
  const path = pathOf(row);
  const at = (row.type === "notice.posted" && row.made_at) || row.created_at;
  return { at, text: `${moment(at, timeZone)} ${row.course ? `${row.course} ` : ""}${told.what} ${title}${told.detail ?? ""}.${path ? ` ${path}` : ""}${told.more ?? ""}` };
}

interface Told {
  what: string;
  detail?: string;
  /** After the path: the text itself. */
  more?: string;
}

/** " of 10" for Moodle's "0–10"; any other range as the site writes it. */
function outOfText(range: string | null): string {
  if (!range) return "";
  const top = /^0(?:\.0+)?\s*[–-]\s*([\d.]+)$/.exec(range.trim())?.[1];
  return top ? ` of ${top}` : ` (${range.trim()})`;
}

/** What happened, or null when it is not worth telling. */
function describe(row: Row, timeZone: string): Told | null {
  const before = parse(row.before_json);
  const after = parse(row.after_json);
  const outOf = outOfText(row.range);
  const mark = !value(after)
    ? { what: "mark taken back", detail: `: it was ${value(before)}${outOf}` }
    : value(before)
      ? { what: "mark changed", detail: `: ${value(before)} to ${value(after)}${outOf}` }
      : { what: "new mark", detail: `: ${value(after)}${outOf}` };

  if (row.kind === "file") {
    const file = after as { version?: number } | null;
    return row.type === "content.changed" ? { what: "spec file changed", more: ` The one before: ${pathOf(row)}@${(file?.version ?? 2) - 1}` } : { what: "new spec file" };
  }
  if (ASSESSMENT_KINDS.has(row.kind)) {
    if (row.type === "item.added") return { what: "new assessment", detail: row.due_at ? `, due ${moment(row.due_at, timeZone, { year: true })}` : "" };
    if (row.type === "deadline.changed") return { what: "due date moved", detail: `: ${date(before, timeZone)} to ${date(after, timeZone)}` };
    if (row.type === "grade.changed") return mark;
    if (row.type === "state.changed") return before === null ? null : { what: "status", detail: `: ${value(before)} to ${value(after)}` };
    if (row.type === "content.changed") return { what: "brief edited", more: edit(before, after) };
    return null;
  }
  if (row.kind === "grade") {
    if (row.type === "grade.changed") return mark;
    // The gradebook lists every item from the start; only one that already has a mark is news.
    return row.type === "item.added" && row.grade ? { what: "new mark", detail: `: ${row.grade}${outOf}` } : null;
  }
  if (row.type === "notice.posted") return { what: "staff post", more: row.snippet ? ` ${quoteSourceText(row.snippet, { singleLine: true })}` : "" };
  if (row.type === "content.changed" && ((row.is_staff ?? 0) & 1) === 1) return { what: "staff post edited", more: edit(before, after) };
  if (row.type === "state.changed" && row.field === "has-replies-to-student" && before !== null) return { what: "reply to the student's thread" };
  if (row.kind === "course" && row.type === "item.added") return { what: "new unit" };
  return null;
}

/** Where the changed page is in the tree. */
function pathOf(row: Row): string | null {
  if (row.kind === "file") return row.field ? `/files/${row.field}` : null;
  if (row.source === "campus-ed") {
    const thread = row.item_id.match(/^thread:(\d+)$/);
    return thread ? `/ed/threads/${thread[1]}` : row.course ? `/${row.course}` : null;
  }
  if (row.source === "campus-ontrack") {
    const task = row.url?.match(/\/dashboard\/([^/?#]+)$/);
    return row.course ? `/${row.course}/ontrack${task ? `/${task[1]}` : ""}` : null;
  }
  if (row.kind === "course") return row.course ? `/${row.course}` : null;
  return row.url ? normalizePath(row.url) : null;
}

/** The part of a text that changed, before and after, with a few words around it. */
function edit(before: unknown, after: unknown): string {
  const field = (side: unknown, name: "title" | "body") => {
    const text = side && typeof side === "object" ? (side as Record<string, unknown>)[name] : null;
    return typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
  };
  const name = field(before, "body") === field(after, "body") ? "title" : "body";
  const [old, fresh] = [field(before, name), field(after, name)];
  if (!old || !fresh || old === fresh) return "";
  const shorter = Math.min(old.length, fresh.length);
  let start = 0;
  while (start < shorter && old[start] === fresh[start]) start += 1;
  let end = 0;
  while (end < shorter - start && old[old.length - 1 - end] === fresh[fresh.length - 1 - end]) end += 1;
  const cut = (full: string) => {
    const left = Math.max(0, full.lastIndexOf(" ", Math.max(0, start - 40)));
    const stop = Math.min(full.length, full.length - end + 40);
    const part = full.slice(left, stop).trim();
    return `${left > 0 ? "…" : ""}${part.length > EXCERPT ? `${part.slice(0, EXCERPT)}…` : part}${stop < full.length ? "…" : ""}`;
  };
  return ` Was ${quoteSourceText(cut(old), { singleLine: true })}, now ${quoteSourceText(cut(fresh), { singleLine: true })}`;
}

const SITES: Record<string, PassSource> = { "campus-moodle": "moodle", "campus-ed": "ed", "campus-ontrack": "ontrack" };
/** Sync error codes that a new sign-in fixes. */
const SIGNED_OUT = /unauthorized|session|login/;

interface SyncedSite {
  plugin: string;
  lastSyncAt?: string | null;
  lastError?: string | null;
  lastGoodAt?: string | null;
  since?: string | null;
}

/** When each site was last read, and which could not be: silence from one of those means nothing. */
async function siteLines(deps: ChangesDeps, from: string | null): Promise<string[]> {
  const row = await deps.db.prepare("SELECT value_json FROM settings WHERE key = 'last_cycle'").first<{ value_json: string }>();
  const sites = ((parse(row?.value_json ?? null) as { sources?: SyncedSite[] } | null)?.sources ?? []).filter((site) => SITES[site.plugin]);
  if (!sites.length) return [NEVER_READ];
  const name = (site: SyncedSite) => PASS_SOURCE_LABEL[SITES[site.plugin]!];
  const read = sites.filter((site) => !site.lastError && site.lastSyncAt).map((site) => `${name(site)} ${moment(site.lastSyncAt!, deps.timeZone)}`);
  const failed = sites.filter((site) => site.lastError).map((site) => {
    const fix = deps.signInUrl && SIGNED_OUT.test(site.lastError!) ? ` The student can sign in again at ${deps.signInUrl(SITES[site.plugin]!)}.` : "";
    const since = site.lastGoodAt ? ` was last read ${moment(site.lastGoodAt, deps.timeZone)} and` : "";
    return `${name(site)}${since} could not be read at the last check (${site.lastError}): changes there may be missing below.${fix}`;
  });
  // A site signed in to a day ago has no week of changes to tell about.
  const young = from === null ? [] : sites.filter((site) => site.since && site.since > from).map((site) => `${name(site)} ${moment(site.since!, deps.timeZone)}`);
  return [
    ...(read.length ? [`Last read: ${read.join(", ")}.`] : []),
    ...failed,
    ...(young.length ? [`First read: ${young.join(", ")}. What changed before that is not known.`] : []),
  ];
}

function date(raw: unknown, timeZone: string): string {
  return typeof raw === "string" ? moment(raw, timeZone, { year: true }) : "no date";
}

function value(raw: unknown): string {
  return raw === null || raw === undefined ? "" : String(raw).replaceAll("_", " ");
}

function parse(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
