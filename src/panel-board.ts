// The Overview's layout: which widgets it shows, in what order, at what width. One JSON row in
// `settings` (key "overview_board"); the panel app draws the widgets and posts the edited layout.

export type WidgetSize = "xs" | "s" | "m" | "l";
export interface BoardSlot {
  id: WidgetId;
  size: WidgetSize;
}

export const WIDGETS = {
  due: "Due soon",
  changes: "What changed",
  units: "Units",
  plan: "This week's plan",
  grades: "Grades",
  clock: "Clock",
  week: "Semester week",
  calendar: "Calendar",
  notes: "Notes",
  classes: "Classes",
  focus: "Focus",
} as const;
export type WidgetId = keyof typeof WIDGETS;

// What is due and what is new first, then a glance row (the time, the week, a focus timer), the
// plan, the day's classes beside the month, and the units beside the notes.
export const DEFAULT_BOARD: BoardSlot[] = [
  { id: "due", size: "m" },
  { id: "changes", size: "s" },
  { id: "clock", size: "xs" },
  { id: "week", size: "xs" },
  { id: "focus", size: "xs" },
  { id: "plan", size: "l" },
  { id: "classes", size: "m" },
  { id: "calendar", size: "s" },
  { id: "units", size: "m" },
  { id: "notes", size: "s" },
];

const SIZES: WidgetSize[] = ["xs", "s", "m", "l"];

/** Keeps known widgets with a valid size, once each, in order. Anything else falls back to the default. */
export function parseBoard(value: unknown): BoardSlot[] {
  if (!Array.isArray(value)) return DEFAULT_BOARD;
  const seen = new Set<string>();
  const slots: BoardSlot[] = [];
  for (const entry of value) {
    const id = (entry as { id?: unknown })?.id;
    const size = (entry as { size?: unknown })?.size;
    if (typeof id !== "string" || !(id in WIDGETS) || seen.has(id)) continue;
    seen.add(id);
    slots.push({ id: id as WidgetId, size: SIZES.includes(size as WidgetSize) ? (size as WidgetSize) : "s" });
  }
  return slots;
}

export async function saveBoard(db: D1Database, slots: BoardSlot[] | null): Promise<void> {
  if (slots === null) {
    await db.prepare("DELETE FROM settings WHERE key = 'overview_board'").run();
    return;
  }
  await db
    .prepare(
      `INSERT INTO settings (key, value_json, updated_at) VALUES ('overview_board', ?, ?)
       ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    )
    .bind(JSON.stringify(slots), new Date().toISOString())
    .run();
}

/** POST /panel/board: `reset=1` restores the default, otherwise `layout` is the edited board. */
export async function handleBoardPost(db: D1Database, form: FormData): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  if (form.get("reset")) {
    await saveBoard(db, null);
    return Response.json({ ok: true, reset: true, layout: DEFAULT_BOARD }, { headers });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(form.get("layout") ?? ""));
  } catch {
    return Response.json({ ok: false, error: "Invalid layout." }, { status: 400, headers });
  }
  const layout = parseBoard(parsed);
  await saveBoard(db, layout);
  return Response.json({ ok: true, reset: false, layout }, { headers });
}
