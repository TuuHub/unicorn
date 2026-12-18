import { describe, expect, it } from "vitest";
import { proposeFact } from "../src/pass/cards";
import { handleReviewPost, reviewPayload } from "../src/pass/review";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2026-09-26T10:00:00.000Z");
const noFetch = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

describe("panel review", () => {
  it("lists an agent's proposal, takes the student's fix, and adds the student's own facts", async () => {
    const db = await createTestDb();
    const proposed = await proposeFact(db, { scope: "FIT2004", field: "ai_policy", value: "AI allowed for brainstorming", quote: "You may use AI to brainstorm", author: "Claude" }, NOW);
    expect(proposed.ok).toBe(true);
    const before = await reviewPayload(db, NOW, noFetch);
    expect(before.pending).toHaveLength(1);
    const id = before.pending[0]!.id!;

    const fixed = await handleReviewPost(db, form({ action: "confirm", id, value: "AI allowed for brainstorming only, cite it" }), NOW);
    expect(fixed.status).toBe(200);
    const added = await handleReviewPost(db, form({ action: "add", scope: "profile", field: "major", value: "Computer Science, year 2" }), NOW);
    expect(added.status).toBe(200);
    const bad = await handleReviewPost(db, form({ action: "add", scope: "not a unit", field: "x", value: "y" }), NOW);
    expect(bad.status).toBe(400);

    const after = await reviewPayload(db, NOW, noFetch);
    expect(after.pending).toHaveLength(0);
    const card = after.cards.find((c) => c.unit === "FIT2004")!;
    expect(card.facts.find((f) => f.field === "ai_policy")).toMatchObject({ status: "confirmed", origin: "student", value: "AI allowed for brainstorming only, cite it" });
    expect(after.profile.find((f) => f.field === "major")?.value).toBe("Computer Science, year 2");
  });
});
