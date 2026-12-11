import { describe, expect, it } from "vitest";
import { cleanBreaks, schedule, slotStart, termDates, termWeek, weekLabel, weekStart } from "../web/src/lib/term-week";

// Monash S2 2026: teaching 27 Jul – 23 Oct, a break after week 9 (28 Sep – 2 Oct), SWOT vac
// 26–30 Oct, exams 2–20 Nov.
const S2 = { start: "2026-07-27", weeks: 12, breaks: [{ after: 9, weeks: 1 }], swotWeeks: 1, examWeeks: 3 };

describe("termWeek", () => {
  it("counts days before week 1", () => {
    expect(termWeek("2026-07-22", S2)).toEqual({ phase: "before", daysUntil: 5 });
  });

  it("names the teaching week and the day in it", () => {
    expect(termWeek("2026-07-27", S2)).toEqual({ phase: "in", day: 0, monday: "2026-07-27", slot: { kind: "teaching", week: 1 } });
    expect(termWeek("2026-09-27", S2)).toMatchObject({ slot: { kind: "teaching", week: 9 }, day: 6 });
  });

  it("puts the mid-semester break after week 9 and shifts the weeks after it", () => {
    expect(termWeek("2026-09-30", S2)).toMatchObject({ monday: "2026-09-28", slot: { kind: "break", after: 9, index: 1, length: 1 } });
    expect(termWeek("2026-10-05", S2)).toMatchObject({ slot: { kind: "teaching", week: 10 } });
    expect(termWeek("2026-10-23", S2)).toMatchObject({ slot: { kind: "teaching", week: 12 } });
  });

  it("follows the teaching weeks with SWOT vac and the exams", () => {
    expect(termWeek("2026-10-28", S2)).toMatchObject({ slot: { kind: "swot", index: 1 } });
    expect(termWeek("2026-11-02", S2)).toMatchObject({ slot: { kind: "exams", index: 1, length: 3 } });
    expect(termWeek("2026-11-20", S2)).toMatchObject({ slot: { kind: "exams", index: 3 } });
    expect(termWeek("2026-11-23", S2)).toEqual({ phase: "after", since: 1 });
  });

  it("handles a two-week break and a second break", () => {
    const two = { ...S2, breaks: [{ after: 6, weeks: 2 }, { after: 9, weeks: 1 }] };
    expect(termWeek("2026-09-07", two)).toMatchObject({ slot: { kind: "break", after: 6, index: 1, length: 2 } });
    expect(termWeek("2026-09-14", two)).toMatchObject({ slot: { kind: "break", after: 6, index: 2, length: 2 } });
    expect(termWeek("2026-09-21", two)).toMatchObject({ slot: { kind: "teaching", week: 7 } });
    expect(schedule(two)).toHaveLength(12 + 3 + 1 + 3);
  });
});

describe("weekStart and slotStart", () => {
  it("finds the Monday of a teaching week across the break", () => {
    expect(weekStart(1, S2)).toBe("2026-07-27");
    expect(weekStart(10, S2)).toBe("2026-10-05");
    expect(slotStart(S2, (s) => s.kind === "exams")).toBe("2026-11-02");
  });
});

describe("weekLabel", () => {
  it("labels teaching weeks, the break, SWOT vac and exams", () => {
    expect(weekLabel("2026-08-03", S2)).toEqual({ short: "2", long: "Teaching week 2" });
    expect(weekLabel("2026-09-28", S2)).toEqual({ short: "–", long: "Mid-semester break" });
    expect(weekLabel("2026-10-26", S2)?.short).toBe("S");
    expect(weekLabel("2026-11-09", S2)?.short).toBe("E");
    expect(weekLabel("2026-12-01", S2)).toBeNull();
    expect(weekLabel("2026-08-03", null)).toBeNull();
  });
});

describe("cleanBreaks and termDates", () => {
  it("drops breaks outside the teaching weeks and sorts the rest", () => {
    expect(cleanBreaks([{ after: 9, weeks: 1 }, { after: 3, weeks: 2 }, { after: 12, weeks: 1 }], 12)).toEqual([
      { after: 3, weeks: 2 },
      { after: 9, weeks: 1 },
    ]);
  });

  it("is null until week 1 is known", () => {
    expect(termDates({ start: null, weeks: 12, breaks: [], swotWeeks: 1, examWeeks: 3 })).toBeNull();
    expect(termDates(S2)).toEqual(S2);
  });
});
