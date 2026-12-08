import { describe, expect, it } from "vitest";
import { unitName } from "../src/panel-campus";

describe("unitName", () => {
  it("drops the code and the term the unit page already shows", () => {
    expect(unitName("FIT3171 Databases - S2 2026", "FIT3171", "S2 2026")).toBe("Databases");
    expect(unitName("FIT3171 Databases", "FIT3171", "S2 2026")).toBe("Databases");
    expect(unitName("MAT1830: Discrete maths (S2 2026)", "MAT1830", "S2 2026")).toBe("Discrete maths");
  });

  it("leaves nothing when the title is only the code", () => {
    expect(unitName("FIT3171", "FIT3171", null)).toBe("");
    expect(unitName(null, "FIT3171", null)).toBe("");
  });
});

describe("recentChanges", () => {
  it("hides an archive and a restore of the same item that cancel out within two hours", async () => {
    const { createTestDb } = await import("./support/sqlite-d1");
    const { recentChanges } = await import("../src/panel-campus");
    const db = await createTestDb();
    const insert = db.prepare("INSERT INTO changes (type, source, item_id, kind, title, created_at) VALUES (?, 'campus-moodle', ?, 'grade', ?, ?)");
    await db.batch([
      insert.bind("item.archived", "grade:1", "Quiz 1", "2026-12-08T15:42:20.000Z"),
      insert.bind("item.restored", "grade:1", "Quiz 1", "2026-12-08T16:43:10.000Z"),
      insert.bind("item.archived", "grade:2", "Quiz 2", "2026-12-08T16:43:20.000Z"),
      insert.bind("grade.changed", "grade:3", "Quiz 3", "2026-12-08T16:44:00.000Z"),
    ]);
    const rows = await recentChanges(db, { limit: 10 });
    expect(rows.map((row) => `${row.type} ${row.item_id}`)).toEqual(["grade.changed grade:3", "item.archived grade:2"]);
  });
});
