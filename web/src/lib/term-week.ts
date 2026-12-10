// Which teaching week a day falls in, from when week 1 starts. Days are YYYY-MM-DD in the
// student's time zone, so the arithmetic is on calendar days and never on instants.

const DAY = 86_400_000;

export interface TermDates {
  /** Monday of week 1. */
  start: string;
  weeks: number;
  /** One week off after this teaching week; null when there is none. */
  breakAfter: number | null;
}

export type TermWeek =
  | { phase: "before"; daysUntil: number; weeks: number }
  | { phase: "teaching"; week: number; weeks: number; /** 0 for Monday … 6 for Sunday. */ day: number }
  | { phase: "break"; after: number; weeks: number; day: number }
  | { phase: "after"; weeksSince: number; weeks: number };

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

export function termWeek(today: string, term: TermDates): TermWeek {
  const start = mondayOf(term.start);
  const days = daysBetween(start, today);
  if (days < 0) return { phase: "before", daysUntil: -days, weeks: term.weeks };
  const index = Math.floor(days / 7);
  const day = days % 7;
  const brk = term.breakAfter && term.breakAfter < term.weeks ? term.breakAfter : null;
  if (brk !== null && index === brk) return { phase: "break", after: brk, weeks: term.weeks, day };
  const week = brk !== null && index > brk ? index : index + 1;
  if (week > term.weeks) return { phase: "after", weeksSince: week - term.weeks, weeks: term.weeks };
  return { phase: "teaching", week, weeks: term.weeks, day };
}

/** The label for the week a day is in: "7", "Break", or null outside teaching. */
export function weekLabel(day: string, term: TermDates | null): string | null {
  if (!term) return null;
  const w = termWeek(day, term);
  if (w.phase === "teaching") return String(w.week);
  if (w.phase === "break") return "Break";
  return null;
}

/** The Monday a teaching week starts on. */
export function weekStart(week: number, term: TermDates): string {
  const brk = term.breakAfter && term.breakAfter < term.weeks ? term.breakAfter : null;
  const index = brk !== null && week > brk ? week : week - 1;
  return addDays(mondayOf(term.start), index * 7);
}
