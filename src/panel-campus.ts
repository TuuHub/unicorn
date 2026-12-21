// What the panel reads and writes about the synced items: recent changes, the deadlines as a
// calendar file, moving an item to another assignment, and search.

import { ItemReader, type ItemSummary } from "./items";
import type { PanelRuntime } from "./panel";
import { itemHref, relative, SOURCE_NAMES } from "./panel-kit";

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

export async function recentChanges(
  db: D1Database,
  options: { course?: string; limit: number },
): Promise<ChangeRow[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (options.course) {
    conditions.push("i.course = ?");
    values.push(options.course.toUpperCase());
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
       WHERE ${conditions.join(" AND ")}
       ORDER BY c.seq DESC LIMIT ?`,
    )
    .bind(...values, options.limit)
    .all<ChangeRow>();
  return rows.results;
}

export async function renderDeadlinesIcs(runtime: PanelRuntime, url: URL): Promise<Response> {
  const at = runtime.now?.() ?? new Date();
  const course = (url.searchParams.get("course") ?? "").trim().toUpperCase() || undefined;
  const items = await new ItemReader(runtime.db).upcoming({ days: 120, course, includeOverdue: false, now: at }).catch((): ItemSummary[] => []);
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

/** "FIT3171 Databases - S2 2026" reads "Databases" beside the code and term the page already shows. */
export function unitName(title: string | null, code: string, term: string | null): string {
  let name = (title ?? "").trim();
  if (name.toUpperCase().startsWith(code.toUpperCase())) name = name.slice(code.length).replace(/^[\s:–—-]+/, "");
  if (term) name = name.replace(new RegExp(`\\s*[-–—(]\\s*${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)?\\s*$`, "i"), "");
  return name.trim();
}

/** POST /panel/label: moves one item to another assignment of its unit. A sync leaves it there. */
export async function moveItem(db: D1Database, form: FormData): Promise<Response> {
  const input = { source: String(form.get("source") ?? ""), itemId: String(form.get("itemId") ?? ""), bucket: String(form.get("bucket") ?? "") };
  const result = input.source && input.itemId && input.bucket ? await new ItemReader(db).labelItems([input], "client") : null;
  const ok = result?.updated === 1;
  return Response.json({ ok, ...input }, { status: ok ? 200 : 400, headers: { "cache-control": "no-store" } });
}

/** GET /panel/api/search?q=: for the command palette. */
export async function searchItems(runtime: PanelRuntime, url: URL): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
  if (!query) return Response.json({ ok: true, query, items: [] }, { headers });
  const at = runtime.now?.() ?? new Date();
  const items = await new ItemReader(runtime.db).searchItems({ query, limit: 12 });
  return Response.json(
    {
      ok: true,
      query,
      items: items.map((item) => {
        const target = itemHref(item);
        return {
          title: item.title,
          course: item.course,
          kind: item.kind,
          source: SOURCE_NAMES[item.source] ?? item.source,
          href: target?.href ?? null,
          external: target?.external ?? false,
          due: item.dueAt ? relative(item.dueAt, at) : null,
        };
      }),
    },
    { headers },
  );
}
