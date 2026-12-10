import { describe, expect, it, vi } from "vitest";
import { runRetention } from "../src/retention";

describe("runRetention", () => {
  it("archives items older than the configured hot window", async () => {
    const repository = { archiveBefore: vi.fn().mockResolvedValue(4) };

    const archived = await runRetention(repository, 30, new Date("2026-07-13T00:00:00.000Z"));

    expect(archived).toBe(4);
    expect(repository.archiveBefore).toHaveBeenCalledWith(
      "2026-06-13T00:00:00.000Z",
      "2026-07-13T00:00:00.000Z",
    );
  });
});

describe("D1RetentionRepository against D1", () => {
  it("archives old threads and assessments but leaves records the source still lists (grades, courses)", async () => {
    const { createTestDb } = await import("./support/sqlite-d1");
    const { D1RetentionRepository } = await import("../src/retention");
    const db = await createTestDb();
    const insert = db.prepare(
      "INSERT INTO items (source, item_id, kind, title, timestamp, url, body, raw_json, created_at, updated_at) VALUES ('campus-moodle', ?, ?, ?, '2026-05-01T00:00:00.000Z', NULL, NULL, '{}', '2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z')",
    );
    await db.batch([
      insert.bind("thread:1", "thread", "Old thread"),
      insert.bind("grade:1", "grade", "S1 quiz"),
      insert.bind("assessment:1", "assessment", "S1 assignment"),
      insert.bind("course:1", "course", "S1 unit"),
    ]);
    const archived = await new D1RetentionRepository(db).archiveBefore("2026-06-01T00:00:00.000Z", "2026-12-08T00:00:00.000Z");
    expect(archived).toBe(2);
    const live = await db.prepare("SELECT kind FROM items WHERE archived_at IS NULL ORDER BY kind").all<{ kind: string }>();
    expect(live.results.map((row) => row.kind)).toEqual(["course", "grade"]);
  });
});
