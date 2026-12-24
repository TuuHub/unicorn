// Dates as the agent reads them: in the student's time zone and with the weekday, which models get
// wrong when they work it out themselves.

/** "Wed 10 Mar 23:55", or with the year "Wed 10 Mar 2027 23:55". */
export function moment(at: string | number | Date, timeZone: string, options: { year?: boolean } = {}): string {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return String(at);
  const day = new Intl.DateTimeFormat("en-AU", { timeZone, weekday: "short", day: "numeric", month: "short", ...(options.year ? { year: "numeric" } : {}) }).format(when).replaceAll(",", "");
  return `${day} ${new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format(when)}`;
}

/** "Wed 10 Mar 2027" from a date without a time, 2027-03-10. */
export function dayLabel(date: string): string {
  return new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${date}T00:00:00Z`)).replaceAll(",", "");
}

/** The calendar date of a moment where the student is: 2027-03-10. */
export function civilDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}
