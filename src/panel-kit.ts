// Shared pieces of the panel's API: source names, dates in the student's time zone, and where a
// link to an item goes.

export const SOURCE_NAMES: Record<string, string> = {
  "campus-moodle": "Moodle",
  "campus-ed": "Ed",
  "campus-ontrack": "OnTrack",
};

// Submission states that mean "handed in": a past deadline in one of these is not overdue.
const DONE_STATES = new Set(["submitted", "graded", "complete", "completed", "done", "pending_review"]);
export function isHandedIn(state: string | null): boolean {
  return state !== null && DONE_STATES.has(state.toLowerCase());
}

const safeZones = new Set<string>();

export function safeZone(zone: string): string {
  if (safeZones.has(zone)) {
    return zone;
  }
  try {
    new Intl.DateTimeFormat("en-AU", { timeZone: zone });
    if (safeZones.size < 128) safeZones.add(zone);
    return zone;
  } catch {
    return "UTC";
  }
}

export function relative(iso: string, now: Date): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return iso;
  const seconds = Math.round((then - now.getTime()) / 1000);
  const abs = Math.abs(seconds);
  const units: Array<[number, string]> = [
    [86_400, "day"],
    [3_600, "hour"],
    [60, "minute"],
  ];
  for (const [size, name] of units) {
    if (abs >= size) {
      const value = Math.round(abs / size);
      const label = `${value} ${name}${value === 1 ? "" : "s"}`;
      return seconds < 0 ? `${label} ago` : `in ${label}`;
    }
  }
  return "just now";
}

type Linkable = { source: string; itemId: string; url: string | null };

/** Where an item opens: an Ed thread in the panel's own reader, anything else at its source. */
export function itemHref(item: Linkable): { href: string; external: boolean } | null {
  const thread = item.source === "campus-ed" ? item.itemId.match(/^thread:(\d+)$/) : null;
  if (thread) return { href: `/panel/ed/?id=${thread[1]}`, external: false };
  return item.url ? { href: item.url, external: true } : null;
}
