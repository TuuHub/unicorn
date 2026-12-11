// Where a day falls in the semester: before it, a teaching week, a break, SWOT vac, the exams,
// or after it all. Days are YYYY-MM-DD in the student's time zone, so the arithmetic is on
// calendar days and never on instants.

const DAY = 86_400_000;

export interface TermBreak {
  /** The break starts after this teaching week. */
  after: number;
  /** How many weeks it lasts. */
  weeks: number;
}

export interface TermDates {
  /** Monday of week 1. */
  start: string;
  weeks: number;
  breaks: TermBreak[];
  /** Weeks of study break between the last teaching week and the exams. */
  swotWeeks: number;
  examWeeks: number;
}

export type Slot =
  | { kind: "teaching"; week: number }
  | { kind: "break"; after: number; index: number; length: number }
  | { kind: "swot"; index: number; length: number }
  | { kind: "exams"; index: number; length: number };

export type TermWeek =
  | { phase: "before"; daysUntil: number }
  | ({ phase: "in"; day: number; monday: string } & { slot: Slot })
  | { phase: "after"; since: number };

function toMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

export function addDays(day: string, n: number): string {
  return new Date(toMs(day) + n * DAY).toISOString().slice(0, 10);
}

/** 0 for Monday … 6 for Sunday. */
export function weekday(day: string): number {
  return (new Date(toMs(day)).getUTCDay() + 6) % 7;
}

export function mondayOf(day: string): string {
  return addDays(day, -weekday(day));
}

export function daysBetween(from: string, to: string): number {
  return Math.round((toMs(to) - toMs(from)) / DAY);
}

/** Keeps breaks inside the teaching weeks, in order, one per week. */
export function cleanBreaks(breaks: TermBreak[], weeks: number): TermBreak[] {
  const seen = new Set<number>();
  return breaks
    .filter((b) => b.after >= 1 && b.after < weeks && b.weeks >= 1 && !seen.has(b.after) && seen.add(b.after))
    .sort((a, b) => a.after - b.after);
}

/** Every week of the semester in order, from week 1's Monday. */
export function schedule(term: TermDates): Slot[] {
  const slots: Slot[] = [];
  const breaks = cleanBreaks(term.breaks, term.weeks);
  for (let week = 1; week <= term.weeks; week++) {
    slots.push({ kind: "teaching", week });
    const b = breaks.find((x) => x.after === week);
    if (b) for (let i = 1; i <= b.weeks; i++) slots.push({ kind: "break", after: week, index: i, length: b.weeks });
  }
  for (let i = 1; i <= term.swotWeeks; i++) slots.push({ kind: "swot", index: i, length: term.swotWeeks });
  for (let i = 1; i <= term.examWeeks; i++) slots.push({ kind: "exams", index: i, length: term.examWeeks });
  return slots;
}

export function termWeek(today: string, term: TermDates): TermWeek {
  const start = mondayOf(term.start);
  const days = daysBetween(start, today);
  if (days < 0) return { phase: "before", daysUntil: -days };
  const slots = schedule(term);
  const index = Math.floor(days / 7);
  if (index >= slots.length) return { phase: "after", since: index - slots.length + 1 };
  return { phase: "in", day: days % 7, monday: addDays(start, index * 7), slot: slots[index]! };
}

/** The Monday a slot starts on. */
export function slotStart(term: TermDates, match: (slot: Slot) => boolean): string | null {
  const i = schedule(term).findIndex(match);
  return i < 0 ? null : addDays(mondayOf(term.start), i * 7);
}

export function weekStart(week: number, term: TermDates): string {
  return slotStart(term, (s) => s.kind === "teaching" && s.week === week) ?? mondayOf(term.start);
}

/** A short label for the calendar's week column, and a longer one for its tooltip. */
export function weekLabel(day: string, term: TermDates | null): { short: string; long: string } | null {
  if (!term) return null;
  const w = termWeek(day, term);
  if (w.phase !== "in") return null;
  const s = w.slot;
  if (s.kind === "teaching") return { short: String(s.week), long: `Teaching week ${s.week}` };
  if (s.kind === "break") return { short: "–", long: s.length > 1 ? `Break, week ${s.index} of ${s.length}` : "Mid-semester break" };
  if (s.kind === "swot") return { short: "S", long: "SWOT vac" };
  return { short: "E", long: s.length > 1 ? `Exams, week ${s.index} of ${s.length}` : "Exams" };
}

/** The panel's term setting as dates to count with; null until week 1 is known. */
export function termDates(term: {
  start: string | null;
  weeks: number;
  breaks: TermBreak[];
  swotWeeks: number;
  examWeeks: number;
}): TermDates | null {
  return term.start ? { start: term.start, weeks: term.weeks, breaks: term.breaks, swotWeeks: term.swotWeeks, examWeeks: term.examWeeks } : null;
}
