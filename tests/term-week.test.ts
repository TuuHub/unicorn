import { describe, expect, it } from "vitest";
import { termWeek, weekLabel, weekStart } from "../web/src/lib/term-week";

const S2 = { start: "2026-07-27", weeks: 12, breakAfter: null };
const WITH_BREAK = { start: "2026-07-27", weeks: 12, breakAfter: 6 };

describe("termWeek", () => {
  it("counts days before week 1", () => {
    expect(termWeek("2026-07-22", S2)).toEqual({ phase: "before", daysUntil: 5, weeks: 12 });
  });

  it("names the teaching week and the day in it", () => {
    expect(termWeek("2026-07-27", S2)).toEqual({ phase: "teaching", week: 1, weeks: 12, day: 0 });
    expect(termWeek("2026-08-09", S2)).toEqual({ phase: "teaching", week: 2, weeks: 12, day: 6 });
    expect(termWeek("2026-10-18", S2)).toEqual({ phase: "teaching", week: 12, weeks: 12, day: 6 });
  });

  it("is over after the last teaching week", () => {
    expect(termWeek("2026-10-19", S2)).toEqual({ phase: "after", weeksSince: 1, weeks: 12 });
  });

  it("skips the break and keeps counting after it", () => {
    expect(termWeek("2026-08-31", WITH_BREAK)).toMatchObject({ phase: "teaching", week: 6 });
    expect(termWeek("2026-09-07", WITH_BREAK)).toMatchObject({ phase: "break", after: 6 });
    expect(termWeek("2026-09-14", WITH_BREAK)).toMatchObject({ phase: "teaching", week: 7 });
    expect(termWeek("2026-10-19", WITH_BREAK)).toMatchObject({ phase: "teaching", week: 12 });
    expect(termWeek("2026-10-26", WITH_BREAK)).toMatchObject({ phase: "after" });
  });

  it("starts on the Monday of a mid-week start date", () => {
    expect(termWeek("2026-07-27", { ...S2, start: "2026-07-29" })).toMatchObject({ phase: "teaching", week: 1, day: 0 });
  });
});

describe("weekLabel and weekStart", () => {
  it("labels calendar rows and finds when a week starts", () => {
    expect(weekLabel("2026-09-08", WITH_BREAK)).toBe("Break");
    expect(weekLabel("2026-09-15", WITH_BREAK)).toBe("7");
    expect(weekLabel("2026-07-01", WITH_BREAK)).toBeNull();
    expect(weekStart(7, WITH_BREAK)).toBe("2026-09-14");
    expect(weekStart(1, S2)).toBe("2026-07-27");
  });
});
