// Moodle's gradebook has a mark and the marker's comment. Whether the marker also returned a file or
// filled in a rubric is only on the assignment's own page. Asked for "the feedback file", an agent
// read the marks, stopped there, and never said that there is none. So the marks bring it along.
//
// Moodle answers one student's requests one after the other, about a second each, and Cloudflare's
// free plan allows 50 calls out for one request. So a page looks up a few, those that lost the most
// first, and keeps each until its mark changes. The next page has them and looks up the next few.
// The hourly sync reads the marks without this: with it, most of Moodle's lists failed.

type Entry = Record<string, unknown>;

const SOURCE = "moodle:marks";
/** Looked up for one page, at once, and for how long the page waits. */
const AT_MOST = 5;
const AT_ONCE = 2;
const WAIT_MS = 5_000;
/** A marker can add a file later and leave the mark as it is. */
const FRESH_DAYS = 7;

export interface MarkerDeps {
  db: D1Database;
  /** What the assignment's page says of the marker; undefined when it doesn't say. */
  read(id: number): Promise<unknown>;
  /** The student asked for a page read now. */
  live?: boolean;
  now?: () => Date;
  waitMs?: number;
}

/** Adds `marker` (comments, files, criteria) to the marked assignments of a grades answer, as far as it is known. */
export async function withMarkers(grades: unknown, deps: MarkerDeps): Promise<unknown> {
  const units = (grades as { grades?: Array<{ items?: Entry[] }> } | null)?.grades;
  if (!Array.isArray(units)) return grades;
  const marked = units.flatMap((unit) => unit.items ?? []).filter((item) => item.type === "assign" && typeof item.id === "number" && lost(item) > 0);
  if (!marked.length) return grades;
  const now = deps.now?.() ?? new Date();
  const found = new Map<Entry, unknown>();
  const kept = await keptMarkers(deps.db).catch(() => new Map<string, { data: unknown; fresh: string }>());
  const waiting = marked
    .filter((item) => {
      const row = kept.get(keyOf(item));
      if (row) found.set(item, row.data);
      return !row || deps.live || row.fresh <= now.toISOString();
    })
    // Those never looked up come before those that are only old.
    .sort((a, b) => Number(found.has(a)) - Number(found.has(b)) || lost(b) - lost(a))
    .slice(0, AT_MOST);
  let open = true;
  const work = Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let item = waiting.shift(); item && open; item = waiting.shift()) {
        const marker = await deps.read(item.id as number).catch(() => undefined);
        if (!marker) continue;
        found.set(item, marker);
        await keep(deps.db, item, marker, now).catch(() => undefined);
      }
    }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise((resolve) => (timer = setTimeout(resolve, deps.waitMs ?? WAIT_MS)))]);
  clearTimeout(timer);
  open = false;
  return { ...(grades as Entry), grades: units.map((unit) => ({ ...unit, ...(unit.items ? { items: unit.items.map((item) => (found.has(item) ? { ...item, marker: found.get(item) } : item)) } : {}) })) };
}

/** The part of the marks that was lost, 1 when the scale isn't known; 0 for full marks and for none given. */
export function lost(item: Entry): number {
  const grade = String(item.grade ?? "").trim();
  if (!grade || grade === "-") return 0;
  const top = Number(/^0\s*[–-]\s*([\d.]+)$/.exec(String(item.range ?? "").trim())?.[1]);
  const got = Number(grade);
  return top > 0 && Number.isFinite(got) ? Math.max(0, 1 - got / top) : 1;
}

const keyOf = (item: Entry) => JSON.stringify({ id: item.id, grade: String(item.grade) });

async function keptMarkers(db: D1Database): Promise<Map<string, { data: unknown; fresh: string }>> {
  const { results } = await db.prepare("SELECT args, data_json, fresh_until FROM kept_lists WHERE source = ? AND op = 'marker'").bind(SOURCE).all<{ args: string; data_json: string; fresh_until: string }>();
  return new Map(results.map((row) => [row.args, { data: JSON.parse(row.data_json) as unknown, fresh: row.fresh_until }]));
}

async function keep(db: D1Database, item: Entry, marker: unknown, now: Date): Promise<void> {
  const until = new Date(now.getTime() + FRESH_DAYS * 86_400_000).toISOString();
  await db
    .prepare("INSERT OR REPLACE INTO kept_lists (source, op, args, data_json, read_at, fresh_until, used_at) VALUES (?1, 'marker', ?2, ?3, ?4, ?5, ?4)")
    .bind(SOURCE, keyOf(item), JSON.stringify(marker), now.toISOString(), until)
    .run();
}
