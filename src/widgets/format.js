// Date/time and change-phrasing helpers shared by every widget (ADR-0037).
// Formatting goes through Intl so it respects the payload's own timezone
// (StatusView.timezone) when the caller passes one, falling back to the
// browser's when it doesn't.
//
// Dual-mode module: see markdown.js for why this file also runs as a plain
// inlined script.

const DATE_FMT_CACHE = new Map();
const DAY_KEY_FMT_CACHE = new Map();
let cachedRtf = null;

function getDateTimeFormat(timezone, options) {
  const key = `${timezone || ""}|${options ? JSON.stringify(options) : ""}`;
  let fmt = DATE_FMT_CACHE.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(undefined, { timeZone: timezone || undefined, ...options });
    if (DATE_FMT_CACHE.size >= 128) {
      const oldest = DATE_FMT_CACHE.keys().next().value;
      if (oldest !== undefined) DATE_FMT_CACHE.delete(oldest);
    }
    DATE_FMT_CACHE.set(key, fmt);
  }
  return fmt;
}

function getRelativeTimeFormat() {
  if (!cachedRtf) {
    cachedRtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  }
  return cachedRtf;
}

export function formatDateTime(iso, timezone, options) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return getDateTimeFormat(timezone, options).format(date);
}

const RELATIVE_UNITS = [
  ["year", 60 * 60 * 24 * 365],
  ["month", 60 * 60 * 24 * 30],
  ["week", 60 * 60 * 24 * 7],
  ["day", 60 * 60 * 24],
  ["hour", 60 * 60],
  ["minute", 60],
];

// `pastFacing` is for fields that only ever record something that already
// happened (createdAt, lastSyncAt, a ChangeEvent's `at`): a positive diff
// there is clock skew between our clock and the reader's, not a real future
// event, so it clamps to "now" instead of a nonsensical "in 10 hours".
// Deadlines (dueAt) are genuinely future-facing and must never pass this.
export function formatRelativeTime(iso, now, timezone, pastFacing) {
  if (!iso) return null;
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return null;
  const reference = now instanceof Date ? now : new Date();
  const diffSeconds = (then.getTime() - reference.getTime()) / 1000;
  const rtf = getRelativeTimeFormat();
  if (pastFacing && diffSeconds > 0) return rtf.format(0, "second");
  for (const [unit, secondsInUnit] of RELATIVE_UNITS) {
    if (Math.abs(diffSeconds) >= secondsInUnit) {
      return rtf.format(Math.round(diffSeconds / secondsInUnit), unit);
    }
  }
  return rtf.format(Math.round(diffSeconds / 60), "minute") || rtf.format(0, "second");
}

// A stable, locale-independent calendar-day key ("2026-09-26"), for grouping
// and comparing dates without a timezone-sensitive Date subtraction.
function dayKey(date, timezone) {
  const key = timezone || "";
  let fmt = DAY_KEY_FMT_CACHE.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone || undefined,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    if (DAY_KEY_FMT_CACHE.size >= 64) {
      const oldest = DAY_KEY_FMT_CACHE.keys().next().value;
      if (oldest !== undefined) DAY_KEY_FMT_CACHE.delete(oldest);
    }
    DAY_KEY_FMT_CACHE.set(key, fmt);
  }
  return fmt.format(date);
}

function daysBetween(fromKey, toKey) {
  return Math.round((Date.parse(`${toKey}T00:00:00Z`) - Date.parse(`${fromKey}T00:00:00Z`)) / 86_400_000);
}

// Today / Tomorrow / weekday name (within the next week) / calendar date —
// the order a student actually scans a deadline list in.
export function dayLabel(iso, now, timezone) {
  const date = new Date(iso);
  const reference = now instanceof Date ? now : new Date();
  const today = dayKey(reference, timezone);
  const key = dayKey(date, timezone);
  if (key === today) return "Today";
  const diffDays = daysBetween(today, key);
  if (diffDays === 1) return "Tomorrow";
  if (diffDays > 1 && diffDays < 7) {
    return getDateTimeFormat(timezone, { weekday: "long" }).format(date);
  }
  const sameYear = key.slice(0, 4) === today.slice(0, 4);
  return formatDateTime(iso, timezone, { month: "short", day: "numeric", year: sameYear ? undefined : "numeric" });
}

// Groups items carrying a dueAt into ordered day buckets: an "Overdue" group
// first (danger colour, in the widget's CSS, not here), then Today, Tomorrow,
// weekday names, then calendar dates in order. Items without a dueAt are
// dropped — the caller decides what to do with those separately.
export function groupByDay(items, now, timezone) {
  const reference = now instanceof Date ? now : new Date();
  const today = dayKey(reference, timezone);
  const overdue = [];
  const buckets = new Map();

  for (const item of items) {
    if (!item.dueAt) continue;
    const due = new Date(item.dueAt);
    if (Number.isNaN(due.getTime())) continue;
    const key = dayKey(due, timezone);
    if (daysBetween(today, key) < 0) {
      overdue.push(item);
      continue;
    }
    if (!buckets.has(key)) buckets.set(key, { key, label: dayLabel(item.dueAt, reference, timezone), items: [] });
    buckets.get(key).items.push(item);
  }

  const ordered = [...buckets.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const groups = [];
  if (overdue.length > 0) {
    overdue.sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime());
    groups.push({ key: "overdue", label: "Overdue", items: overdue, overdue: true });
  }
  groups.push(...ordered);
  return groups;
}

// Human phrasing for a ChangeEvent (door-contracts.ts), matching ADR-0037's
// own examples ("Deadline moved Fri 3 Oct 23:55 -> Mon 6 Oct 09:00").
export function phraseChange(event, timezone) {
  const fmt = (iso) =>
    formatDateTime(iso, timezone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  switch (event.type) {
    case "deadline.changed":
      return `Deadline moved ${fmt(event.before) ?? "unknown"} → ${fmt(event.after) ?? "unknown"}`;
    case "grade.changed":
      return `Grade ${event.before ?? "—"} → ${event.after ?? "—"}`;
    case "state.changed":
      return `Status ${event.before ?? "—"} → ${event.after ?? "—"}`;
    case "content.changed":
      return "Content changed";
    case "notice.posted":
      return event.title ? `New staff notice: ${event.title}` : "New staff notice";
    case "item.added":
      return `New: ${event.title}`;
    case "item.archived":
      return `Archived: ${event.title}`;
    case "item.restored":
      return `Restored: ${event.title}`;
    default:
      return event.title || event.type;
  }
}

// Human labels for the built-in source ids. Kept in sync by hand with
// SOURCE_LABELS in src/mcp/door-repository.ts — that copy builds
// SourceStatus.label server-side, this one labels the raw ids CourseView.sources
// sends the client (door-contracts.ts is a fixed wire shape: string[], not
// pre-labelled). Widget JS and the Worker never share a runtime, so this is
// the one place every widget gets a source label from — never format one ad hoc.
const SOURCE_LABELS = {
  "campus-moodle": "Moodle",
  "campus-ed": "Ed",
  "campus-canvas": "Canvas",
  gmail: "Gmail",
};

export function sourceLabel(id) {
  if (SOURCE_LABELS[id]) return SOURCE_LABELS[id];
  return String(id ?? "")
    .replace(/^campus-/, "")
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

if (typeof window !== "undefined") {
  window.Unicorn = window.Unicorn || {};
  window.Unicorn.format = { formatDateTime, formatRelativeTime, dayLabel, groupByDay, phraseChange, sourceLabel };
}
