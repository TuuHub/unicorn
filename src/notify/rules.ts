// What to say (ADR-0055). Pure: the changes since the last cycle, the upcoming deadlines and the
// user's preferences in; one message's lines out, plus the keys that stop a reminder from being
// repeated. Deterministic rules (ADR-0034): a moved deadline is always worth a line, a forum reply
// from a student never is. The one exception is opt-in: `staffChange` passes on what the forum
// judge read (ADR-0067), and its line says so.

import type { RemindHour, NotificationPrefs } from "./store";

export interface ChangeInput {
  seq: number;
  type: string;
  source: string;
  itemId: string;
  kind: string;
  title: string;
  course: string | null;
  before: unknown;
  after: unknown;
}

export interface DeadlineInput {
  source: string;
  itemId: string;
  kind: string;
  title: string;
  course: string | null;
  dueAt: string;
  handedIn: boolean;
}

export interface SyncInput {
  plugin: string;
  error: string | null;
  previousError: string | null;
}

export type LineKind = "sync" | "reminder" | "moved" | "changed" | "new" | "grade" | "notice";

/** A staff post the forum judge read as changing a requirement (annotations, ADR-0067). */
export interface JudgedChangeInput {
  source: string;
  itemId: string;
  title: string;
  course: string | null;
  observedAt: string; // the newest post the judge read; a later staff reply judged again is news again
}

export interface NotificationLine {
  kind: LineKind;
  text: string;
}

export interface ComposeInput {
  changes: ChangeInput[];
  deadlines: DeadlineInput[];
  sync: SyncInput[];
  prefs: NotificationPrefs;
  marks: Set<string>;
  // Sources whose whole catalogue arrived this cycle (a first sync): their item.added rows are an
  // import, not news.
  importedSources: Set<string>;
  judgedChanges?: JudgedChangeInput[];
  now: Date;
  timeZone: string;
}

export interface ComposeResult {
  lines: NotificationLine[];
  marks: string[];
}

const ORDER: LineKind[] = ["sync", "reminder", "moved", "changed", "new", "grade", "notice"];

const SOURCE_NAMES: Record<string, string> = {
  "campus-moodle": "Moodle",
  "campus-ed": "Ed",
  "campus-canvas": "Canvas",
  "campus-ontrack": "OnTrack",
  gmail: "Gmail",
};

export function composeNotification(input: ComposeInput): ComposeResult {
  const { prefs, now, timeZone } = input;
  const lines: NotificationLine[] = [];
  const marks: string[] = [];
  const label = (entry: { course: string | null; title: string }) => (entry.course && !entry.title.includes(entry.course) ? `${entry.course} ${entry.title}` : entry.title);
  const due = (iso: string) => formatWhen(iso, timeZone);
  const upcoming = new Map(input.deadlines.map((entry) => [`${entry.source}\u0000${entry.itemId}`, entry]));
  const announced = new Set<string>();

  if (prefs.syncProblem) {
    for (const source of input.sync) {
      // Only the transition: a source that has been failing for a day is one message, not 24.
      if (source.error && !source.previousError) {
        const name = SOURCE_NAMES[source.plugin] ?? source.plugin;
        lines.push({ kind: "sync", text: `${name} stopped syncing (${describeSyncError(source.error)}). Open Sources to fix it.` });
      }
    }
  }

  for (const change of input.changes) {
    const key = `${change.source}\u0000${change.itemId}`;
    if (change.type === "item.added" && change.kind === "grade") {
      // A grade item that first appears already marked (Moodle lists an activity's grade row
      // only once it has one); run.ts fills `after` with the current mark.
      const value = gradeOf(change.after);
      if (prefs.grade && value !== null && !input.importedSources.has(change.source)) {
        lines.push({ kind: "grade", text: `Grade released: ${label(change)}, ${value}` });
      }
    } else if (change.type === "item.added" && prefs.newDeadline && !input.importedSources.has(change.source)) {
      const deadline = upcoming.get(key);
      if (deadline && !deadline.handedIn && Date.parse(deadline.dueAt) > now.getTime()) {
        lines.push({ kind: "new", text: `New: ${label(change)}, due ${due(deadline.dueAt)}` });
        announced.add(key);
      }
    } else if (change.type === "deadline.changed" && prefs.deadlineChanged) {
      const before = isoOf(change.before);
      const after = isoOf(change.after);
      if (after && before !== after) {
        lines.push({ kind: "moved", text: `Deadline moved: ${label(change)}, ${before ? `${due(before)} → ` : "now "}${due(after)}` });
        announced.add(key);
      }
    } else if (change.type === "grade.changed" && prefs.grade) {
      const value = gradeOf(change.after);
      if (value !== null) {
        lines.push({ kind: "grade", text: `${gradeOf(change.before) === null ? "Grade released" : "Grade changed"}: ${label(change)}, ${value}` });
      }
    } else if (change.type === "notice.posted" && prefs.notice) {
      lines.push({ kind: "notice", text: `Staff post: ${label(change)}` });
    }
  }

  if (prefs.staffChange) {
    for (const judged of input.judgedChanges ?? []) {
      const key = judgedChangeKey(judged);
      if (input.marks.has(key)) continue;
      marks.push(key);
      lines.push({ kind: "changed", text: `Requirement changed, by Gemini's reading: ${label(judged)}. Check the staff post.` });
    }
  }

  // Reminders: for each unsubmitted deadline, the tightest threshold it has crossed, once. A
  // deadline that moves gets a new key (dueAt is part of it), so its reminders start over.
  const thresholds = [...prefs.remindHours].sort((a, b) => b - a);
  for (const deadline of input.deadlines) {
    if (deadline.handedIn || thresholds.length === 0) continue;
    const hoursLeft = (Date.parse(deadline.dueAt) - now.getTime()) / 3_600_000;
    if (!(hoursLeft > 0)) continue;
    const crossed = thresholds.filter((hours) => hoursLeft <= hours);
    if (crossed.length === 0) continue;
    const keys = crossed.map((hours) => reminderKey(deadline, hours));
    const fresh = keys.filter((entry) => !input.marks.has(entry));
    if (fresh.length === 0) continue;
    marks.push(...fresh);
    if (announced.has(`${deadline.source}\u0000${deadline.itemId}`)) continue; // its own line already says when
    lines.push({ kind: "reminder", text: `Due ${relativeDue(hoursLeft)}: ${label(deadline)} (${due(deadline.dueAt)})` });
  }

  lines.sort((left, right) => ORDER.indexOf(left.kind) - ORDER.indexOf(right.kind));
  return { lines, marks };
}

export function judgedChangeKey(judged: Pick<JudgedChangeInput, "source" | "itemId" | "observedAt">): string {
  return `changed:${judged.source}:${judged.itemId}:${judged.observedAt}`;
}

export function reminderKey(deadline: Pick<DeadlineInput, "source" | "itemId" | "dueAt">, hours: RemindHour): string {
  return `remind:${deadline.source}:${deadline.itemId}:${deadline.dueAt}:${hours}`;
}

const MAX_LINES = 12;

// One message per cycle. A single line becomes the title itself; several get a count.
export function renderNotification(lines: NotificationLine[]): { title: string; body: string } {
  if (lines.length === 1) {
    const [first] = lines;
    const split = first.text.indexOf(": ");
    return split > 0 ? { title: first.text.slice(0, split), body: first.text.slice(split + 2) } : { title: "Unicorn", body: first.text };
  }
  const shown = lines.slice(0, MAX_LINES).map((line) => `• ${line.text}`);
  if (lines.length > MAX_LINES) shown.push(`…and ${lines.length - MAX_LINES} more in the panel.`);
  const reminders = lines.filter((line) => line.kind === "reminder").length;
  const title =
    reminders === lines.length ? `${lines.length} deadlines coming up` : lines.every((line) => line.kind === "notice") ? `${lines.length} staff posts` : `${lines.length} updates from unicorn`;
  return { title, body: shown.join("\n") };
}

// Where a tap on the message should land.
export function landingPath(lines: NotificationLine[]): string {
  if (lines.every((line) => line.kind === "reminder" || line.kind === "new" || line.kind === "moved")) return "/panel/due";
  if (lines.every((line) => line.kind === "grade")) return "/panel/grades";
  if (lines.every((line) => line.kind === "sync")) return "/settings";
  return "/panel/changes";
}

function relativeDue(hoursLeft: number): string {
  if (hoursLeft < 1) return "within the hour";
  if (hoursLeft < 36) return `in ${Math.round(hoursLeft)} hour${Math.round(hoursLeft) === 1 ? "" : "s"}`;
  return `in ${Math.round(hoursLeft / 24)} days`;
}

export function formatWhen(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-AU", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

function isoOf(value: unknown): string | null {
  if (typeof value === "string" && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return isoOf(record.dueAt ?? record.due_at ?? record.value ?? null);
  }
  return null;
}

function gradeOf(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : value.toFixed(1);
  if (typeof value === "string") return value.slice(0, 40);
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const pick = record.grade ?? record.score ?? record.value ?? record.display ?? null;
    if (pick === null) return null;
    const max = record.max ?? record.maxScore ?? record.outOf;
    const text = gradeOf(pick);
    return text !== null && (typeof max === "number" || typeof max === "string") ? `${text}/${max}` : text;
  }
  return String(value).slice(0, 40);
}

function describeSyncError(code: string): string {
  const bare = code.replace(/^(pull|ingest):/, "");
  if (/unauthori[sz]ed|session|login|expired|401|403/.test(bare)) return "sign-in expired";
  if (bare === "timeout" || bare === "network") return "the site didn't answer";
  return bare.replace(/_/g, " ");
}

// Is `now` inside quiet hours [start, end) in the user's timezone? A window can wrap midnight.
export function inQuietHours(prefs: Pick<NotificationPrefs, "quietStart" | "quietEnd">, now: Date, timeZone: string): boolean {
  if (prefs.quietStart === null || prefs.quietEnd === null) return false;
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hour12: false }).format(now)) % 24;
  return prefs.quietStart < prefs.quietEnd ? hour >= prefs.quietStart && hour < prefs.quietEnd : hour >= prefs.quietStart || hour < prefs.quietEnd;
}
