// What is due on Moodle, OnTrack and Ed, for the tree's /due and /<unit>/due: the open work, one line
// each, with the path that opens it. Moodle answers that question itself. The other two only list
// one unit at a time, so this reads every unit the student has now.

import { isDoneOnOnTrack } from "../plugins/campus/ontrack-plugin";
import { readData, type ToolResult } from "./catalog-tools";
import type { Upstream } from "./upstream";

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

export async function moodleDue(window: DueWindow, upstream: Upstream): Promise<ToolResult> {
  // Moodle answers with its first 20 unless asked for more, and says so only in a count.
  const { due = [] } = (await readData("moodle", "due", { days: window.days, limit: 200, ...(window.unit ? { unit: window.unit } : {}) }, upstream)) as { due?: MoodleDue[] };
  const lines = due.map((item) => {
    const at = item.due_at * 1000;
    // "FIT2004_S1_2027" reads as FIT2004.
    const unit = item.unit_code ? ` ${item.unit_code.split(/[_\s]/)[0]}` : "";
    const event = item.event === "open" || item.event === "close" ? ` (${item.event}s)` : "";
    const path = item.activity_id ? ` /moodle/items/${item.activity_id}` : "";
    return { at: new Date(at).toISOString(), text: `${momentLabel(at, window)}${item.status === "overdue" ? " (overdue)" : ""}${unit} ${item.name ?? "Untitled"}${event}.${path}` };
  });
  return answer(lines, [], window);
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

export async function onTrackDue(window: DueWindow, upstream: Upstream): Promise<ToolResult> {
  const units = window.unit
    ? [window.unit]
    : ((await readData("ontrack", "units", {}, upstream)) as OnTrackUnit[]).filter((project) => project.unit.active !== false).map((project) => project.unit.code);
  const today = civilDate(window.now, window.timeZone);
  const last = civilDate(new Date(window.now.getTime() + window.days * 86_400_000), window.timeZone);
  const { found, failed } = await perUnit(units, async (unit) => {
    const lines: DueLine[] = [];
    for (const task of (await readData("ontrack", "tasks", { unit }, upstream)) as OnTrackTask[]) {
      const due = (task.deadline ?? task.due_date)?.slice(0, 10);
      if (!due || due > last || isDoneOnOnTrack(task.status)) continue;
      const target = task.target_grade_label && task.target_grade_label !== "-" ? ` ${task.target_grade_label} task.` : "";
      lines.push({ at: due, text: `${dayLabel(due)}${due < today ? " (overdue)" : ""} ${unit} ${task.abbreviation} ${task.name}. ${task.status_label ?? task.status}.${target} /${unit}/ontrack/${task.abbreviation}` });
    }
    return lines;
  });
  return answer(found, failed, window);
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

export async function edDue(window: DueWindow, upstream: Upstream): Promise<ToolResult> {
  const enrolled = window.unit ? [] : ((await readData("ed", "list_courses", {}, upstream)) as EdCourse[]);
  const codes = new Map<string | number, string>(enrolled.map((course) => [course.id, course.code]));
  const courses: Array<string | number> = window.unit ? [window.unit] : enrolled.map((course) => course.id);
  const from = window.now.getTime() - ED_OVERDUE_DAYS * 86_400_000;
  const to = window.now.getTime() + window.days * 86_400_000;
  const { found, failed } = await perUnit(courses, async (course) => {
    const lines: DueLine[] = [];
    for (const lesson of (await readData("ed", "list_lessons", { courseId: course }, upstream)) as EdLesson[]) {
      const due = lesson.dueAt ? Date.parse(lesson.dueAt) : Number.NaN;
      if (!(due >= from && due <= to) || lesson.status === "completed") continue;
      lines.push({ at: new Date(due).toISOString(), text: `${momentLabel(due, window)}${due < window.now.getTime() ? " (overdue)" : ""} ${codes.get(course) ?? course} ${lesson.title}. ${lesson.status ?? "not started"}. /ed/lessons/${lesson.id}` });
    }
    return lines;
  }, (course) => codes.get(course) ?? course);
  return answer(found, failed, window);
}

/** Reads the units side by side. One that fails is named in the answer; all failing is a failure. */
async function perUnit<T extends string | number>(units: T[], read: (unit: T) => Promise<DueLine[]>, name: (unit: T) => unknown = (unit) => unit): Promise<{ found: DueLine[]; failed: string[] }> {
  const results = await Promise.allSettled(units.map(read));
  const reasons = results.filter((result): result is PromiseRejectedResult => result.status === "rejected").map((result) => result.reason);
  if (reasons.length && reasons.length === results.length) throw reasons[0];
  return {
    found: results.flatMap((result) => (result.status === "fulfilled" ? result.value : [])),
    failed: results.flatMap((result, index) => (result.status === "rejected" ? [`${name(units[index]!)} could not be read: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`] : [])),
  };
}

function answer(lines: DueLine[], failed: string[], window: DueWindow): ToolResult {
  const sorted = lines.sort((a, b) => a.at.localeCompare(b.at));
  const shown = sorted.slice(0, MAX_LINES).map((line) => `- ${line.text.replace(/\s+/g, " ")}`);
  if (sorted.length > MAX_LINES) shown.push(`- and ${sorted.length - MAX_LINES} more, later.`);
  return { content: [{ type: "text", text: [...(shown.length ? shown : [`Nothing open is due in the next ${window.days} days.`]), ...failed].join("\n") }] };
}

function civilDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

function momentLabel(at: number, window: DueWindow): string {
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: window.timeZone, hour: "2-digit", minute: "2-digit" }).format(at);
  return `${dayLabel(civilDate(new Date(at), window.timeZone))} ${time}`;
}

/** "Wed 10 Mar 2027", from 2027-03-10: with the weekday, which models get wrong on their own. */
function dayLabel(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const at = new Date(Date.UTC(year!, month! - 1, day!));
  const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-AU", { ...options, timeZone: "UTC" }).format(at);
  return `${part({ weekday: "short" })} ${day} ${part({ month: "short" })} ${year}`;
}
