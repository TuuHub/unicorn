// What is due on Moodle, OnTrack and Ed, for the tree's /due, /<unit>/due and /: the open work in one
// list, soonest first, each line with the path that opens it. The same work on two sites stays two
// lines, since which of them counts is for the reader to find out. Moodle answers the question
// itself. The other two only list one unit at a time, so this reads every unit the student has now.

import { isDoneOnOnTrack } from "../plugins/campus/ontrack-plugin";
import { failedRead, readData } from "./catalog-tools";
import { civilDate, dayLabel, moment } from "./dates";
import { SENT_BACK, unitLabel } from "./pages";
import { PASS_SOURCES, type PassSource, type Upstream } from "./upstream";

export interface DueWindow {
  /** One unit, or every unit the student has now. */
  unit?: string;
  days: number;
  now: Date;
  timeZone: string;
}

interface DueLine {
  /** Sorts the list; a day without a time counts to its end. */
  at: string;
  text: string;
}

interface Found {
  found: DueLine[];
  /** Handed in and sent back to fix, with the due date behind it: no date on the site says until when. */
  sentBack?: string[];
  /** What could not be read, in words for the reader. */
  failed: string[];
}

const MAX_LINES = 40;
/** Ed keeps lessons from the whole semester: older ones that were never opened are not news. */
const ED_OVERDUE_DAYS = 14;

interface MoodleDue {
  id: number;
  activity_id?: number;
  name?: string;
  unit_code?: string;
  event?: string;
  due_at: number;
  status?: string;
}

async function moodleDue(window: DueWindow, upstream: Upstream): Promise<Found> {
  // Moodle answers with its first 20 unless asked for more, and says so only in a count.
  const { due = [] } = (await readData("moodle", "due", { days: window.days, limit: 200, ...(window.unit ? { unit: window.unit } : {}) }, upstream)) as { due?: MoodleDue[] };
  const lines = due.map((item) => {
    const at = item.due_at * 1000;
    const unit = item.unit_code ? ` ${unitLabel(item.unit_code)}` : "";
    const event = item.event === "open" || item.event === "close" ? ` (${item.event}s)` : "";
    const path = item.activity_id ? ` /moodle/items/${item.activity_id}` : "";
    return { at: new Date(at).toISOString(), text: `${moment(at, window.timeZone, { year: true })}${item.status === "overdue" || (at < window.now.getTime() && item.event !== "open") ? " (overdue)" : ""}${unit} ${item.name ?? "Untitled"}${event}.${path}` };
  });
  return { found: lines, failed: [] };
}

interface OnTrackUnit {
  unit: { code: string; active?: boolean | null };
}
interface OnTrackTask {
  abbreviation: string;
  name: string;
  status: string;
  status_label?: string;
  target_grade_label?: string;
  due_date: string | null;
  deadline?: string | null;
}

async function onTrackDue(window: DueWindow, upstream: Upstream): Promise<Found> {
  const units = window.unit
    ? [window.unit]
    : ((await readData("ontrack", "units", {}, upstream)) as OnTrackUnit[]).filter((project) => project.unit.active !== false).map((project) => project.unit.code);
  const today = civilDate(window.now, window.timeZone);
  const last = civilDate(new Date(window.now.getTime() + window.days * 86_400_000), window.timeZone);
  const sentBack: string[] = [];
  const read = await perUnit(units, async (unit) => {
    const lines: DueLine[] = [];
    for (const task of (await readData("ontrack", "tasks", { unit }, upstream)) as OnTrackTask[]) {
      const due = (task.deadline ?? task.due_date)?.slice(0, 10);
      if (!due || due > last || isDoneOnOnTrack(task.status)) continue;
      const target = task.target_grade_label && task.target_grade_label !== "-" ? ` ${task.target_grade_label} task.` : "";
      const text = `${unit} ${task.abbreviation} ${task.name}. ${(task.status_label ?? task.status).replaceAll("_", " ").toLowerCase()}.${target} /${unit}/ontrack/${task.abbreviation}`;
      if (due < today && SENT_BACK.has(task.status)) sentBack.push(text);
      // OnTrack gives a day, which ends at midnight in Melbourne.
      else lines.push({ at: `${due}T13:59:00.000Z`, text: `${dayLabel(due)}${due < today ? " (overdue)" : ""} ${text}` });
    }
    return lines;
  });
  return { ...read, sentBack };
}

interface EdCourse {
  id: number;
  code: string;
  status?: string;
}
interface EdLesson {
  id: number;
  title: string;
  status?: string;
  dueAt?: string;
}

async function edDue(window: DueWindow, upstream: Upstream): Promise<Found> {
  const enrolled = window.unit ? [] : ((await readData("ed", "list_courses", {}, upstream)) as EdCourse[]);
  const codes = new Map<string | number, string>(enrolled.map((course) => [course.id, unitLabel(course.code)]));
  const courses: Array<string | number> = window.unit ? [window.unit] : enrolled.map((course) => course.id);
  const from = window.now.getTime() - ED_OVERDUE_DAYS * 86_400_000;
  const to = window.now.getTime() + window.days * 86_400_000;
  return perUnit(courses, async (course) => {
    const lines: DueLine[] = [];
    for (const lesson of (await readData("ed", "list_lessons", { courseId: course }, upstream)) as EdLesson[]) {
      const due = lesson.dueAt ? Date.parse(lesson.dueAt) : Number.NaN;
      if (!(due >= from && due <= to) || lesson.status === "completed") continue;
      lines.push({ at: new Date(due).toISOString(), text: `${moment(due, window.timeZone, { year: true })}${due < window.now.getTime() ? " (overdue)" : ""} ${codes.get(course) ?? course} ${lesson.title}. ${lesson.status ?? "not started"}. /ed/lessons/${lesson.id}` });
    }
    return lines;
  }, (course) => codes.get(course) ?? course);
}

/** Reads the units side by side. One that fails is named in the answer; all failing is a failure. */
async function perUnit<T extends string | number>(units: T[], read: (unit: T) => Promise<DueLine[]>, name: (unit: T) => unknown = (unit) => unit): Promise<Found> {
  const results = await Promise.allSettled(units.map(read));
  const reasons = results.filter((result): result is PromiseRejectedResult => result.status === "rejected").map((result) => result.reason);
  if (reasons.length && reasons.length === results.length) throw reasons[0];
  return {
    found: results.flatMap((result) => (result.status === "fulfilled" ? result.value : [])),
    failed: results.flatMap((result, index) => (result.status === "rejected" ? [`${name(units[index]!)} could not be read: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`] : [])),
  };
}

const SENT_BACK_NOTE = "Sent back by the tutor to fix. The due day has passed and OnTrack doesn't say until when it can be fixed; the tutor's comment on the task or a staff post often does:";

const READERS: Record<PassSource, (window: DueWindow, upstream: Upstream) => Promise<Found>> = { moodle: moodleDue, ontrack: onTrackDue, ed: edDue };

/** The open work on every site as one list. A site that could not be read is named under it. */
export async function dueList(window: DueWindow, sources: readonly PassSource[], upstream: Upstream): Promise<{ text: string; failed: boolean }> {
  const read = await Promise.all(
    PASS_SOURCES.map(async (source): Promise<Found & { broken?: true }> => {
      if (!sources.includes(source)) return { found: [], failed: [upstream.fail(source, "not_set_up").message], broken: true };
      return READERS[source](window, upstream).catch((error: unknown) => ({ found: [], failed: [failedRead(source, error, upstream).content.map((entry) => String(entry.text)).join(" ")], broken: true as const }));
    }),
  );
  const sorted = read.flatMap((site) => site.found).sort((a, b) => a.at.localeCompare(b.at));
  const shown = sorted.slice(0, MAX_LINES).map((line) => `- ${line.text.replace(/\s+/g, " ")}`);
  if (sorted.length > MAX_LINES) shown.push(`- and ${sorted.length - MAX_LINES} more, later.`);
  const sentBack = read.flatMap((site) => site.sentBack ?? []).map((text) => `- ${text.replace(/\s+/g, " ")}`);
  const failed = read.every((site) => site.broken);
  // "Nothing is due" is only true of the sites that answered.
  if (!shown.length && !failed) shown.push(`Nothing open is due in the next ${window.days} days${read.some((site) => site.broken) ? " on the sites that could be read" : ""}.`);
  return { text: [...shown, ...read.flatMap((site) => site.failed), ...(sentBack.length ? ["", SENT_BACK_NOTE, ...sentBack] : [])].join("\n"), failed };
}
