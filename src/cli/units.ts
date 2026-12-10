// Pure pieces of the Unit-first verbs (ADR-0054 item 5): a Unit is the set of source courses
// that share an institutional unit code, so nothing here needs configuration.

import type { SourceId } from "./sources";

const UNIT_CODE = /(?<![A-Z0-9])([A-Z]{3,4})[ _-]?(\d{4})(?!\d)/;

/** The unit code a course code or name carries, e.g. "FIT2094_S2_2026" -> "FIT2094". */
export function unitCode(...texts: readonly unknown[]): string | undefined {
  for (const text of texts) {
    if (typeof text !== "string") continue;
    const match = UNIT_CODE.exec(text.toUpperCase());
    if (match) return `${match[1]}${match[2]}`;
  }
  return undefined;
}

export function looksLikeUnitCode(text: string): boolean {
  return /^[A-Za-z]{3,4}\d{4}$/.test(text.trim());
}

export interface SourceCourse {
  source: SourceId;
  id: number | string;
  code?: string;
  name?: string;
}

export interface UnitRow {
  unit: string;
  name: string;
  moodle?: number | string;
  ed?: number | string;
  ontrack?: number | string;
}

/** Group source courses by unit code; courses without one keep their own row. */
export function deriveUnits(courses: readonly SourceCourse[]): UnitRow[] {
  const units = new Map<string, UnitRow>();
  for (const course of courses) {
    const code = unitCode(course.code, course.name);
    const key = code ?? `${course.source}:${course.id}`;
    const row = units.get(key) ?? { unit: code ?? course.code ?? String(course.id), name: "" };
    if (row[course.source] === undefined) row[course.source] = course.id;
    if (!row.name || (course.source === "ed" && course.name)) row.name = cleanName(course.name ?? course.code ?? "", code);
    units.set(key, row);
  }
  return [...units.values()].sort((a, b) => a.unit.localeCompare(b.unit));
}

function cleanName(name: string, code: string | undefined): string {
  let text = name.replace(/\s+-\s+(S\d|Semester \d)[^]*$/i, "").trim();
  if (code) text = text.replace(new RegExp(`^${code.slice(0, -4)}[ _-]?${code.slice(-4)}\\s*[-:]?\\s*`, "i"), "");
  return text || name;
}

export function moodleCourses(result: unknown): SourceCourse[] {
  return rows(result, "units").map((unit) => ({ source: "moodle", id: unit.id as number, code: str(unit.code), name: str(unit.name) }));
}

export function edCourses(result: unknown): SourceCourse[] {
  return rows(result)
    .filter((course) => course.status === undefined || course.status === "active")
    .map((course) => ({ source: "ed", id: course.id as number, code: str(course.code), name: str(course.name) }));
}

export function ontrackCourses(result: unknown): SourceCourse[] {
  return rows(result).map((project) => {
    const unit = (project.unit ?? {}) as Record<string, unknown>;
    return { source: "ontrack", id: project.id as number, code: str(unit.code), name: str(unit.name) };
  });
}

export interface DueRow {
  due: string;
  unit: string;
  name: string;
  source: SourceId;
  status?: string;
}

const ONTRACK_OWED = new Set(["not_started", "working_on_it", "need_help", "redo", "fix_and_resubmit"]);

export function moodleDue(result: unknown): DueRow[] {
  return rows(result, "due").flatMap((item) => {
    const due = str(item.due);
    if (!due) return [];
    return [{ due, unit: unitCode(item.unit_code) ?? str(item.unit_code) ?? "", name: str(item.name) ?? "", source: "moodle" as const, ...(item.status ? { status: String(item.status) } : {}) }];
  });
}

/** OnTrack tasks still owed whose target (or hard due) date falls inside the window. */
export function ontrackDue(unit: string, tasks: unknown, now: Date, days: number): DueRow[] {
  const end = now.getTime() + days * 86_400_000;
  return rows(tasks).flatMap((task) => {
    const status = str(task.status) ?? "";
    const due = str(task.target_date) ?? str(task.due_date);
    if (!due || !ONTRACK_OWED.has(status)) return [];
    const at = Date.parse(due);
    if (!Number.isFinite(at) || at > end) return [];
    const overdue = at < now.getTime();
    return [{ due, unit, name: [str(task.abbreviation), str(task.name)].filter(Boolean).join(" "), source: "ontrack" as const, status: overdue ? "overdue" : str(task.status_label) ?? status }];
  });
}

export function sortDue(items: readonly DueRow[]): DueRow[] {
  return [...items].sort((a, b) => Date.parse(a.due) - Date.parse(b.due) || a.unit.localeCompare(b.unit));
}

/** Deadlines as a person scans them: the day and time here, and how far away it is. */
export function dueTable(items: readonly DueRow[], now: Date): Record<string, string>[] {
  return items.map((item) => {
    const at = new Date(item.due);
    const valid = Number.isFinite(at.getTime());
    const hasTime = /T\d{2}:\d{2}/.test(item.due);
    const when = valid ? at.toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", ...(hasTime ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}) }) : item.due;
    return { due: when, in: valid ? relativeDays(at, now) : "", unit: item.unit, name: item.name, source: item.source, status: item.status ?? "" };
  });
}

export function relativeDays(at: Date, now: Date): string {
  const hours = (at.getTime() - now.getTime()) / 3_600_000;
  if (hours < 0) return hours > -24 ? "overdue" : `overdue ${Math.floor(-hours / 24)}d`;
  if (hours < 24) return hours < 1 ? "under 1h" : `${Math.floor(hours)}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** The units a filter keeps: all of them, or the one whose code or name matches. */
export function matchUnits(units: readonly UnitRow[], filter: string | undefined): UnitRow[] {
  if (!filter) return [...units];
  const wanted = unitCode(filter.toUpperCase()) ?? filter.trim().toLowerCase();
  return units.filter((unit) => unit.unit === wanted || unit.unit.toLowerCase() === wanted || unit.name.toLowerCase().includes(String(wanted).toLowerCase()));
}

function rows(value: unknown, key?: string): Record<string, unknown>[] {
  const list = key && value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : value;
  return Array.isArray(list) ? list.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object") : [];
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
