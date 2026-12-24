// A student's own word on a deadline the sources get wrong: "I've done this" when the site never
// records a hand-in (a quiz taken on paper, a lab marked in class), or "this isn't a real
// deadline" for an item with a date it doesn't need. Kept as one JSON row in `settings`, keyed by
// `source:itemId`. A sync never overwrites it.

export type DeadlineMark = "done" | "ignored";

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

export async function saveDeadlineMark(db: D1Database, source: string, itemId: string, mark: DeadlineMark | null, now: Date): Promise<void> {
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
}

/**
 * Deadlines as the student has said they are: a done one counts as handed in (state "done") and
 * keeps `markedBy` so the panel can offer to undo it; an ignored one leaves the list for `hidden`,
 * where it can be brought back.
 */
export function partitionDeadlines<T extends { source: string; itemId: string; state?: string | null }>(
  items: T[],
  marks: DeadlineMarks,
): { shown: Array<T & { markedBy?: "done" }>; hidden: T[] } {
  const shown: Array<T & { markedBy?: "done" }> = [];
  const hidden: T[] = [];
  for (const item of items) {
    const mark = marks[markKey(item.source, item.itemId)]?.mark;
    if (mark === "ignored") hidden.push(item);
    else shown.push(mark === "done" ? { ...item, state: "done", markedBy: "done" } : item);
  }
  return { shown, hidden };
}

/** Loads the marks and applies them: one function, so the panel and the reminders can't disagree about what is due. */
export async function studentDeadlines<T extends { source: string; itemId: string; state?: string | null }>(db: D1Database, items: T[]) {
  return partitionDeadlines(items, await loadDeadlineMarks(db));
}

export async function handleDeadlineMarkPost(db: D1Database, form: FormData, now: Date): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  const source = String(form.get("source") ?? "");
  const itemId = String(form.get("itemId") ?? "");
  const mark = String(form.get("mark") ?? "");
  if (!source || !itemId || source.length > 64 || itemId.length > 256 || !["done", "ignored", "clear"].includes(mark)) {
    return Response.json({ ok: false, reason: "invalid" }, { status: 400, headers });
  }
  await saveDeadlineMark(db, source, itemId, mark === "clear" ? null : (mark as DeadlineMark), now);
  return Response.json({ ok: true, source, itemId, mark }, { headers });
}
