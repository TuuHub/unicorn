// A student's own word on a deadline the sources get wrong: "I've done this" when the LMS never
// records a hand-in (a quiz taken on paper, a lab marked in class), or "this isn't a real
// deadline" for an item with a date it doesn't need. Kept as one JSON row in `settings` so no
// schema change is needed, keyed by `source:itemId`. A sync never overwrites it.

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
  return marks;
}

/**
 * Applies the student's marks: an ignored deadline leaves the list, a done one counts as handed in
 * (state "done") and keeps `markedBy` so the panel can offer to undo it.
 */
export function applyDeadlineMarks<T extends { source: string; itemId: string; state?: string | null }>(
  items: T[],
  marks: DeadlineMarks,
): Array<T & { markedBy?: DeadlineMark }> {
  if (Object.keys(marks).length === 0) return items;
  const out: Array<T & { markedBy?: DeadlineMark }> = [];
  for (const item of items) {
    const entry = marks[markKey(item.source, item.itemId)];
    if (!entry) out.push(item);
    else if (entry.mark === "done") out.push({ ...item, state: "done", markedBy: "done" });
  }
  return out;
}

export async function handleDeadlineMarkPost(db: D1Database, form: FormData, now: Date): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  const source = String(form.get("source") ?? "");
  const itemId = String(form.get("itemId") ?? "");
  const raw = String(form.get("mark") ?? "");
  const mark: DeadlineMark | null = raw === "done" || raw === "ignored" ? raw : raw === "clear" ? null : (undefined as never);
  if (!source || !itemId || source.length > 64 || itemId.length > 256 || mark === undefined) {
    return Response.json({ ok: false, reason: "invalid" }, { status: 400, headers });
  }
  await saveDeadlineMark(db, source, itemId, mark, now);
  return Response.json({ ok: true, source, itemId, mark: mark ?? "clear" }, { headers });
}
