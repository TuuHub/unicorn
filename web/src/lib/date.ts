// Module-level Intl.DateTimeFormat cache — avoids creating hundreds of formatters per second
// across ClockWidget, ClassesWidget, Deadlines, Changes and Activity views.
const FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

export function cachedFormatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key =
    `${locale}|${options.timeZone ?? ""}|${options.year ?? ""}|${options.month ?? ""}|${options.day ?? ""}|` +
    `${options.weekday ?? ""}|${options.hour ?? ""}|${options.minute ?? ""}|${options.second ?? ""}|` +
    `${options.hour12 === undefined ? "" : options.hour12 ? "1" : "0"}|${options.hourCycle ?? ""}|` +
    `${options.dateStyle ?? ""}|${options.timeStyle ?? ""}`;
  let fmt = FORMATTER_CACHE.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, options);
    if (FORMATTER_CACHE.size > 128) FORMATTER_CACHE.clear();
    FORMATTER_CACHE.set(key, fmt);
  }
  return fmt;
}

const WEEK_RANGE_FMT = new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });

export function formatIn(iso: string, zone: string, options: Intl.DateTimeFormatOptions): string {
  const d = new Date(iso);
  try {
    return cachedFormatter("en-AU", { ...options, timeZone: zone }).format(d);
  } catch {
    return cachedFormatter("en-AU", options).format(d);
  }
}

export function dayKey(iso: string, zone: string): string {
  const d = new Date(iso);
  try {
    return cachedFormatter("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: zone }).format(d);
  } catch {
    return iso.slice(0, 10);
  }
}

export function shortAgo(iso: string, nowMs: number): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return iso;
  const sec = Math.max(0, Math.round((nowMs - then) / 1000));
  if (sec < 60) return "now";
  if (sec < 3600) return `${Math.round(sec / 60)}m`;
  if (sec < 86_400) return `${Math.round(sec / 3600)}h`;
  return `${Math.round(sec / 86_400)}d`;
}

export function relativeTime(iso: string, nowMs: number): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return iso;
  const sec = Math.round((then - nowMs) / 1000);
  const abs = Math.abs(sec);
  const units: Array<[number, string]> = [
    [86_400, "day"],
    [3_600, "hour"],
    [60, "minute"],
  ];
  for (const [size, name] of units) {
    if (abs >= size) {
      const val = Math.round(abs / size);
      const label = `${val} ${name}${val === 1 ? "" : "s"}`;
      return sec < 0 ? `${label} ago` : `in ${label}`;
    }
  }
  return "just now";
}

export function isoWeekFromDate(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const wk = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(wk).padStart(2, "0")}`;
}

export function mondayOfWeek(week: string): Date {
  const [y, w] = week.split("-W").map(Number);
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const mon = new Date(jan4.getTime() - ((jan4.getUTCDay() || 7) - 1) * 86_400_000);
  return new Date(mon.getTime() + (w - 1) * 7 * 86_400_000);
}

export function shiftIsoWeek(week: string, delta: number): string {
  return isoWeekFromDate(new Date(mondayOfWeek(week).getTime() + delta * 7 * 86_400_000 + 12 * 3_600_000));
}

export function formatWeekRange(week: string): string {
  const mon = mondayOfWeek(week);
  const sun = new Date(mon.getTime() + 6 * 86_400_000);
  return `${WEEK_RANGE_FMT.format(mon)} – ${WEEK_RANGE_FMT.format(sun)}`;
}

export function labelForIsoWeek(week: string, current: string): string {
  if (week === current) return "This week";
  if (week === shiftIsoWeek(current, 1)) return "Next week";
  if (week === shiftIsoWeek(current, -1)) return "Last week";
  return week;
}

export function dayMonth(dateStr: string): string {
  try {
    return WEEK_RANGE_FMT.format(new Date(`${dateStr.slice(0, 10)}T00:00:00Z`));
  } catch {
    return dateStr;
  }
}

export function internalHref(href: string | null): string | null {
  if (!href) return null;
  const unit = href.match(/^\/panel\/units\/([^/?#]+)$/);
  if (unit) return `/panel/units/?code=${encodeURIComponent(decodeURIComponent(unit[1]))}`;
  const ed = href.match(/^\/panel\/ed\/(\d+)$/);
  if (ed) return `/panel/ed/?id=${ed[1]}`;
  return href;
}
