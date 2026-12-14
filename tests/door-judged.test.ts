import { describe, expect, it } from "vitest";
import { labelStructure } from "../src/kernel/courses";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { Kernel } from "../src/kernel/kernel";
import { judgedClause } from "../src/mcp/door";
import { D1DoorRepository } from "../src/mcp/door-repository";
import { buildMixedDataset } from "./support/dataset";
import { createTestDb } from "./support/sqlite-d1";

async function seeded() {
  const db = await createTestDb();
  await new Kernel(new D1ItemStore(db)).ingest(await buildMixedDataset());
  await labelStructure(db);
  return db;
}

async function annotate(db: D1Database, itemId: string, question: string, answer: string, probability: number, judge = "gemini-decision") {
  await db
    .prepare(
      `INSERT INTO annotations (source, item_id, question, answer, probability, judge, model, question_version, input_key, created_at, checked_at)
       SELECT source, item_id, ?, ?, ?, ?, 'gemini-decision-1', 'v', 'k', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z' FROM items WHERE item_id = ?`,
    )
    .bind(question, answer, probability, judge, itemId)
    .run();
}

describe("judgments in the door", () => {
  it("adds the judge's reading to listed threads, and nothing to unjudged ones", async () => {
    const db = await seeded();
    await annotate(db, "thread:12", "assessment", "Assignment 2", 0.93);
    await annotate(db, "thread:12", "requirement_change", "changed", 0.81);
    await annotate(db, "thread:10", "assessment", "Assignment 1", 0.55);
    await annotate(db, "thread:10", "requirement_change", "neither", 0.9);
    const repo = new D1DoorRepository(db);
    const items = await repo.searchItems({ query: "assignment", limit: 20 });
    const byId = new Map(items.map((item) => [item.itemId, item]));
    expect(byId.get("thread:12")?.judged).toEqual({
      judge: "gemini-decision-1",
      assessment: { title: "Assignment 2", probability: 0.93, uncertain: false },
      change: { answer: "changed", probability: 0.81 },
    });
    expect(byId.get("thread:10")?.judged).toEqual({ judge: "gemini-decision-1", assessment: { title: "Assignment 1", probability: 0.55, uncertain: true } });
    expect([...byId.values()].filter((item) => item.kind !== "thread" && item.kind !== "announcement").every((item) => item.judged === undefined)).toBe(true);
  });

  it("lists judged changes in the course view", async () => {
    const db = await seeded();
    await annotate(db, "thread:12", "assessment", "Assignment 2", 0.93);
    await annotate(db, "thread:12", "requirement_change", "changed", 0.81);
    await annotate(db, "thread:11", "requirement_change", "changed", 0.3);
    const view = await new D1DoorRepository(db, () => new Date("2026-03-12T00:00:00Z")).course("FIT2004");
    expect(view.judgedChanges?.map((item) => item.itemId)).toEqual(["thread:12"]);
    expect(view.judgedChanges?.[0]?.judged?.assessment?.title).toBe("Assignment 2");
  });

  it("names a student's correction as theirs", async () => {
    const db = await seeded();
    await annotate(db, "thread:12", "assessment", "Assignment 1", 1, "student");
    const items = await new D1DoorRepository(db).searchItems({ query: "assignment", limit: 20 });
    expect(items.find((item) => item.itemId === "thread:12")?.judged?.judge).toBe("student");
  });

  it("says judged, names the judge, and marks an uncertain link", () => {
    expect(judgedClause({ judge: "gemini-decision-1", assessment: { title: "Assignment 2", probability: 0.93, uncertain: false }, change: { answer: "changed", probability: 0.81 } })).toBe(
      "judged by gemini-decision-1: about Assignment 2 (0.93); staff changed a requirement (0.81)",
    );
    expect(judgedClause({ judge: "gemini-decision-1", assessment: { title: "Assignment 1", probability: 0.55, uncertain: true } })).toBe("judged by gemini-decision-1: maybe about Assignment 1 (0.55)");
    expect(judgedClause({ judge: "student", change: { answer: "clarification", probability: 1 } })).toBe("corrected by the student: staff clarified a requirement (1.00)");
    expect(judgedClause(undefined)).toBeNull();
  });
});
