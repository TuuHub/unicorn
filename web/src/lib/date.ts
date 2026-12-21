// Module-level Intl.DateTimeFormat cache — avoids creating hundreds of formatters per second
// across the clock, classes and list views.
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
