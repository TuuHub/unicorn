// Date/time and change-phrasing helpers shared by widgets (ADR-0037).

const DATE_CACHE = new Map();
const DAY_CACHE = new Map();
let cachedRtf = null;

const WD_OPTS = { weekday: "long" };
const MD_OPTS = { month: "short", day: "numeric" };
const MDY_OPTS = { month: "short", day: "numeric", year: "numeric" };
const CHG_OPTS = { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };

function optsKey(opts) {
  let k = "";
  if (opts) for (const p in opts) if (opts[p] !== undefined) k += `${p}=${opts[p]};`;
  return k;
}

function makeFmt(locale, tz, opts) {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone: tz || undefined, ...opts });
  } catch {
    return new Intl.DateTimeFormat(locale, { ...opts, timeZone: undefined });
  }
}

function cacheSet(map, max, key, val) {
  if (map.size >= max) map.delete(map.keys().next().value);
  map.set(key, val);
  return val;
}

function getFmt(tz, opts, preset) {
  const key = `${tz || ""}|${preset ?? optsKey(opts)}`;
  return DATE_CACHE.get(key) || cacheSet(DATE_CACHE, 128, key, makeFmt(undefined, tz, opts));
}

export function formatDateTime(iso, timezone, options) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : getFmt(timezone, options).format(d);
}

const UNITS = [
  ["year", 31536000],
  ["month", 2592000],
  ["week", 604800],
  ["day", 86400],
  ["hour", 3600],
  ["minute", 60],
];

export function formatRelativeTime(iso, now, timezone, pastFacing) {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const diff = (t - (now instanceof Date ? now.getTime() : Date.now())) / 1000;
  const rtf = cachedRtf || (cachedRtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }));
  if (pastFacing && diff > 0) return rtf.format(0, "second");
  const abs = Math.abs(diff);
  for (const [unit, sec] of UNITS) {
    if (abs >= sec) return rtf.format(Math.round(diff / sec), unit);
  }
  return rtf.format(Math.round(diff / 60), "minute") || rtf.format(0, "second");
}

function dayKey(date, tz) {
  const k = tz || "";
  const fmt =
    DAY_CACHE.get(k) ||
    cacheSet(DAY_CACHE, 64, k, makeFmt("en-CA", tz, { year: "numeric", month: "2-digit", day: "2-digit" }));
  return fmt.format(date);
}

const dayMs = (k) => Date.parse(`${k}T00:00:00Z`);

function labelForDay(date, key, today, todayMs, todayYear, tz) {
  if (key === today) return "Today";
  const diff = Math.round((dayMs(key) - todayMs) / 86400000);
  if (diff === 1) return "Tomorrow";
  if (diff > 1 && diff < 7) return getFmt(tz, WD_OPTS, "w").format(date);
  const sameYr = key.slice(0, 4) === todayYear;
  return getFmt(tz, sameYr ? MD_OPTS : MDY_OPTS, sameYr ? "md" : "mdy").format(date);
}

export function dayLabel(iso, now, timezone) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = dayKey(now instanceof Date ? now : new Date(), timezone);
  const key = dayKey(d, timezone);
  return key === today ? "Today" : labelForDay(d, key, today, dayMs(today), today.slice(0, 4), timezone);
}

export function groupByDay(items, now, timezone) {
  const today = dayKey(now instanceof Date ? now : new Date(), timezone);
  const tMs = dayMs(today);
  const tYr = today.slice(0, 4);
  const overdue = [];
  const buckets = new Map();

  for (const item of items) {
    if (!item.dueAt) continue;
    const due = new Date(item.dueAt);
    const ts = due.getTime();
    if (Number.isNaN(ts)) continue;
    const key = dayKey(due, timezone);
    if (key < today) {
      overdue.push({ item, ts });
      continue;
    }
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { key, label: labelForDay(due, key, today, tMs, tYr, timezone), items: [] }));
    b.items.push(item);
  }

  const groups = [];
  if (overdue.length) {
    overdue.sort((a, b) => a.ts - b.ts);
    groups.push({ key: "overdue", label: "Overdue", items: overdue.map((p) => p.item), overdue: true });
  }
  const ordered = [...buckets.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return groups.concat(ordered);
}

function fmtChange(iso, tz) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : getFmt(tz, CHG_OPTS, "c").format(d);
}

export function phraseChange(event, timezone) {
  switch (event.type) {
    case "deadline.changed":
      return `Deadline moved ${fmtChange(event.before, timezone) ?? "unknown"} → ${fmtChange(event.after, timezone) ?? "unknown"}`;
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

const SOURCE_LABELS = {
  "campus-moodle": "Moodle",
  "campus-ed": "Ed",
  "campus-canvas": "Canvas",
  "campus-ontrack": "OnTrack",
  gmail: "Gmail",
};

export function sourceLabel(id) {
  return (
    SOURCE_LABELS[id] ||
    String(id ?? "")
      .replace(/^campus-/, "")
      .split(/[-_]/)
      .filter(Boolean)
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join(" ")
  );
}
