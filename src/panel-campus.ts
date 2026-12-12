// The panel's campus pages (ADR-0048): what the door gives an agent, laid out for the person.
//
//   /panel/changes          every change unicorn recorded, newest first, by type and unit
//   /panel/due              deadlines for the next weeks, overdue first; /panel/due.ics exports them
//   /panel/units            this term's units; /panel/units/<code> one unit across every system
//   /panel/briefs           what scheduled playbooks and the digest filed; mark them read
//   /panel/plans            weekly and assignment plans; tick items off
//   /panel/search           full-text search over every synced item
//
// Read-only on the sources like everything else. The writes here (marking briefs read or unread,
// ticking a plan item, moving an item to another group) touch unicorn's own tables and are CSRF-checked by the router.

import type { ItemSummary, BucketGroup } from "./mcp/door-contracts";
import { EVENT_LABELS, eventIcon, icon, sourceDot, sourceMark, sourceTile } from "./marks";
import type { PanelRuntime } from "./panel";
import { dayKey, empty, emptyAsk, formatIn, isHandedIn, itemLinkAttrs, itemTitleLink, PANEL_SCRIPT, PANEL_STYLE, relative, safeZone, shortAgo, SOURCE_NAMES } from "./panel-kit";
import type { EdPost } from "./plugins/campus/ed-plugin";
import { HttpStatusError } from "./plugins/http-error";
import { computeCsrfToken } from "./settings";
import { loadTermCourses, type TermCourse } from "./term";
import { escapeHtml, renderPage } from "./ui";
import { type ChecklistStatus, listChecklistItems, checklistProgress, setChecklistStatus, toggleChecklistLine } from "./widgets/checklist.js";
import { renderMarkdown } from "./widgets/markdown.js";

const now = (runtime: PanelRuntime) => (runtime.now ? runtime.now() : new Date());

// --- changes ------------------------------------------------------------------------------------

export interface ChangeRow {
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
}

function changeGroupOf(type: string): string {
  for (const entry of CHANGE_FILTERS) {
    if (entry.key && entry.types.includes(type)) return entry.key;
  }
  return "";
}

const CHANGE_FILTERS: Array<{ key: string; label: string; types: string[] }> = [
  { key: "", label: "All", types: [] },
  { key: "new", label: "New", types: ["item.added"] },
  { key: "deadlines", label: "Deadlines", types: ["deadline.changed"] },
  { key: "grades", label: "Grades", types: ["grade.changed"] },
  { key: "notices", label: "Notices", types: ["notice.posted"] },
  { key: "edits", label: "Edits", types: ["content.changed", "state.changed"] },
];

export async function recentChanges(
  db: D1Database,
  options: { before?: number; course?: string; types?: string[]; limit: number },
): Promise<ChangeRow[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (options.before) {
    conditions.push("c.seq < ?");
    values.push(options.before);
  }
  if (options.course) {
    conditions.push("i.course = ?");
    values.push(options.course.toUpperCase());
  }
  if (options.types?.length) {
    conditions.push(`c.type IN (${options.types.map(() => "?").join(", ")})`);
    values.push(...options.types);
  }
  // An archive and a restore of the same item within two hours cancel out: a source that
  // dropped an item for one pull, or retention racing the next ingest. Neither is news.
  conditions.push(`NOT (c.type IN ('item.archived', 'item.restored') AND EXISTS (
    SELECT 1 FROM changes o WHERE o.source = c.source AND o.item_id = c.item_id
      AND o.type = CASE c.type WHEN 'item.archived' THEN 'item.restored' ELSE 'item.archived' END
      AND abs(julianday(o.created_at) - julianday(c.created_at)) < 2.0 / 24))`);
  const rows = await db
    .prepare(
      `SELECT c.seq, c.type, c.source, c.item_id, c.kind, c.title, c.url, c.field, c.before_json, c.after_json, c.created_at, i.course
       FROM changes c LEFT JOIN items i ON i.source = c.source AND i.item_id = c.item_id
       ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
       ORDER BY c.seq DESC LIMIT ?`,
    )
    .bind(...values, options.limit)
    .all<ChangeRow>();
  return rows.results;
}

export async function renderChanges(
  runtime: PanelRuntime,
  url: URL,
  preloaded?: { rows?: ChangeRow[]; courses?: TermCourse[] },
): Promise<string> {
  const at = now(runtime);
  const zone = safeZone(runtime.timezone);
  const filter = CHANGE_FILTERS.find((entry) => entry.key === (url.searchParams.get("type") ?? "")) ?? CHANGE_FILTERS[0];
  const course = (url.searchParams.get("course") ?? "").trim().toUpperCase() || undefined;
  const before = Number(url.searchParams.get("before")) || undefined;
  const [rows, courses] = await Promise.all([
    preloaded?.rows && !before && !course && !filter.types.length
      ? Promise.resolve(preloaded.rows)
      : recentChanges(runtime.db, { before, course, types: filter.types, limit: 61 }).catch((): ChangeRow[] => []),
    preloaded?.courses ? Promise.resolve(preloaded.courses) : loadTermCourses(runtime.db).catch((): TermCourse[] => []),
  ]);
  const page = rows.slice(0, 60);
  const hasMore = rows.length > 60;
  const query = (next: Record<string, string | undefined>) => {
    const params = new URLSearchParams();
    const merged: Record<string, string | undefined> = { type: filter.key || undefined, course, ...next };
    for (const [key, value] of Object.entries(merged)) if (value) params.set(key, value);
    const text = params.toString();
    return `/panel/changes${text ? `?${text}` : ""}`;
  };
  const typeChips = CHANGE_FILTERS.map(
    (entry) => `<a href="${query({ type: entry.key || undefined, before: undefined })}" data-filter-type="${escapeHtml(entry.key)}" aria-current="${entry.key === filter.key}">${entry.label}</a>`,
  ).join("");
  const unitChips = courses.length
    ? `<div class="filters" data-filter-group="course">${[`<a href="${query({ course: undefined, before: undefined })}" data-filter-course="" aria-current="${!course}">All units</a>`, ...courses.map((entry) => `<a href="${query({ course: entry.code, before: undefined })}" data-filter-course="${escapeHtml(entry.code)}" aria-current="${entry.code === course}">${escapeHtml(entry.code)}</a>`)].join("")}</div>`
    : "";
  const older = hasMore ? `<div class="pager"><a class="button secondary" href="${query({ before: String(page.at(-1)!.seq) })}">Older${icon("arrow")}</a></div>` : "";

  const quickFilter = page.length
    ? `<div class="quick-filter-wrap"><input type="search" class="quick-filter" data-filter-target=".changes > li" data-filter-group=".feed-day" placeholder="Filter changes…" aria-label="Filter visible changes"><span class="quick-filter-count" aria-live="polite"></span></div>`
    : "";
  const clientFilterable = !before && !course && !filter.key;
  const body = `
    <div class="toolbar" data-client-filter="changes" data-filter-complete="${clientFilterable && !hasMore ? "1" : "0"}" data-active-type="${escapeHtml(filter.key)}" data-active-course="${escapeHtml(course ?? "")}"><div class="filters" data-filter-group="type">${typeChips}</div>${unitChips}${quickFilter}</div>
    <section class="card"><div class="card-body" style="padding-top:14px">${page.length ? renderChangeDays(page, zone, at) : empty("changes", course || filter.key ? "Nothing matches." : "No changes yet. They appear after the first sync.")}<div class="filter-empty" hidden>${empty("changes", "Nothing matches.")}</div>${older}</div></section>
    ${PANEL_STYLE}${CAMPUS_STYLE}${PANEL_SCRIPT}`;
  return renderPage({
    title: "Unicorn — changes",
    active: "/panel/changes",
    heading: "Changes",
    subtitle: "Everything unicorn noticed across your sources: new items, moved deadlines, grades, notices and edits. Your agents read the same feed.",
    body,
    wide: true,
    preloadEnabled: !runtime.hosted,
  });
}

export function renderChangeDays(rows: ChangeRow[], zone: string, at: Date): string {
  const groups = new Map<string, ChangeRow[]>();
  for (const row of rows) {
    const key = dayKey(row.created_at, zone);
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(row);
  }
  const today = dayKey(at.toISOString(), zone);
  const yesterday = dayKey(new Date(at.getTime() - 86_400_000).toISOString(), zone);
  return [...groups.entries()]
    .map(([key, group]) => {
      const label = key === today ? "Today" : key === yesterday ? "Yesterday" : formatIn(group[0].created_at, zone, { weekday: "long", day: "numeric", month: "long" });
      return `<div class="feed-day"><h3>${escapeHtml(label)}</h3><ul class="list changes">${group.map((row) => renderChangeRow(row, zone)).join("")}</ul></div>`;
    })
    .join("");
}

function renderChangeRow(row: ChangeRow, zone: string): string {
  const title = itemTitleLink({ source: row.source, itemId: row.item_id, url: row.url, title: row.title });
  const detail = changeDetail(row, zone);
  const group = changeGroupOf(row.type);
  return `<li data-change-type="${escapeHtml(group)}" data-course="${escapeHtml(row.course ?? "")}">
    <span class="grow change-row">${eventIcon(row.type)}<span class="change-text">
      <span class="change-title">${row.course ? `<a class="badge course" href="/panel/units/${encodeURIComponent(row.course)}">${escapeHtml(row.course)}</a>` : ""}<span class="truncate">${title}</span></span>
      <span class="change-meta">${escapeHtml(EVENT_LABELS[row.type] ?? row.type)} · ${sourceDot(row.source)} ${escapeHtml(SOURCE_NAMES[row.source] ?? sourceMark(row.source)?.name ?? row.source)} · ${escapeHtml(row.kind)}${detail ? ` · ${detail}` : ""}</span>
    </span></span>
    <span class="end">${escapeHtml(formatIn(row.created_at, zone, { hour: "2-digit", minute: "2-digit", hour12: false }))}</span>
  </li>`;
}

function changeDetail(row: ChangeRow, zone: string): string {
  const parse = (json: string | null): unknown => {
    if (json === null) return null;
    try {
      return JSON.parse(json);
    } catch {
      return json;
    }
  };
  const show = (value: unknown): string => {
    if (value === null || value === undefined || value === "") return "none";
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value)) return formatIn(value, zone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
    if (typeof value === "object") {
      const record = value as Record<string, unknown>;
      const pick = record.score ?? record.grade ?? record.value ?? record.state ?? record.status ?? record.dueAt;
      return pick !== undefined ? show(pick) : JSON.stringify(value).slice(0, 40);
    }
    return String(value).slice(0, 40);
  };
  if (row.type === "deadline.changed" || row.type === "grade.changed" || row.type === "state.changed") {
    return `<span class="delta"><s>${escapeHtml(show(parse(row.before_json)))}</s> → <strong>${escapeHtml(show(parse(row.after_json)))}</strong></span>`;
  }
  if (row.type === "content.changed" && row.field) return `${escapeHtml(row.field)} edited`;
  return "";
}

// --- deadlines ----------------------------------------------------------------------------------

export async function renderDeadlines(
  runtime: PanelRuntime,
  url: URL,
  preloaded?: { allItems?: ItemSummary[]; courses?: TermCourse[] },
): Promise<string> {
  const at = now(runtime);
  const zone = safeZone(runtime.timezone);
  const days = [14, 30, 60].includes(Number(url.searchParams.get("days"))) ? Number(url.searchParams.get("days")) : 30;
  const course = (url.searchParams.get("course") ?? "").trim().toUpperCase() || undefined;
  // Fetch the full 60-day horizon across all units once so switching 14/30/60 days and unit pills is 0ms client-side.
  const [allItems, courses] = await Promise.all([
    preloaded?.allItems
      ? Promise.resolve(preloaded.allItems)
      : runtime.repo.upcoming({ days: 60, includeOverdue: true, now: at }).catch((): ItemSummary[] => []),
    preloaded?.courses ? Promise.resolve(preloaded.courses) : loadTermCourses(runtime.db).catch((): TermCourse[] => []),
  ]);
  // Work from a unit outside this term's set (last semester's leftovers) is not on the board.
  const termCodes = new Set(courses.map((entry) => entry.code));
  const fullItems = allItems.filter((item) => termCodes.size === 0 || !item.course || termCodes.has(item.course));
  const isVisible = (item: ItemSummary) => {
    if (course && item.course !== course) return false;
    if (!item.dueAt) return true;
    const diffDays = (Date.parse(item.dueAt) - at.getTime()) / 86_400_000;
    return diffDays <= days;
  };
  const overdue = fullItems.filter((item) => item.dueAt && Date.parse(item.dueAt) < at.getTime() && !isHandedIn(item.state));
  const ahead = fullItems.filter((item) => !item.dueAt || Date.parse(item.dueAt) >= at.getTime());
  const thisWeek = isoWeek(at.toISOString(), zone);
  const nextWeek = isoWeek(new Date(at.getTime() + 7 * 86_400_000).toISOString(), zone);
  const thisWeekItems: ItemSummary[] = [];
  const nextWeekItems: ItemSummary[] = [];
  const laterItems: ItemSummary[] = [];
  for (const item of ahead) {
    if (!item.dueAt) {
      laterItems.push(item);
      continue;
    }
    const itemWeek = isoWeek(item.dueAt, zone);
    if (itemWeek === thisWeek) thisWeekItems.push(item);
    else if (itemWeek === nextWeek) nextWeekItems.push(item);
    else laterItems.push(item);
  }
  const query = (next: Record<string, string | undefined>) => {
    const params = new URLSearchParams();
    const merged: Record<string, string | undefined> = { days: days === 30 ? undefined : String(days), course, ...next };
    for (const [key, value] of Object.entries(merged)) if (value) params.set(key, value);
    const text = params.toString();
    return text ? `?${text}` : "";
  };
  const rangeChips = [14, 30, 60]
    .map((value) => `<a href="/panel/due${query({ days: value === 30 ? undefined : String(value) })}" data-filter-days="${value}" aria-current="${value === days}">${value} days</a>`)
    .join("");
  const unitChips = courses.length
    ? `<div class="filters" data-filter-group="course">${[`<a href="/panel/due${query({ course: undefined })}" data-filter-course="" aria-current="${!course}">All units</a>`, ...courses.map((entry) => `<a href="/panel/due${query({ course: entry.code })}" data-filter-course="${escapeHtml(entry.code)}" aria-current="${entry.code === course}">${escapeHtml(entry.code)}</a>`)].join("")}</div>`
    : "";

  const lanes: Array<{ key: string; label: string; dot: string; items: ItemSummary[] }> = [
    { key: "overdue", label: "Overdue", dot: "var(--danger)", items: overdue },
    { key: "this", label: "This week", dot: "var(--warning)", items: thisWeekItems },
    { key: "next", label: "Next week", dot: "var(--accent)", items: nextWeekItems },
    { key: "later", label: "Later", dot: "var(--faint)", items: laterItems },
  ];
  const visibleTotal = fullItems.filter(isVisible).length;
  const board = lanes
    .filter((lane) => lane.key !== "overdue" || lane.items.length)
    .map((lane) => {
      const shownCount = lane.items.filter(isVisible).length;
      const laneHidden = lane.key === "overdue" && shownCount === 0;
      return `<section class="lane ${lane.key === "overdue" ? "overdue" : ""}" data-lane="${lane.key}" aria-label="${lane.label}"${laneHidden ? " hidden" : ""}>
        <div class="lane-head"><span class="dot" style="background:${lane.dot}"></span>${lane.label}<span class="count tabular">${shownCount}</span></div>
        <div class="lane-cards">${lane.items.map((item) => taskCard(item, zone, at, !isVisible(item))).join("")}<p class="lane-empty"${shownCount ? " hidden" : ""}>Nothing ${lane.key === "later" ? "further out" : "here"}.</p></div>
      </section>`;
    })
    .join("");

  const body = `
    <div class="toolbar" data-client-filter="due" data-active-days="${days}" data-active-course="${escapeHtml(course ?? "")}"><div class="filters" data-filter-group="days">${rangeChips}</div>${unitChips}</div>
    ${fullItems.length ? `<div class="board" data-due-board${visibleTotal ? "" : " hidden"}>${board}</div><section class="card" data-due-empty${visibleTotal ? " hidden" : ""}>${empty("check", `Nothing due in the next ${days} days.`)}</section>` : `<section class="card">${empty("check", `Nothing due in the next ${days} days.`)}</section>`}
    ${PANEL_STYLE}${CAMPUS_STYLE}${PANEL_SCRIPT}`;
  return renderPage({
    title: "Unicorn — deadlines",
    active: "/panel/due",
    heading: "Deadlines",
    subtitle: `Every dated item from Moodle, Canvas and Ed, in ${escapeHtml(zone)}. Overdue items stay listed until their source marks them done.`,
    body,
    wide: true,
    preloadEnabled: !runtime.hosted,
    actions: `<a class="button secondary" data-ics-link href="/panel/due.ics${course ? `?course=${encodeURIComponent(course)}` : ""}" download>${icon("download")}Calendar (.ics)</a>`,
  });
}

function dueAgenda(items: ItemSummary[], zone: string, at: Date, inUnit = false): string {
  const groups = new Map<string, ItemSummary[]>();
  for (const item of items) {
    const key = item.dueAt ? dayKey(item.dueAt, zone) : "";
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(item);
  }
  const today = dayKey(at.toISOString(), zone);
  return `<div class="agenda">${[...groups.entries()]
    .map(([key, group]) => {
      const first = group[0].dueAt ?? at.toISOString();
      return `<div class="day${key === today ? " today" : ""}">
        <div class="day-label"><span class="dow">${escapeHtml(key === today ? "Today" : formatIn(first, zone, { weekday: "short" }))}</span><span class="dom tabular">${escapeHtml(formatIn(first, zone, { day: "numeric" }))}</span><span class="mon">${escapeHtml(formatIn(first, zone, { month: "short" }))}</span></div>
        <ul class="list">${group.map((item) => itemRow(item, zone, at, true, inUnit)).join("")}</ul>
      </div>`;
    })
    .join("")}</div>`;
}

function taskCard(item: ItemSummary, zone: string, at: Date, isHidden = false): string {
  const when = item.dueAt ? `${formatIn(item.dueAt, zone, { weekday: "short", day: "numeric", month: "short" })}, ${formatIn(item.dueAt, zone, { hour: "2-digit", minute: "2-digit", hour12: false })}` : "no date";
  const state = item.state ? `<span class="chip${/submit|done|complete|graded/i.test(item.state) ? " success" : ""}">${escapeHtml(item.state)}</span>` : "";
  const attrs = itemLinkAttrs(item);
  const tag = attrs ? "a" : "div";
  const horizonDays = item.dueAt ? Math.ceil((Date.parse(item.dueAt) - at.getTime()) / 86_400_000) : 0;
  return `<${tag} class="task-card plain"${attrs} data-course="${escapeHtml(item.course ?? "")}" data-horizon-days="${horizonDays}"${isHidden ? " hidden" : ""}>
    <div class="task-top">${item.course ? `<span class="badge course">${escapeHtml(item.course)}</span>` : "<span></span>"}<span class="task-when">${icon("clock")}${escapeHtml(when)}</span></div>
    <p class="task-title">${escapeHtml(item.title)}</p>
    <div class="task-meta">${sourceDot(item.source)}${escapeHtml(SOURCE_NAMES[item.source] ?? sourceMark(item.source)?.name ?? item.source)} · ${escapeHtml(item.kind)}${item.dueAt ? ` · ${escapeHtml(relative(item.dueAt, at))}` : ""}${state ? ` ${state}` : ""}</div>
  </${tag}>`;
}

function itemRow(item: ItemSummary, zone: string, at: Date, withTime: boolean, inUnit = false, move = ""): string {
  const title = itemTitleLink(item);
  const state = item.state ? `<span class="badge${/submit|done|complete|graded/i.test(item.state) ? " ok" : ""}">${escapeHtml(item.state)}</span>` : "";
  const end = withTime && item.dueAt ? formatIn(item.dueAt, zone, { hour: "2-digit", minute: "2-digit", hour12: false }) : shortAgo(item.timestamp, at);
  return `<li>
    <span class="grow due-row">${sourceDot(item.source)}${item.course && !inUnit ? `<a class="badge course" href="/panel/units/${encodeURIComponent(item.course)}">${escapeHtml(item.course)}</a>` : ""}<span class="truncate" title="${escapeHtml(item.title)}">${title}</span>${item.staff ? '<span class="badge">staff</span>' : ""}${state}</span>
    ${move}<span class="end">${escapeHtml(end)}</span>
  </li>`;
}

export async function renderDeadlinesIcs(runtime: PanelRuntime, url: URL): Promise<Response> {
  const at = now(runtime);
  const course = (url.searchParams.get("course") ?? "").trim().toUpperCase() || undefined;
  const items = await runtime.repo.upcoming({ days: 120, course, includeOverdue: false, now: at }).catch((): ItemSummary[] => []);
  const stamp = icsTime(at.toISOString());
  const text = (value: string) => value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  const events = items
    .filter((item) => item.dueAt)
    .map((item) =>
      [
        "BEGIN:VEVENT",
        `UID:${text(`${item.source}:${item.itemId}`)}@unicorn`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${icsTime(item.dueAt!)}`,
        `DTEND:${icsTime(item.dueAt!)}`,
        `SUMMARY:${text(`${item.course ? `[${item.course}] ` : ""}${item.title}`)}`,
        ...(item.url ? [`URL:${text(item.url)}`] : []),
        `DESCRIPTION:${text(`${SOURCE_NAMES[item.source] ?? item.source} · ${item.kind}${item.url ? `\n${item.url}` : ""}`)}`,
        "END:VEVENT",
      ].join("\r\n"),
    );
  const body = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//unicorn//deadlines//EN", "CALSCALE:GREGORIAN", "X-WR-CALNAME:unicorn deadlines", ...events, "END:VCALENDAR", ""].join("\r\n");
  return new Response(body, {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": `attachment; filename="unicorn-deadlines${course ? `-${course}` : ""}.ics"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function icsTime(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

// --- units --------------------------------------------------------------------------------------

export async function renderUnits(
  runtime: PanelRuntime,
  preloaded?: { courses?: TermCourse[]; items?: Map<string, number>; changes?: Map<string, number>; upcoming?: ItemSummary[] },
): Promise<string> {
  const at = now(runtime);
  const week = new Date(at.getTime() - 7 * 86_400_000).toISOString();
  const [courses, items, changes, upcoming] = await Promise.all([
    preloaded?.courses ? Promise.resolve(preloaded.courses) : loadTermCourses(runtime.db).catch((): TermCourse[] => []),
    preloaded?.items
      ? Promise.resolve(preloaded.items)
      : countBy(runtime.db, "SELECT course AS key, COUNT(*) AS n FROM items WHERE archived_at IS NULL AND course IS NOT NULL GROUP BY course"),
    preloaded?.changes
      ? Promise.resolve(preloaded.changes)
      : countBy(runtime.db, "SELECT i.course AS key, COUNT(*) AS n FROM changes c JOIN items i ON i.source = c.source AND i.item_id = c.item_id WHERE c.created_at >= ? AND i.course IS NOT NULL GROUP BY i.course", week),
    preloaded?.upcoming
      ? Promise.resolve(preloaded.upcoming)
      : runtime.repo.upcoming({ days: 30, includeOverdue: false, now: at }).catch((): ItemSummary[] => []),
  ]);
  const zone = safeZone(runtime.timezone);
  const rows = courses
    .map((course) => {
      const next = upcoming.find((item) => item.course === course.code && item.dueAt);
      const due = upcoming.filter((item) => item.course === course.code).length;
      const href = `/panel/units/${encodeURIComponent(course.code)}`;
      return `<tr class="linked" data-href="${href}">
        <td><a class="plain u-name" href="${href}"><span class="u-code">${escapeHtml(course.code)}</span><span class="u-title">${escapeHtml(course.title ?? "")}</span></a></td>
        <td><span class="u-src">${course.sources.map((name) => `<span class="src-chip">${sourceDot(name)}${escapeHtml(sourceMark(name)?.name ?? name)}</span>`).join("")}</span></td>
        <td class="num tabular">${items.get(course.code) ?? 0}</td>
        <td class="num tabular">${changes.get(course.code) ?? 0}</td>
        <td class="num tabular">${due ? `<span class="chip accent">${due}</span>` : "0"}</td>
        <td>${next ? `<span class="u-next"><span class="truncate">${escapeHtml(next.title)}</span><span class="muted">${escapeHtml(formatIn(next.dueAt!, zone, { weekday: "short", day: "numeric", month: "short" }))} · ${escapeHtml(relative(next.dueAt!, at))}</span></span>` : '<span class="muted">—</span>'}</td>
        <td class="num"><a class="icon-btn" href="${href}" aria-label="Open ${escapeHtml(course.code)}">${icon("chevron")}</a></td>
      </tr>`;
    })
    .join("");
  const term = courses.find((course) => course.term)?.term;
  const unitFilter = rows
    ? `<div class="toolbar"><div class="quick-filter-wrap"><input type="search" class="quick-filter" data-filter-target=".units-table tbody tr" placeholder="Filter units…" aria-label="Filter units"><span class="quick-filter-count" aria-live="polite"></span></div></div>`
    : "";
  const body = `
    ${unitFilter}
    ${
      rows
        ? `<div class="table-wrap"><table class="units-table"><thead><tr><th>Unit</th><th>Sources</th><th class="num">Items</th><th class="num">Changed · 7d</th><th class="num">Due · 30d</th><th>Next deadline</th><th class="num"></th></tr></thead><tbody>${rows}</tbody></table></div>`
        : `<section class="card">${empty("units", "Units appear after the first sync.")}</section>`
    }
    ${PANEL_STYLE}${CAMPUS_STYLE}${PANEL_SCRIPT}`;
  return renderPage({
    title: "Unicorn — units",
    active: "/panel/units",
    heading: "Units",
    subtitle: `${term ? `${escapeHtml(term)}. ` : ""}Each unit joined across Moodle, Canvas and Ed. Open one to see it grouped by assignment.`,
    body,
    wide: true,
    preloadEnabled: !runtime.hosted,
  });
}

async function countBy(db: D1Database, sql: string, ...binds: unknown[]): Promise<Map<string, number>> {
  try {
    const rows = await db.prepare(sql).bind(...binds).all<{ key: string; n: number }>();
    return new Map(rows.results.map((row) => [String(row.key).toUpperCase(), Number(row.n)]));
  } catch {
    return new Map();
  }
}

export async function renderUnit(runtime: PanelRuntime, code: string, url?: URL): Promise<string | null> {
  const at = now(runtime);
  const zone = safeZone(runtime.timezone);
  const normalizedCode = code.trim().toUpperCase();
  // Fire course(), upcoming(), recentChanges(), and CSRF in parallel instead of a 2-wave waterfall.
  const [view, initialUpcoming, initialChanges, csrf] = await Promise.all([
    runtime.repo.course(code).catch(() => null),
    runtime.repo.upcoming({ days: 60, course: normalizedCode, includeOverdue: true, now: at }).catch((): ItemSummary[] => []),
    recentChanges(runtime.db, { course: normalizedCode, limit: 12 }).catch((): ChangeRow[] => []),
    computeCsrfToken(runtime.adminToken),
  ]);
  if (!view || !view.code) return null;
  const [upcoming, changes] =
    view.code === normalizedCode
      ? [initialUpcoming, initialChanges]
      : await Promise.all([
          runtime.repo.upcoming({ days: 60, course: view.code, includeOverdue: true, now: at }).catch((): ItemSummary[] => []),
          recentChanges(runtime.db, { course: view.code, limit: 12 }).catch((): ChangeRow[] => []),
        ]);
  const unitCode = view.code;
  const general = `course/${unitCode}/general`;
  const targets: Array<[string, string]> = [
    ...view.buckets.filter((bucket) => bucket.bucket !== general).map((bucket): [string, string] => [bucket.bucket, bucket.label]),
    [general, "General"],
    ["life/other", "Not this unit"],
  ];
  const move = (item: ItemSummary) => moveControl(item, targets, csrf, unitCode);
  // The course pages themselves land in General; they are the unit, not something in it.
  const buckets = view.buckets
    .map((bucket) => ({ ...bucket, items: bucket.items.filter((item) => item.kind !== "course") }))
    .filter((bucket) => bucket.items.length)
    .map((bucket) => renderBucket(bucket, zone, at, move)).join("");
  const unlabeled = view.unlabeled.length
    ? `<section class="card" data-bucket-card="__unlabeled"><div class="card-head row"><div class="card-title">${icon("spark")}<h2>Not grouped yet</h2></div><span class="muted small tabular" data-bucket-count>${view.unlabeled.length}</span></div><div class="card-body"><p class="small muted" style="margin:0 0 8px">Your agent's triage playbook files these under an assignment or General.</p><ul class="list">${view.unlabeled
        .slice(0, 12)
        .map((item) => itemRow(item, zone, at, false, true, move(item)))
        .join("")}</ul></div></section>`
    : "";
  const moved = url?.searchParams.get("moved");
  const sources = view.sources
    .map((source) => `<span class="src-chip">${sourceTile(source, "sm")}${escapeHtml(SOURCE_NAMES[source] ?? sourceMark(source)?.name ?? source)}</span>`)
    .join("");
  const body = `
    ${moved ? `<p class="notice" role="status">${moved === "1" ? "Moved. Your agents see it there from now on." : "Couldn't move that item. Reload and try again."}</p>` : ""}
    <div class="unit-sources-row">${sources}</div>
    <div class="split">
      <div class="col" data-unit-buckets>${buckets || `<section class="card"><div class="card-body" style="padding-top:18px">${empty("units", "No items in this unit yet.")}</div></section>`}${unlabeled}</div>
      <div class="col">
        <section class="card"><div class="card-head row"><div class="card-title">${icon("calendar")}<h2>Due</h2></div><a class="more" href="/panel/due?course=${encodeURIComponent(view.code)}">All${icon("arrow")}</a></div><div class="card-body">${upcoming.length ? dueAgenda(upcoming.slice(0, 8), zone, at, true) : empty("check", "Nothing due in 60 days.")}</div></section>
        <section class="card"><div class="card-head row"><div class="card-title">${icon("changes")}<h2>Latest changes</h2></div><a class="more" href="/panel/changes?course=${encodeURIComponent(view.code)}">All${icon("arrow")}</a></div><div class="card-body">${changes.length ? `<ul class="list changes compact">${changes.map((row) => renderChangeRow(row, zone)).join("")}</ul>` : empty("changes", "No changes yet.")}</div></section>
      </div>
    </div>
    ${PANEL_STYLE}${CAMPUS_STYLE}${PANEL_SCRIPT}${MOVE_SCRIPT}`;
  return renderPage({
    title: `Unicorn — ${view.code}`,
    active: "/panel/units",
    heading: `${escapeHtml(view.code)} <span class="muted-h">${escapeHtml(unitName(view.title, view.code, view.term))}</span>`,
    subtitle: `${escapeHtml(view.term ?? "")}${view.term ? " · " : ""}Grouped by assignment, the way your agent sees it with <code>course("${escapeHtml(view.code)}")</code>.`,
    body,
    wide: true,
    preloadEnabled: !runtime.hosted,
    actions: `<a class="button secondary" href="/panel/units">${icon("units")}All units</a>`,
  });
}

/** "FIT3171 Databases - S2 2026" reads "Databases" beside the code and term the page already shows. */
export function unitName(title: string | null, code: string, term: string | null): string {
  let name = (title ?? "").trim();
  if (name.toUpperCase().startsWith(code.toUpperCase())) name = name.slice(code.length).replace(/^[\s:–—-]+/, "");
  if (term) name = name.replace(new RegExp(`\\s*[-–—(]\\s*${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)?\\s*$`, "i"), "");
  return name.trim();
}

function renderBucket(bucket: BucketGroup, zone: string, at: Date, move: (item: ItemSummary) => string): string {
  const due = bucket.dueAt
    ? `<span class="muted small">due ${escapeHtml(formatIn(bucket.dueAt, zone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }))} · ${escapeHtml(relative(bucket.dueAt, at))}</span>`
    : "";
  const state = bucket.state ? `<span class="badge${/submit|done|complete|graded/i.test(bucket.state) ? " ok" : ""}">${escapeHtml(bucket.state)}</span>` : "";
  const shown = bucket.items.slice(0, 8);
  return `<section class="card" data-bucket-card="${escapeHtml(bucket.bucket)}"><div class="card-head row"><div><h2>${escapeHtml(bucket.label)}</h2>${due}</div><span class="bucket-end">${state}<span class="muted small tabular" data-bucket-count>${bucket.items.length}</span></span></div>
    <div class="card-body"><ul class="list">${shown.map((item) => itemRow(item, zone, at, false, true, move(item))).join("")}</ul>${bucket.items.length > shown.length ? `<p class="muted small" style="margin:8px 0 0">${bucket.items.length - shown.length} more — ask your agent for the full bucket.</p>` : ""}</div></section>`;
}

// A wrong group is fixed here rather than by asking an agent. The label is saved as "client", which
// the structure pass and the triage playbook (it only files unlabelled items) both leave alone.
function moveControl(item: ItemSummary, targets: Array<[string, string]>, csrf: string, code: string): string {
  const options = targets.map(([bucket, label]) => `<option value="${escapeHtml(bucket)}"${bucket === item.bucket ? " selected" : ""}>${escapeHtml(label)}</option>`).join("");
  const placeholder = item.bucket ? "" : `<option value="" selected disabled>Move to…</option>`;
  return `<form method="post" action="/panel/label" class="move">
    <input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><input type="hidden" name="source" value="${escapeHtml(item.source)}"><input type="hidden" name="itemId" value="${escapeHtml(item.itemId)}"><input type="hidden" name="code" value="${escapeHtml(code)}">
    <select name="bucket" aria-label="Group for ${escapeHtml(item.title)}">${placeholder}${options}</select><noscript><button type="submit" class="ghost sm">Move</button></noscript>
  </form>`;
}

const MOVE_SCRIPT = "";

/** POST /panel/label — move one item to another group of its unit, or out of the unit. */
export async function moveItem(runtime: PanelRuntime, form: FormData, url: URL, wantsJson = false): Promise<Response> {
  const code = String(form.get("code") ?? "");
  const input = { source: String(form.get("source") ?? ""), itemId: String(form.get("itemId") ?? ""), bucket: String(form.get("bucket") ?? "") };
  const result = input.source && input.itemId && input.bucket ? await runtime.repo.labelItems([input], "client").catch(() => null) : null;
  const ok = result?.updated === 1;
  if (wantsJson) {
    return Response.json(
      { ok, moved: result?.updated ?? 0, source: input.source, itemId: input.itemId, bucket: input.bucket },
      { status: ok ? 200 : 400, headers: { "cache-control": "no-store" } },
    );
  }
  const moved = ok ? "1" : "0";
  return new Response(null, { status: 303, headers: { location: new URL(`/panel/units/${encodeURIComponent(code)}?moved=${moved}`, url).toString() } });
}

// --- briefs -------------------------------------------------------------------------------------

export async function renderBriefs(
  runtime: PanelRuntime,
  url: URL,
  preloaded?: { briefs?: Awaited<ReturnType<PanelRuntime["briefs"]["list"]>>; csrf?: string },
): Promise<string> {
  const at = now(runtime);
  const zone = safeZone(runtime.timezone);
  const [csrf, briefs] = await Promise.all([
    preloaded?.csrf ? Promise.resolve(preloaded.csrf) : computeCsrfToken(runtime.adminToken),
    preloaded?.briefs ? Promise.resolve(preloaded.briefs) : runtime.briefs.list({ unreadOnly: false, limit: 60 }).catch(() => []),
  ]);
  const unread = briefs.filter((brief) => !brief.readAt);
  const read = briefs.filter((brief) => brief.readAt);
  const card = (brief: (typeof briefs)[number], open: boolean) => {
    const meta = `<span class="badge">${escapeHtml(brief.kind)}</span><span class="muted small">${escapeHtml(formatIn(brief.createdAt, zone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }))} · ${escapeHtml(relative(brief.createdAt, at))}</span>`;
    const markRead = brief.readAt
      ? `<span class="muted small">Read ${escapeHtml(relative(brief.readAt, at))}</span><form method="post" action="/panel/briefs/unread" style="margin:0"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><input type="hidden" name="id" value="${escapeHtml(brief.id)}"><button type="submit" class="secondary sm">Mark unread</button></form>`
      : `<form method="post" action="/panel/briefs/read" style="margin:0"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><input type="hidden" name="id" value="${escapeHtml(brief.id)}"><button type="submit" class="secondary sm">${icon("check")}Mark read</button></form>`;
    return `<article class="card brief${brief.readAt ? " is-read" : ""}" data-brief-id="${escapeHtml(brief.id)}" data-csrf="${escapeHtml(csrf)}">
      <details${open ? " open" : ""}><summary class="brief-head"><span class="brief-title"><h2>${escapeHtml(brief.title)}</h2><span class="brief-meta">${meta}</span></span></summary>
      <div class="card-body"><div class="prose">${renderMarkdown(brief.body)}</div><div class="brief-actions">${markRead}</div></div></details>
    </article>`;
  };
  const notice = url.searchParams.get("marked");
  const restored = url.searchParams.get("unread");
  const body = `
    ${notice ? `<p class="notice" role="status">Marked ${escapeHtml(notice)} read. Your agents skip read briefs.</p>` : ""}
    ${restored ? `<p class="notice" role="status">Marked unread. Your agent shows it again next session.</p>` : ""}
    <div data-briefs-unread${unread.length ? "" : " hidden"}><div class="section-label"><h2>Unread · <span data-briefs-unread-count class="tabular">${unread.length}</span></h2><form method="post" action="/panel/briefs/read" style="margin:0"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><input type="hidden" name="all" value="1"><button type="submit" class="secondary sm">${icon("check")}Mark all read</button></form></div><div data-briefs-unread-list>${unread.map((brief) => card(brief, true)).join("")}</div></div>
    <div data-briefs-read${read.length ? "" : " hidden"}><div class="section-label"><h2>Read</h2></div><div data-briefs-read-list>${read.map((brief) => card(brief, false)).join("")}</div></div>
    ${briefs.length ? "" : `<section class="card"><div class="card-body" style="padding-top:18px">${empty("brief", "No briefs yet. The daily digest and scheduled playbooks file them here.")}</div></section>`}
    ${PANEL_STYLE}${CAMPUS_STYLE}${PANEL_SCRIPT}`;
  return renderPage({
    title: "Unicorn — briefs",
    active: "/panel/briefs",
    heading: "Briefs",
    subtitle: "What the daily digest and scheduled playbooks filed. An agent reads unread briefs at the start of a session, then marks them read. Missed one? Mark it unread.",
    body,
    wide: false,
    preloadEnabled: !runtime.hosted,
  });
}

export async function markBriefsRead(runtime: PanelRuntime, form: FormData, url: URL, wantsJson = false): Promise<Response> {
  if (form.get("all")) {
    const marked = runtime.briefs.markAllRead
      ? await runtime.briefs.markAllRead()
      : await (async () => {
          const ids = (await runtime.briefs.list({ unreadOnly: true, limit: 1000 })).map((brief) => brief.id);
          return ids.length ? runtime.briefs.markRead(ids) : 0;
        })();
    if (wantsJson) {
      return Response.json({ ok: true, marked, all: true }, { headers: { "cache-control": "no-store" } });
    }
    return new Response(null, { status: 303, headers: { location: new URL(`/panel/briefs?marked=${marked}`, url).toString() } });
  }
  const ids = form.getAll("id").map(String).filter(Boolean);
  const marked = ids.length ? await runtime.briefs.markRead(ids) : 0;
  if (wantsJson) {
    return Response.json({ ok: true, marked, ids }, { headers: { "cache-control": "no-store" } });
  }
  return new Response(null, { status: 303, headers: { location: new URL(`/panel/briefs?marked=${marked}`, url).toString() } });
}

export async function markBriefsUnread(runtime: PanelRuntime, form: FormData, url: URL, wantsJson = false): Promise<Response> {
  const ids = form.getAll("id").map(String).filter(Boolean);
  const marked = ids.length ? await runtime.briefs.markUnread(ids) : 0;
  if (wantsJson) {
    return Response.json({ ok: true, unmarked: marked, ids }, { headers: { "cache-control": "no-store" } });
  }
  return new Response(null, { status: 303, headers: { location: new URL(`/panel/briefs?unread=${marked}`, url).toString() } });
}

// --- plans --------------------------------------------------------------------------------------

export interface PlanRow {
  kind: "weekly" | "assignment";
  subject: string;
  content: string;
  updated_at: string;
  item_title?: string | null;
  item_course?: string | null;
}

export const PLANS_JOIN_SQL = `SELECT p.kind, p.subject, p.content, p.updated_at, i.title AS item_title, i.course AS item_course
  FROM plans p
  LEFT JOIN items i
    ON p.kind = 'assignment'
   AND instr(p.subject, ':') > 1
   AND i.source = substr(p.subject, 1, instr(p.subject, ':') - 1)
   AND i.item_id = substr(p.subject, instr(p.subject, ':') + 1)
  ORDER BY p.updated_at DESC LIMIT 60`;

export async function renderPlans(
  runtime: PanelRuntime,
  url: URL,
  preloaded?: { plans?: PlanRow[]; csrf?: string },
): Promise<string> {
  const at = now(runtime);
  const zone = safeZone(runtime.timezone);
  const current = isoWeek(at.toISOString(), zone);
  const week = /^\d{4}-W\d{2}$/.test(url.searchParams.get("week") ?? "") ? url.searchParams.get("week")! : current;
  const assignment = url.searchParams.get("assignment");
  const [csrf, all] = await Promise.all([
    preloaded?.csrf ? Promise.resolve(preloaded.csrf) : computeCsrfToken(runtime.adminToken),
    preloaded?.plans
      ? Promise.resolve(preloaded.plans)
      : runtime.db
          .prepare(PLANS_JOIN_SQL)
          .all<PlanRow>()
          .then((rows) => rows.results)
          .catch((): PlanRow[] => []),
  ]);

  const titles = new Map<string, { title: string; course: string | null }>();
  for (const plan of all) {
    if (plan.kind === "assignment" && plan.item_title) {
      titles.set(plan.subject, { title: plan.item_title, course: plan.item_course ?? null });
    }
  }

  const selected = assignment
    ? all.find((plan) => plan.kind === "assignment" && plan.subject === assignment)
    : all.find((plan) => plan.kind === "weekly" && plan.subject === week);
  const back = assignment ? `/panel/plans?assignment=${encodeURIComponent(assignment)}` : `/panel/plans?week=${week}`;
  const prev = shiftWeek(week, -1);
  const next = shiftWeek(week, 1);
  const labelForWeek = (w: string) =>
    w === current ? "This week" : w === shiftWeek(current, 1) ? "Next week" : w === shiftWeek(current, -1) ? "Last week" : w;
  const weekLabel = labelForWeek(week);
  const heading = assignment ? escapeHtml(titles.get(assignment)?.title ?? assignment) : `${weekLabel} <span class="muted-h">${escapeHtml(weekRange(week))}</span>`;

  const renderSelectedCard = (plan: PlanRow | undefined, activeBack: string, activeWeek: string, isAssignment: boolean) => {
    if (!plan) {
      return `<section class="card" data-plan-card><div class="card-body" style="padding-top:18px">${
        isAssignment ? empty("plan", "This plan no longer exists.") : emptyAsk("plan", "No plan yet.", activeWeek === current ? "Plan my week." : `Plan the week of ${weekRange(activeWeek)}.`)
      }</div></section>`;
    }
    const progress = checklistProgress(plan.content);
    const complete = progress.total > 0 && progress.done === progress.total;
    return `<section class="card${complete ? " plan-complete" : ""}" data-plan-card data-plan-key="${escapeHtml(`${plan.kind}:${plan.subject}`)}" data-updated-at="${escapeHtml(plan.updated_at)}"><div class="card-head row"><div><h2 data-plan-progress-title>${progress.total ? `${progress.done} of ${progress.total} done` : "Plan"}</h2><p class="card-sub">Updated ${escapeHtml(relative(plan.updated_at, at))}. Ticking here saves straight to the plan your agents read.</p></div>${progress.total ? `<div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${progress.total}" aria-valuenow="${progress.done}"><span style="width:${(progress.done / progress.total) * 100}%"></span></div>` : ""}</div>
      <div class="card-body">${renderPlanBody(plan, csrf, activeBack)}</div></section>`;
  };

  const planCard = renderSelectedCard(selected, back, week, Boolean(assignment));

  // Pre-serialize all loaded plans so switching weeks or assignment plans on the client is 0ms instant.
  const plansPayload = all.map((plan) => {
    const isWeekly = plan.kind === "weekly";
    const planBack = isWeekly ? `/panel/plans?week=${plan.subject}` : `/panel/plans?assignment=${encodeURIComponent(plan.subject)}`;
    const p = checklistProgress(plan.content);
    const planHeading = isWeekly
      ? `${labelForWeek(plan.subject)} <span class="muted-h">${escapeHtml(weekRange(plan.subject))}</span>`
      : escapeHtml(titles.get(plan.subject)?.title ?? plan.subject);
    return {
      key: `${plan.kind}:${plan.subject}`,
      kind: plan.kind,
      subject: plan.subject,
      href: planBack,
      headingHtml: planHeading,
      subtitle: isWeekly ? "Written by your agent from your deadlines. Tick items here or in any app." : "Written by your agent. Tick items here or in any app.",
      updatedAt: plan.updated_at,
      updatedRel: relative(plan.updated_at, at),
      done: p.done,
      total: p.total,
      cardHtml: renderSelectedCard(plan, planBack, isWeekly ? plan.subject : current, !isWeekly),
    };
  });

  const list = all
    .map((plan) => {
      const isWeekly = plan.kind === "weekly";
      const href = isWeekly ? `/panel/plans?week=${plan.subject}` : `/panel/plans?assignment=${encodeURIComponent(plan.subject)}`;
      const named = plan.subject === current ? "This week" : plan.subject === shiftWeek(current, 1) ? "Next week" : plan.subject === shiftWeek(current, -1) ? "Last week" : null;
      const label = isWeekly ? (named ? `${named} · ${weekRange(plan.subject)}` : weekRange(plan.subject)) : titles.get(plan.subject)?.title ?? plan.subject;
      const course = isWeekly ? "" : titles.get(plan.subject)?.course ?? "";
      const p = checklistProgress(plan.content);
      const active = (isWeekly && !assignment && plan.subject === week) || (!isWeekly && plan.subject === assignment);
      const key = `${plan.kind}:${plan.subject}`;
      return `<li data-plan-item="${escapeHtml(key)}"${active ? ' class="active"' : ""}><a class="grow plain plan-link" href="${href}" data-plan-switch="${escapeHtml(key)}">${icon(isWeekly ? "calendar" : "plan")}${course ? `<span class="badge course">${escapeHtml(course)}</span>` : ""}<span class="truncate">${escapeHtml(label)}</span></a><span class="end tabular" data-plan-ratio="${escapeHtml(key)}">${p.total ? `${p.done}/${p.total}` : ""}</span></li>`;
    })
    .join("");

  const plansStateJson = escapeHtml(
    JSON.stringify({
      currentWeek: current,
      activeKind: assignment ? "assignment" : "weekly",
      activeSubject: assignment ?? week,
      emptyCardTemplate: `<section class="card" data-plan-card><div class="card-body" style="padding-top:18px">${emptyAsk("plan", "No plan yet.", "__ASK__").replace(/\?q=__ASK__/g, "?q=__ASK_ENC__")}</div></section>`,
      plans: plansPayload,
    }),
  );

  const body = `
    <div class="split" data-plans-root>
      <div class="col" data-plan-stage>${planCard}</div>
      <div class="col"><section class="card"><div class="card-head"><div class="card-title">${icon("plan")}<h2>All plans</h2></div></div><div class="card-body">${list ? `<ul class="list plans">${list}</ul>` : empty("plan", "None yet.")}</div></section></div>
    </div>
    <div hidden data-plans-state>${plansStateJson}</div>
    ${PANEL_STYLE}${CAMPUS_STYLE}${PANEL_SCRIPT}`;
  return renderPage({
    title: "Unicorn — plans",
    active: "/panel/plans",
    heading,
    subtitle: assignment ? "Written by your agent. Tick items here or in any app." : "Written by your agent from your deadlines. Tick items here or in any app.",
    body,
    wide: true,
    preloadEnabled: !runtime.hosted,
    actions: assignment
      ? `<a class="button secondary" href="/panel/plans" data-plan-week="${escapeHtml(current)}">${icon("calendar")}This week</a>`
      : `<a class="button secondary" href="/panel/plans?week=${prev}" data-plan-week="${escapeHtml(prev)}" data-plan-dir="-1" aria-label="Previous week" title="Previous week ([)">←</a><a class="button secondary" href="/panel/plans?week=${current}" data-plan-week="${escapeHtml(current)}" title="This week (T)">This week</a><a class="button secondary" href="/panel/plans?week=${next}" data-plan-week="${escapeHtml(next)}" data-plan-dir="1" aria-label="Next week" title="Next week (])">→</a>`,
  });
}

function renderPlanBody(plan: PlanRow, csrf: string, back: string): string {
  const lines = plan.content.split("\n");
  const tasks = new Map(listChecklistItems(plan.content).map((item) => [item.line, item]));
  const out: string[] = [];
  let buffer: string[] = [];
  let taskBuffer: string[] = [];
  const flushText = () => {
    if (buffer.length) out.push(`<div class="prose">${renderMarkdown(buffer.join("\n"))}</div>`);
    buffer = [];
  };
  const flushTasks = () => {
    if (taskBuffer.length) out.push(`<ul class="tasks">${taskBuffer.join("")}</ul>`);
    taskBuffer = [];
  };
  lines.forEach((line, index) => {
    const task = tasks.get(index);
    if (task) {
      flushText();
      taskBuffer.push(`<li class="${task.checked ? "done" : ""}" data-task-line="${index}"><form method="post" action="/panel/plans/toggle">
        <input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><input type="hidden" name="kind" value="${plan.kind}"><input type="hidden" name="subject" value="${escapeHtml(plan.subject)}">
        <input type="hidden" name="line" value="${index}"><input type="hidden" name="text" value="${escapeHtml(task.text)}"><input type="hidden" name="checked" value="${task.checked ? "0" : "1"}"><input type="hidden" name="expectedUpdatedAt" value="${escapeHtml(plan.updated_at)}"><input type="hidden" name="back" value="${escapeHtml(back)}">
        <button type="submit" class="tick" aria-pressed="${task.checked}" aria-label="${task.checked ? "Untick" : "Tick"}: ${escapeHtml(task.text)}">${icon("check")}</button>
        <span class="task-text">${renderMarkdown(task.text).replace(/^<p>|<\/p>$/g, "")}</span></form></li>`);
    } else {
      flushTasks();
      buffer.push(line);
    }
  });
  flushText();
  flushTasks();
  return out.join("");
}

const MAX_PLAN_CAS_RETRIES = 5;

export async function togglePlanItem(runtime: PanelRuntime, form: FormData, url: URL, wantsJson = false): Promise<Response> {
  const kind = String(form.get("kind")) === "assignment" ? "assignment" : "weekly";
  const subject = String(form.get("subject") ?? "");
  const rawBatch = form.get("batch");
  const line = Number(form.get("line"));
  const text = String(form.get("text") ?? "");
  const rawChecked = form.get("checked");
  const hasExplicitChecked = rawChecked === "1" || rawChecked === "0";
  const expectedUpdatedAt = form.get("expectedUpdatedAt");
  const hasExpectedRevision = typeof expectedUpdatedAt === "string" && expectedUpdatedAt.length > 0;
  const back = String(form.get("back") ?? "/panel/plans");
  const target = back.startsWith("/panel/plans") ? back : "/panel/plans";

  // Coalesced batch toggle path: when a user clicks multiple checkboxes rapidly, all queued
  // ticks flush in a single D1 CAS write instead of N sequential network roundtrips.
  if (typeof rawBatch === "string" && rawBatch.length > 0) {
    let entries: Array<{ line: number; text: string; checked: boolean }> = [];
    try {
      const parsed = JSON.parse(rawBatch);
      if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 60) {
        return Response.json({ ok: false, reason: "invalid_batch" }, { status: 400, headers: { "cache-control": "no-store" } });
      }
      entries = parsed.map((e: { line?: unknown; text?: unknown; checked?: unknown }) => ({
        line: Number(e?.line),
        text: String(e?.text ?? ""),
        checked: Boolean(e?.checked),
      }));
    } catch {
      return Response.json({ ok: false, reason: "invalid_batch" }, { status: 400, headers: { "cache-control": "no-store" } });
    }
    let ok = false;
    let reason: string | undefined;
    let finalUpdatedAt = "";
    let finalDone = 0;
    let finalTotal = 0;
    let changedCount = 0;
    for (let attempt = 0; attempt < MAX_PLAN_CAS_RETRIES; attempt += 1) {
      const plan = await runtime.repo.getPlan(kind, subject);
      if (!plan) {
        reason = "not_found";
        break;
      }
      finalUpdatedAt = plan.updatedAt;
      let nextContent = plan.content;
      const itemsByLine = new Map(listChecklistItems(plan.content).map((entry) => [entry.line, entry]));
      let mismatch = false;
      changedCount = 0;
      for (const req of entries) {
        if (!Number.isInteger(req.line) || req.line < 0) {
          mismatch = true;
          break;
        }
        const item = itemsByLine.get(req.line);
        if (!item || item.text !== req.text) {
          mismatch = true;
          break;
        }
        if (item.checked !== req.checked) {
          nextContent = toggleChecklistLine(nextContent, req.line);
          changedCount += 1;
        }
      }
      if (mismatch) {
        reason = "mismatch";
        const curProg = checklistProgress(plan.content);
        finalDone = curProg.done;
        finalTotal = curProg.total;
        break;
      }
      if (changedCount === 0) {
        ok = true;
        const curProg = checklistProgress(plan.content);
        finalDone = curProg.done;
        finalTotal = curProg.total;
        break;
      }
      let savedPlan: { updatedAt: string; content: string } | null = null;
      if (runtime.repo.compareAndSwapPlan) {
        const updated = await runtime.repo.compareAndSwapPlan(kind, subject, plan.updatedAt, nextContent);
        if (!updated) continue;
        savedPlan = updated;
      } else {
        savedPlan = await runtime.repo.savePlan(kind, subject, nextContent);
      }
      ok = true;
      finalUpdatedAt = savedPlan.updatedAt;
      const nextProgress = checklistProgress(savedPlan.content);
      finalDone = nextProgress.done;
      finalTotal = nextProgress.total;
      const recordPromise = runtime.activity
        .record({ kind: "memory", name: "plan", status: "ok", via: "panel", detail: { status: "updated", count: changedCount, subject } })
        .catch(() => undefined);
      if (runtime.waitUntil) runtime.waitUntil(recordPromise);
      else await recordPromise;
      break;
    }
    return Response.json(
      { ok, kind, subject, updatedAt: finalUpdatedAt, done: finalDone, total: finalTotal, count: changedCount, ...(reason ? { reason } : {}) },
      { status: ok ? 200 : 409, headers: { "cache-control": "no-store" } },
    );
  }

  let ok = false;
  let finalUpdatedAt = "";
  let finalChecked = false;
  let finalDone = 0;
  let finalTotal = 0;
  let reason: string | undefined;

  for (let attempt = 0; attempt < MAX_PLAN_CAS_RETRIES; attempt += 1) {
    const plan = await runtime.repo.getPlan(kind, subject);
    if (!plan) {
      reason = "not_found";
      break;
    }
    finalUpdatedAt = plan.updatedAt;
    const currentProgress = checklistProgress(plan.content);
    finalDone = currentProgress.done;
    finalTotal = currentProgress.total;

    // For legacy toggle requests without an explicit target checked state, refuse
    // to blindly invert if another writer modified the plan since the form rendered.
    if (!hasExplicitChecked && hasExpectedRevision && plan.updatedAt !== expectedUpdatedAt) {
      reason = "stale";
      break;
    }

    const item = listChecklistItems(plan.content).find((entry) => entry.line === line);
    // Only update the exact line+text the person saw; an agent may have rewritten or reordered the plan.
    if (!item || item.text !== text) {
      reason = "mismatch";
      break;
    }

    const wantChecked = rawChecked === "1" ? true : rawChecked === "0" ? false : !item.checked;
    finalChecked = item.checked;
    if (item.checked === wantChecked) {
      ok = true;
      break;
    }

    const nextContent = toggleChecklistLine(plan.content, line);
    let savedPlan: { updatedAt: string; content: string } | null = null;
    if (runtime.repo.compareAndSwapPlan) {
      const updated = await runtime.repo.compareAndSwapPlan(kind, subject, plan.updatedAt, nextContent);
      if (!updated) {
        // Another writer updated the plan between getPlan and CAS UPDATE — retry on the fresh revision.
        continue;
      }
      savedPlan = updated;
    } else {
      savedPlan = await runtime.repo.savePlan(kind, subject, nextContent);
    }
    ok = true;
    finalChecked = wantChecked;
    finalUpdatedAt = savedPlan.updatedAt;
    const nextProgress = checklistProgress(savedPlan.content);
    finalDone = nextProgress.done;
    finalTotal = nextProgress.total;

    const recordPromise = runtime.activity
      .record({ kind: "memory", name: "plan", status: "ok", via: "panel", detail: { status: wantChecked ? "ticked" : "unticked", subject } })
      .catch(() => undefined);
    if (runtime.waitUntil) {
      runtime.waitUntil(recordPromise);
    } else {
      await recordPromise;
    }
    break;
  }

  if (wantsJson) {
    return Response.json(
      { ok, kind, subject, line, checked: finalChecked, updatedAt: finalUpdatedAt, done: finalDone, total: finalTotal, ...(reason ? { reason } : {}) },
      { status: ok ? 200 : 409, headers: { "cache-control": "no-store" } },
    );
  }
  return new Response(null, { status: 303, headers: { location: new URL(target, url).toString() } });
}

/**
 * POST /panel/plans/status: move one task between Planned, Achieving and Completed (the Overview
 * board). Writes "[ ]", "[/]" or "[x]" on that line only, and only if the line still reads as the
 * person saw it: an agent may have rewritten the plan since.
 */
export async function setPlanItemStatus(runtime: PanelRuntime, form: FormData): Promise<Response> {
  const kind = String(form.get("kind")) === "assignment" ? "assignment" : "weekly";
  const subject = String(form.get("subject") ?? "");
  const line = Number(form.get("line"));
  const text = String(form.get("text") ?? "");
  const status = String(form.get("status") ?? "") as ChecklistStatus;
  const headers = { "cache-control": "no-store" };
  if (!Number.isInteger(line) || line < 0 || !["todo", "doing", "done"].includes(status)) {
    return Response.json({ ok: false, reason: "invalid" }, { status: 400, headers });
  }
  for (let attempt = 0; attempt < MAX_PLAN_CAS_RETRIES; attempt += 1) {
    const plan = await runtime.repo.getPlan(kind, subject);
    if (!plan) return Response.json({ ok: false, reason: "not_found" }, { status: 409, headers });
    const item = listChecklistItems(plan.content).find((entry) => entry.line === line);
    if (!item || item.text !== text) return Response.json({ ok: false, reason: "mismatch" }, { status: 409, headers });
    if (item.status === status) {
      return Response.json({ ok: true, kind, subject, line, status, updatedAt: plan.updatedAt, ...checklistProgress(plan.content) }, { headers });
    }
    const nextContent = setChecklistStatus(plan.content, line, status);
    let saved: { updatedAt: string; content: string } | null;
    if (runtime.repo.compareAndSwapPlan) {
      saved = await runtime.repo.compareAndSwapPlan(kind, subject, plan.updatedAt, nextContent);
      if (!saved) continue;
    } else {
      saved = await runtime.repo.savePlan(kind, subject, nextContent);
    }
    const recordPromise = runtime.activity
      .record({ kind: "memory", name: "plan", status: "ok", via: "panel", detail: { status: status === "done" ? "ticked" : status === "doing" ? "started" : "unticked", subject } })
      .catch(() => undefined);
    if (runtime.waitUntil) runtime.waitUntil(recordPromise);
    else await recordPromise;
    return Response.json({ ok: true, kind, subject, line, status, updatedAt: saved.updatedAt, ...checklistProgress(saved.content) }, { headers });
  }
  return Response.json({ ok: false, reason: "conflict" }, { status: 409, headers });
}

// --- search -------------------------------------------------------------------------------------

export async function renderSearchJson(runtime: PanelRuntime, url: URL): Promise<Response> {
  const at = now(runtime);
  const zone = safeZone(runtime.timezone);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
  const course = (url.searchParams.get("course") ?? "").trim().toUpperCase() || undefined;
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 30, 1), 50);
  if (!q) {
    return Response.json({ ok: true, query: "", count: 0, html: "", items: [] }, { headers: { "cache-control": "no-store" } });
  }
  try {
    const results = await runtime.repo.searchItems({ query: q, course, limit });
    const rows = results
      .map((item) => {
        const title = itemTitleLink(item);
        return `<li class="result">${sourceTile(item.source, "sm")}<div class="grow">
          <div class="result-title">${item.course ? `<a class="badge course" href="/panel/units/${encodeURIComponent(item.course)}">${escapeHtml(item.course)}</a>` : ""}<span>${title}</span>${item.staff ? '<span class="badge">staff</span>' : ""}</div>
          ${item.snippet ? `<p class="snippet">${escapeHtml(item.snippet)}</p>` : ""}
          <p class="result-meta">${escapeHtml(SOURCE_NAMES[item.source] ?? item.source)} · ${escapeHtml(item.kind)} · ${escapeHtml(formatIn(item.timestamp, zone, { day: "numeric", month: "short", year: "numeric" }))}${item.dueAt ? ` · due ${escapeHtml(relative(item.dueAt, at))}` : ""}</p>
        </div></li>`;
      })
      .join("");
    const html = `<section class="card"><div class="card-head row"><h2>${results.length} result${results.length === 1 ? "" : "s"}${course ? ` in ${escapeHtml(course)}` : ""}</h2></div><div class="card-body">${rows ? `<ul class="list results">${rows}</ul>` : empty("search", "No matches.")}</div></section>`;
    const items = results.slice(0, 8).map((item) => {
      const thread = item.source === "campus-ed" ? item.itemId.match(/^thread:(\d+)$/) : null;
      return {
        title: item.title,
        course: item.course,
        kind: item.kind,
        source: SOURCE_NAMES[item.source] ?? item.source,
        href: thread ? `/panel/ed/${thread[1]}` : item.url,
        external: !thread && Boolean(item.url),
        due: item.dueAt ? relative(item.dueAt, at) : null,
      };
    });
    return Response.json({ ok: true, query: q, count: results.length, html, items }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json(
      { ok: false, query: q, error: "That search couldn't run. Try plain words without quotes or symbols." },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }
}

export async function renderSearch(runtime: PanelRuntime, url: URL): Promise<string> {
  const at = now(runtime);
  const zone = safeZone(runtime.timezone);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
  const course = (url.searchParams.get("course") ?? "").trim().toUpperCase() || undefined;
  let results: ItemSummary[] = [];
  let failed = false;
  if (q) {
    try {
      results = await runtime.repo.searchItems({ query: q, course, limit: 50 });
    } catch {
      failed = true;
    }
  }
  const rows = results
    .map((item) => {
      const title = itemTitleLink(item);
      return `<li class="result">${sourceTile(item.source, "sm")}<div class="grow">
        <div class="result-title">${item.course ? `<a class="badge course" href="/panel/units/${encodeURIComponent(item.course)}">${escapeHtml(item.course)}</a>` : ""}<span>${title}</span>${item.staff ? '<span class="badge">staff</span>' : ""}</div>
        ${item.snippet ? `<p class="snippet">${escapeHtml(item.snippet)}</p>` : ""}
        <p class="result-meta">${escapeHtml(SOURCE_NAMES[item.source] ?? item.source)} · ${escapeHtml(item.kind)} · ${escapeHtml(formatIn(item.timestamp, zone, { day: "numeric", month: "short", year: "numeric" }))}${item.dueAt ? ` · due ${escapeHtml(relative(item.dueAt, at))}` : ""}</p>
      </div></li>`;
    })
    .join("");
  const body = `
    <form class="search-big" method="get" action="/panel/search" role="search" data-live-search>
      ${icon("search")}<input type="search" name="q" value="${escapeHtml(q)}" placeholder="Search posts, assignments, announcements, emails…" aria-label="Search" autofocus>
      ${course ? `<input type="hidden" name="course" value="${escapeHtml(course)}">` : ""}<button type="submit">Search</button>
    </form>
    <div data-search-results>${
      !q
        ? `<p class="muted small">Matches titles and bodies across every source. Add a unit code (e.g. <code>FIT2004 exam</code>) to narrow it down.</p>`
        : failed
          ? `<p class="notice error" role="alert">That search couldn't run. Try plain words without quotes or symbols.</p>`
          : `<section class="card"><div class="card-head row"><h2>${results.length} result${results.length === 1 ? "" : "s"}${course ? ` in ${escapeHtml(course)}` : ""}</h2></div><div class="card-body">${rows ? `<ul class="list results">${rows}</ul>` : empty("search", "No matches.")}</div></section>`
    }</div>
    ${PANEL_STYLE}${CAMPUS_STYLE}${PANEL_SCRIPT}`;
  return renderPage({
    title: q ? `Unicorn — ${q}` : "Unicorn — search",
    active: "/panel/search",
    heading: "Search",
    subtitle: "The same full-text index your agents query with search_items.",
    body,
    wide: false,
    preloadEnabled: !runtime.hosted,
  });
}

// --- dates --------------------------------------------------------------------------------------

/** ISO week ("2026-W45") of an instant, in the user's timezone. */
export function isoWeek(iso: string, zone: string): string {
  const [y, m, d] = dayKey(iso, zone).split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((date.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** Monday of an ISO week, as a UTC midnight ISO string. */
function mondayOf(week: string): Date {
  const [year, w] = week.split("-W").map(Number);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() || 7) - 1) * 86_400_000);
  return new Date(monday.getTime() + (w - 1) * 7 * 86_400_000);
}

function shiftWeek(week: string, delta: number): string {
  return isoWeek(new Date(mondayOf(week).getTime() + delta * 7 * 86_400_000 + 12 * 3_600_000).toISOString(), "UTC");
}

function weekRange(week: string): string {
  const monday = mondayOf(week);
  const sunday = new Date(monday.getTime() + 6 * 86_400_000);
  const fmt = (date: Date) => formatIn(date.toISOString(), "UTC", { day: "numeric", month: "short" });
  return `${fmt(monday)} – ${fmt(sunday)}`;
}

function weekStart(iso: string, zone: string): string {
  return mondayOf(isoWeek(iso, zone)).toISOString();
}

export const CAMPUS_STYLE = "";

// --- Ed thread reader ----------------------------------------------------------------------------
//
// /panel/ed/<thread id>: the question, its answers and the comments under each, read live from Ed
// with the stored token, so a post opens here instead of on edstem.org. Ed's plain-text `document`
// is shown as written; "Open in Ed" is there for images, code formatting and replying.

export async function renderEdThread(runtime: PanelRuntime, threadId: number): Promise<string> {
  const at = now(runtime);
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
          problem: 'Ed isn\'t connected. Add an Ed token in <a href="/settings#source-ed">Settings</a> to read threads here.',
        }),
  ]);
  const { view, problem } = fetched;
  const edUrl = view?.url ?? known?.url ?? null;
  const course = known?.course ? `<a class="badge course" href="/panel/units/${encodeURIComponent(known.course)}">${escapeHtml(known.course)}</a> ` : "";
  const post = (entry: EdPost, kind: "question" | "answer" | "comment"): string => {
    const role = entry.role && entry.role !== "student" ? `<span class="badge">${escapeHtml(entry.role === "admin" ? "staff" : entry.role)}</span>` : "";
    const endorsed = entry.endorsed ? `<span class="badge ok">${icon("check")}Endorsed</span>` : "";
    const votes = entry.votes > 0 ? `<span class="muted small tabular">${entry.votes} vote${entry.votes === 1 ? "" : "s"}</span>` : "";
    const replies = entry.replies.length ? `<ol class="ed-replies">${entry.replies.map((reply) => `<li>${post(reply, "comment")}</li>`).join("")}</ol>` : "";
    return `<article class="ed-post ed-${kind}">
      <header class="ed-by"><strong>${escapeHtml(entry.author)}</strong>${role}${endorsed}<span class="muted small">${entry.at ? escapeHtml(shortAgo(entry.at, at)) : ""}</span>${votes}</header>
      <div class="ed-body">${escapeHtml(entry.body.trim()) || '<span class="muted">(no text)</span>'}</div>
      ${replies}
    </article>`;
  };
  const section = (kind: "answer" | "comment", posts: EdPost[]) => {
    if (!posts.length) return "";
    const heading = `${posts.length} ${kind}${posts.length === 1 ? "" : "s"}`;
    return `<section class="card ed-thread-part" aria-label="${heading}"><div class="card-head"><h2>${heading}</h2></div><div class="card-body">${posts.map((entry) => post(entry, kind)).join("")}</div></section>`;
  };
  const body = view
    ? `<section class="card"><div class="card-body">${post(view.post, "question")}</div></section>
       ${section("answer", view.answers)}
       ${section("comment", view.comments)}
       ${view.answers.length + view.comments.length === 0 ? `<p class="muted ed-quiet">No replies yet.</p>` : ""}`
    : `<section class="card"><div class="card-body"><p class="ed-problem" role="alert">${problem}</p></div></section>`;
  return renderPage({
    title: `Unicorn — ${view?.title ?? known?.title ?? "Ed thread"}`,
    active: "/panel/changes",
    heading: escapeHtml(view?.title ?? known?.title ?? "Ed thread"),
    subtitle: `${course}${view?.category ? `${escapeHtml(view.category)} · ` : ""}Ed Discussion, read live.`,
    body: `${body}${PANEL_STYLE}${ED_STYLE}`,
    preloadEnabled: !runtime.hosted,
    actions: edUrl ? `<a class="button secondary" href="${escapeHtml(edUrl)}" target="_blank" rel="noopener">Open in Ed${icon("external")}</a>` : "",
  });
}

const ED_STYLE = "";
