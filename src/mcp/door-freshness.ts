// Sync freshness caveats for empty or no-match door tool results.
// Emits one short local-time line only when a result is empty or misses an asked source,
// so normal tool responses do not grow.

import type { RepoSourceStatus } from "./door-repository";

export interface FreshnessSource {
  id: string;
  label: string;
  configured: boolean;
  lastOkAt: string | null;
  lastError: string | null;
  items: number;
}

const KNOWN_SOURCE_LABELS: Record<string, string> = {
  "campus-ed": "Ed",
  "campus-moodle": "Moodle",
  "campus-canvas": "Canvas",
  "campus-ontrack": "OnTrack",
  gmail: "Gmail",
};

const QUERY_SOURCE_PATTERNS: ReadonlyArray<{ id: string; pattern: RegExp }> = [
  { id: "campus-ed", pattern: /\b(?:ed|edstem|ed\s+discussion)\b/i },
  { id: "campus-moodle", pattern: /\bmoodle\b/i },
  { id: "campus-canvas", pattern: /\bcanvas\b/i },
  { id: "campus-ontrack", pattern: /\b(?:ontrack|on-track)\b/i },
  { id: "gmail", pattern: /\bgmail\b/i },
];

const KIND_TO_SOURCE: Record<string, string> = {
  task: "campus-ontrack",
  email: "gmail",
};

const syncFormatters = new Map<string, Intl.DateTimeFormat>();

export function labelForSource(id: string): string {
  return KNOWN_SOURCE_LABELS[id] ?? id.replace(/^campus-/, "");
}

/** Extracts source ids explicitly asked for via query text or a source-specific item kind. */
export function detectAskedSources(query?: string, kind?: string): string[] {
  const found: string[] = [];
  const add = (id: string) => {
    if (!found.includes(id)) found.push(id);
  };
  if (query) {
    for (const entry of QUERY_SOURCE_PATTERNS) {
      if (entry.pattern.test(query)) add(entry.id);
    }
  }
  const normalizedKind = kind?.trim().toLowerCase();
  if (normalizedKind && KIND_TO_SOURCE[normalizedKind]) {
    add(KIND_TO_SOURCE[normalizedKind]!);
  }
  return found;
}

/** Resolves when a source last synced successfully, never mistaking a failed attempt for a good sync. */
export function effectiveLastOkAt(source: Pick<RepoSourceStatus, "lastSyncAt" | "lastOkAt" | "lastError">): string | null {
  if (source.lastOkAt !== undefined) return source.lastOkAt;
  return source.lastError ? null : source.lastSyncAt;
}

function getSyncFormatter(timeZone: string): { formatter: Intl.DateTimeFormat; zone: string } {
  let zone = timeZone || "UTC";
  let formatter = syncFormatters.get(zone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat("en-AU", {
        timeZone: zone,
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
    } catch {
      zone = "UTC";
      formatter =
        syncFormatters.get(zone) ??
        new Intl.DateTimeFormat("en-AU", {
          timeZone: zone,
          weekday: "short",
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        });
    }
    if (syncFormatters.size < 128) syncFormatters.set(zone, formatter);
  }
  return { formatter, zone };
}

/** Formats an ISO timestamp as concise local wall time, e.g. "Wed 22 Apr 09:00". */
export function formatLocalSyncTime(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const { formatter } = getSyncFormatter(timeZone);
  const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.weekday} ${parts.day} ${parts.month} ${parts.hour}:${parts.minute}`.trim();
}

function formatSourceEntry(source: FreshnessSource, zone: string): string {
  if (!source.configured && !source.lastOkAt && !source.lastError) {
    return `${source.label} not connected`;
  }
  if (source.lastOkAt) {
    const time = formatLocalSyncTime(source.lastOkAt, zone);
    return source.lastError ? `${source.label} ${time} (failing: ${source.lastError})` : `${source.label} ${time}`;
  }
  if (source.lastError) {
    return `${source.label} never (failing: ${source.lastError})`;
  }
  return `${source.label} not synced yet`;
}

function resolveById(byId: Map<string, FreshnessSource>, ids: string[]): FreshnessSource[] {
  return ids.map(
    (id) =>
      byId.get(id) ?? {
        id,
        label: labelForSource(id),
        configured: false,
        lastOkAt: null,
        lastError: null,
        items: 0,
      },
  );
}

/**
 * Formats a single short line naming when each relevant source last synced successfully
 * in local time, and noting that anything posted after that is not in unicorn yet.
 */
export function formatSyncFreshnessLine(
  sources: FreshnessSource[],
  timeZone: string,
  options: { askedSources?: string[]; missingSources?: string[]; courseSources?: string[] } = {},
): string | null {
  const { zone } = getSyncFormatter(timeZone);
  const byId = new Map(sources.map((source) => [source.id, source]));

  // Non-empty result that matched nothing for one or more explicitly asked sources.
  if (options.missingSources && options.missingSources.length > 0) {
    const selected = resolveById(byId, options.missingSources);
    const labelList = selected.map((source) => source.label).join("/");
    const allDisconnected = selected.every((source) => !source.configured && !source.lastOkAt && !source.lastError);
    if (allDisconnected) {
      return `No ${labelList} matches (not connected to unicorn).`;
    }
    const parts = selected.map((source) => formatSourceEntry(source, zone));
    return `No ${labelList} matches; last successful sync (${zone}): ${parts.join(", ")} — anything posted after that is not in unicorn yet.`;
  }

  // Empty result: pick explicitly asked sources, else course sources (+ any empty failing source), else all active sources.
  let selected: FreshnessSource[];
  if (options.askedSources && options.askedSources.length > 0) {
    selected = resolveById(byId, options.askedSources);
  } else {
    const active = sources.filter((source) => source.configured || source.lastOkAt !== null || source.lastError !== null);
    if (active.length === 0) return null;
    if (options.courseSources && options.courseSources.length > 0) {
      const courseSet = new Set(options.courseSources);
      const scoped = active.filter((source) => courseSet.has(source.id) || (source.lastError !== null && source.items === 0));
      selected = scoped.length > 0 ? scoped : active;
    } else {
      selected = active;
    }
  }
  if (selected.length === 0) return null;

  const allDisconnected = selected.every((source) => !source.configured && !source.lastOkAt && !source.lastError);
  const parts = selected.map((source) => formatSourceEntry(source, zone));
  if (allDisconnected) {
    return `${parts.join(", ")} (not connected to unicorn).`;
  }
  return `Last successful sync (${zone}): ${parts.join(", ")} — anything posted after that is not in unicorn yet.`;
}
