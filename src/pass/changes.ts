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
/** Without a cursor: this far back. */
const RECENT_DAYS = 7;
const EXCERPT = 240;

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
}

export async function listChanges(cursor: string | undefined, deps: ChangesDeps): Promise<ToolResult> {
  const from = cursor === undefined ? null : readCursor(cursor);
  if (cursor !== undefined && from === null) return errorResult(`${cursor} is not a cursor from changes. Leave it out for the last ${RECENT_DAYS} days.`);
  const now = deps.now?.() ?? new Date();
  const since = new Date(now.getTime() - RECENT_DAYS * 86_400_000).toISOString();

  const [rows, head, sites] = await Promise.all([
    deps.db
      .prepare(
        `SELECT c.seq, c.type, c.source, c.item_id, c.kind, c.title, c.url, c.field, c.before_json, c.after_json, c.created_at,
                i.course, i.due_at, i.is_staff, i.snippet, json_extract(g.data_json, '$.grade') AS grade
         FROM changes c
         LEFT JOIN items i ON i.source = c.source AND i.item_id = c.item_id
         LEFT JOIN facets g ON g.source = c.source AND g.item_id = c.item_id AND g.type = 'grade'
         WHERE ${from === null ? "c.created_at >= ?" : "c.seq > ?"}
         ORDER BY c.seq
         LIMIT ${PAGE + 1}`,
      )
      .bind(from ?? since)
      .all<Row>(),
    deps.db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM changes").first<{ seq: number }>(),
    siteLines(deps),
  ]);

  const lines: string[] = [];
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
    const line = describe(row, deps.timeZone);
    // Two sites can report the same thing, such as a new unit.
    if (line && !told.has(line)) lines.push(`- ${line}`);
    if (line) told.add(line);
    else if (row.kind === "thread" && row.type === "item.added") posts.set(row.course ?? "", (posts.get(row.course ?? "") ?? 0) + 1);
  }
  if (!more) next = Math.max(next, head?.seq ?? 0);

  const out = [`Now: ${moment(now.toISOString(), deps.timeZone, { year: true })} (${deps.timeZone}).`, ...sites, ""];
  const range = from === null ? `in the last ${RECENT_DAYS} days` : "since your last look";
  out.push(lines.length ? `Changed ${range}, oldest first:` : `Nothing new ${range} in assessments, staff posts, marks or replies to the student.`, ...lines);
  if (posts.size) {
    const counts = [...posts].sort().map(([unit, count]) => (unit ? `${unit} ${count} (/${unit}/ed)` : `other ${count}`));
    out.push(`New threads by students: ${counts.join(", ")}.`);
  }
  if (lines.some((line) => line.includes("⟪"))) out.push(SOURCE_TEXT_LEGEND);
  out.push("", more ? `There is more. Call changes with cursor "${next}" for the rest.` : `Cursor for next time: "${next}"`);
  return { content: [{ type: "text", text: out.join("\n") }] };
}

/** "1234"; older cursors carried a reply time after an @, which no longer matters. */
function readCursor(raw: string): number | null {
  const seq = Number(/^(\d+)(?:@.*)?$/.exec(raw.trim())?.[1] ?? Number.NaN);
  return Number.isSafeInteger(seq) ? seq : null;
}

/** One line for a change worth telling, or null. */
function describe(row: Row, timeZone: string): string | null {
  const before = parse(row.before_json);
  const after = parse(row.after_json);
  const unit = row.course ? `${row.course} ` : "";
  const title = quoteSourceText(row.title.replace(/\s+(?:is due|closes)$/i, ""), { singleLine: true });
  const path = pathOf(row);
  const line = (what: string, detail = "") => `${moment(row.created_at, timeZone)} ${unit}${what} ${title}${detail}.${path ? ` ${path}` : ""}`;

  if (row.kind === "file") {
    const file = after as { version?: number } | null;
    const older = row.type === "content.changed" ? ` The one before: ${path}@${(file?.version ?? 2) - 1}` : "";
    return `${line(row.type === "content.changed" ? "spec file changed" : "new spec file")}${older}`;
  }
  if (ASSESSMENT_KINDS.has(row.kind)) {
    if (row.type === "item.added") return line("new assessment", row.due_at ? `, due ${moment(row.due_at, timeZone, { year: true })}` : "");
    if (row.type === "deadline.changed") return line("due date moved", `: ${date(before, timeZone)} to ${date(after, timeZone)}`);
    if (row.type === "grade.changed") return line("mark", `: ${value(before) || "none"} to ${value(after) || "none"}`);
    if (row.type === "state.changed") return before === null ? null : line("status", `: ${value(before)} to ${value(after)}`);
    if (row.type === "content.changed") return `${line("brief edited")}${edit(before, after)}`;
    return null;
  }
  if (row.kind === "grade") {
    if (row.type === "grade.changed") return line("mark", `: ${value(before) || "none"} to ${value(after) || "none"}`);
    // The gradebook lists every item from the start; only one that already has a mark is news.
    return row.type === "item.added" && row.grade ? line("mark", `: ${row.grade}`) : null;
  }
  if (row.type === "notice.posted") return `${line("staff post")}${row.snippet ? ` ${quoteSourceText(row.snippet, { singleLine: true })}` : ""}`;
  if (row.type === "content.changed" && ((row.is_staff ?? 0) & 1) === 1) return `${line("staff post edited")}${edit(before, after)}`;
  if (row.type === "state.changed" && row.field === "has-replies-to-student" && before !== null) return line("reply to the student's thread");
  if (row.kind === "course" && row.type === "item.added") return line("new unit");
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
}

/** When each site was last read, and which could not be: silence from one of those means nothing. */
async function siteLines(deps: ChangesDeps): Promise<string[]> {
  const row = await deps.db.prepare("SELECT value_json FROM settings WHERE key = 'last_cycle'").first<{ value_json: string }>();
  const sites = ((parse(row?.value_json ?? null) as { sources?: SyncedSite[] } | null)?.sources ?? []).filter((site) => SITES[site.plugin]);
  if (!sites.length) return ["No site has been read yet: this list stays empty until the first hourly check."];
  const name = (site: SyncedSite) => PASS_SOURCE_LABEL[SITES[site.plugin]!];
  const read = sites.filter((site) => !site.lastError && site.lastSyncAt).map((site) => `${name(site)} ${moment(site.lastSyncAt!, deps.timeZone)}`);
  const failed = sites.filter((site) => site.lastError).map((site) => {
    const fix = deps.signInUrl && SIGNED_OUT.test(site.lastError!) ? ` The student can sign in again at ${deps.signInUrl(SITES[site.plugin]!)}.` : "";
    return `${name(site)} could not be read at the last check (${site.lastError}): changes there may be missing below.${fix}`;
  });
  return [...(read.length ? [`Last read: ${read.join(", ")}.`] : []), ...failed];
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
