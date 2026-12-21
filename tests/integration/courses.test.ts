import { beforeEach, describe, expect, it } from "vitest";
import { D1ItemStore } from "../../src/kernel/d1-item-store";
import { labelStructure } from "../../src/kernel/courses";
import { Kernel } from "../../src/kernel/kernel";
import { buildMixedDataset } from "../support/dataset";
import { createTestDb } from "../support/sqlite-d1";

interface LabelRow {
  source: string;
  item_id: string;
  course: string | null;
  bucket: string | null;
  labeled_by: string | null;
}

async function readLabels(db: D1Database): Promise<Map<string, LabelRow>> {
  const rows = await db.prepare("SELECT source, item_id, course, bucket, labeled_by FROM items").all<LabelRow>();
  return new Map(rows.results.map((row) => [`${row.source}\u0000${row.item_id}`, row]));
}

describe("labelStructure (real schema)", () => {
  let db: D1Database;

  beforeEach(async () => {
    db = await createTestDb();
    const kernel = new Kernel(new D1ItemStore(db));
    await kernel.ingest(await buildMixedDataset());
  });

  it("labels every structurally-resolvable item with its course code and bucket", async () => {
    await labelStructure(db);
    const labels = await readLabels(db);

    // Moodle assessments: assessment kind -> course/<code>/<assessment-title-slug>.
    expect(labels.get("campus-moodle\u0000assessment:1")).toMatchObject({
      course: "FIT2004",
      bucket: "course/FIT2004/assignment-1",
      labeled_by: "structure",
    });
    expect(labels.get("campus-moodle\u0000assessment:2")).toMatchObject({
      course: "FIT2004",
      bucket: "course/FIT2004/assignment-2",
      labeled_by: "structure",
    });

    // A course item's own course-identity resolves to itself, landing in that
    // course's general bucket (kind "course" is not an assessment kind).
    expect(labels.get("campus-moodle\u0000course:100")).toMatchObject({ course: "FIT2004", bucket: "course/FIT2004/general" });
    expect(labels.get("campus-ed\u0000course:200")).toMatchObject({ course: "FIT2004", bucket: "course/FIT2004/general" });

    // Ed threads: category matcher's three outcomes, cross-source (Ed thread
    // matched against a Moodle assessment title via the shared course code).
    expect(labels.get("campus-ed\u0000thread:10")).toMatchObject({
      course: "FIT2004",
      bucket: "course/FIT2004/assignment-1", // exact category match
      labeled_by: "structure",
    });
    expect(labels.get("campus-ed\u0000thread:11")).toMatchObject({
      course: "FIT2004",
      bucket: "course/FIT2004/general", // no matching assessment
    });
    expect(labels.get("campus-ed\u0000thread:12")).toMatchObject({
      course: "FIT2004",
      bucket: "course/FIT2004/general", // ambiguous prefix match against two assessments
    });

    // OnTrack: a separate unit, and each task its own bucket.
    expect(labels.get("campus-ontrack\u0000course:300")).toMatchObject({ course: "FIT1045", bucket: "course/FIT1045/general" });
    expect(labels.get("campus-ontrack\u0000task:77:20")).toMatchObject({ course: "FIT1045", bucket: "course/FIT1045/5-1p-loops" });
  });

  it("never overwrites a label the student or an older version set", async () => {
    await labelStructure(db);

    // A correction on an item structure would otherwise re-bucket.
    await db
      .prepare("UPDATE items SET course = ?, bucket = ?, labeled_by = 'triage' WHERE source = ? AND item_id = ?")
      .bind("LIFE", "life/admin", "campus-ed", "thread:11")
      .run();

    const result = await labelStructure(db);

    const labels = await readLabels(db);
    expect(labels.get("campus-ed\u0000thread:11")).toMatchObject({
      course: "LIFE",
      bucket: "life/admin",
      labeled_by: "triage",
    });
    // The triage-protected item is excluded from candidateRows entirely, and
    // every structure label is already current, so this run writes nothing.
    const relabeledKeys = [...labels.entries()].filter(([, row]) => row.labeled_by === "structure").map(([key]) => key);
    expect(relabeledKeys).not.toContain("campus-ed\u0000thread:11");
    expect(result.labeled).toBe(0);
  });

  it("is idempotent: a second run with no changes keeps the labels and writes nothing", async () => {
    const first = await labelStructure(db);
    const firstLabels = await readLabels(db);

    const second = await labelStructure(db);
    const secondLabels = await readLabels(db);

    expect(first.labeled).toBeGreaterThan(0);
    expect(second.labeled).toBe(0);
    expect(secondLabels).toEqual(firstLabels);
  });
});
