import { describe, expect, it } from "vitest";
import { labelStructure } from "../src/kernel/courses";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { Kernel } from "../src/kernel/kernel";
import { GeminiDecisionJudge } from "../src/perception/gemini-decision";
import { JudgeBlockedError, JudgeUnavailableError, type Judge, type Judgment, type Question } from "../src/perception/judge";
import { perceive, perceivedLinks, perceptionMode } from "../src/perception/perceive";
import { questionsFor, renderItem } from "../src/perception/questions";
import { staffPosts } from "../src/perception/run";
import type { EdPost } from "../src/plugins/campus/ed-plugin";
import { buildMixedDataset } from "./support/dataset";
import { createTestDb } from "./support/sqlite-d1";

const NOW = () => new Date("2026-03-10T01:00:00.000Z");

// Answers by thread title; anything else is "about nothing".
class ScriptedJudge implements Judge {
  readonly name = "scripted";
  model = "scripted-1";
  calls: Array<{ input: string; questions: Question[] }> = [];
  constructor(private readonly script: (input: string, questions: Question[]) => Judgment | Error = () => ({ answers: {}, inputTokens: 0 })) {}
  async judge(input: string, questions: Question[]): Promise<Judgment> {
    this.calls.push({ input, questions });
    const out = this.script(input, questions);
    if (out instanceof Error) throw out;
    return out;
  }
}

function answers(input: string, questions: Question[], pick: { assessment?: [string, number]; change?: string; inject?: boolean }): Judgment {
  const link = questions.find((q) => q.id === "assessment");
  const result: Judgment["answers"] = {
    requirement_change: { answer: pick.change ?? "neither", probability: 0.8, distribution: { changed: 0.1, clarification: 0.1, neither: 0.8 } },
    instructs_ai: pick.inject ? { answer: "yes", probability: 0.99, distribution: { yes: 0.99, no: 0.01 } } : { answer: "no", probability: 0.99, distribution: { yes: 0.01, no: 0.99 } },
  };
  if (link && link.kind === "choice") {
    const [title, p] = pick.assessment ?? ["none", 0.9];
    const id = title === "none" ? "none" : Object.entries(link.options).find(([, text]) => text.includes(`"${title}"`))![0];
    result.assessment = { answer: id, probability: p, distribution: { [id]: p } };
  }
  void input;
  return { answers: result, inputTokens: 100 };
}

async function seeded() {
  const db = await createTestDb();
  await new Kernel(new D1ItemStore(db)).ingest(await buildMixedDataset());
  await labelStructure(db);
  return db;
}

describe("perception mode", () => {
  it("is off without a key, whatever the mode says, and on with a key and no mode", () => {
    expect(perceptionMode({ PERCEPTION_MODE: "on" })).toBe("off");
    expect(perceptionMode({ GEMINI_API_KEY: "k" })).toBe("on");
    expect(perceptionMode({ GEMINI_API_KEY: "k", PERCEPTION_MODE: "shadow" })).toBe("shadow");
    expect(perceptionMode({ GEMINI_API_KEY: "k", PERCEPTION_MODE: "ON" })).toBe("on");
    expect(perceptionMode({ GEMINI_API_KEY: "k", PERCEPTION_MODE: "off" })).toBe("off");
  });
});

describe("questions", () => {
  it("asks a three-way requirement question and links only when the unit has assessments", () => {
    const withLink = questionsFor("FIT2004", ["Assignment 1", "Assignment 2"]);
    expect(withLink.map((q) => q.id)).toEqual(["assessment", "requirement_change", "instructs_ai"]);
    const change = withLink[1]!;
    expect(change.kind === "choice" && Object.keys(change.options)).toEqual(["changed", "clarification", "neither"]);
    expect(questionsFor("FIT2004", []).map((q) => q.id)).toEqual(["requirement_change", "instructs_ai"]);
  });

  it("renders the unit, category, author role and a cut body", () => {
    const text = renderItem({ source: "s", itemId: "i", kind: "thread", course: "FIT2004", title: "T", body: "x".repeat(9000), category: "Assignments", subcategory: "A2", isStaff: true });
    expect(text).toContain("Unit: FIT2004\nTitle: T\nCategory: Assignments / A2\nPosted by: teaching staff");
    expect(text.endsWith("[cut]")).toBe(true);
  });
});

describe("perceive", () => {
  it("stores each answer with its provenance, and judges an item again only when it changes", async () => {
    const db = await seeded();
    const judge = new ScriptedJudge((input, questions) =>
      answers(input, questions, input.includes("Which assignment is due first?") ? { assessment: ["Assignment 2", 0.82] } : input.includes("Week 5 content") ? { change: "changed" } : {}),
    );
    const first = await perceive(db, judge, { mode: "shadow", now: NOW });
    expect(first).toMatchObject({ mode: "shadow", judged: 4, failed: 0, blocked: 0, inputTokens: 400 });

    const rows = (await db.prepare("SELECT * FROM annotations ORDER BY item_id, question").all<Record<string, unknown>>()).results;
    // Three Ed threads and one Canvas announcement, three questions each.
    expect(rows).toHaveLength(12);
    const link = rows.find((row) => row.item_id === "thread:12" && row.question === "assessment")!;
    expect(link).toMatchObject({ answer: "Assignment 2", probability: 0.82, judge: "scripted", model: "scripted-1", created_at: NOW().toISOString() });
    expect(link.question_version).toMatch(/^[0-9a-f]{16}$/);
    expect(link.input_key).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.parse(link.distribution_json as string)).toEqual({ "Assignment 2": 0.82 });
    expect(rows.find((row) => row.item_id === "thread:11" && row.question === "requirement_change")).toMatchObject({ answer: "changed" });
    // Tokens are counted once per call, on the first row it wrote.
    expect(rows.reduce((sum, row) => sum + Number(row.input_tokens ?? 0), 0)).toBe(400);

    // Nothing changed: nothing is asked.
    expect((await perceive(db, judge, { mode: "shadow", now: NOW })).judged).toBe(0);
    // A vote moves updated_at but not what the judge reads: the row is re-stamped, nothing asked.
    await db.prepare("UPDATE items SET updated_at = '2026-03-11T00:00:00.000Z' WHERE item_id = 'thread:11'").run();
    expect((await perceive(db, judge, { mode: "shadow", now: NOW })).judged).toBe(0);
    // An edit to the body: only that item is asked again.
    await db.prepare("UPDATE items SET body = body || ' Edited.', updated_at = '2026-03-12T00:00:00.000Z' WHERE item_id = 'thread:11'").run();
    expect((await perceive(db, judge, { mode: "shadow", now: NOW })).judged).toBe(1);
    // A new model re-judges everything.
    judge.model = "scripted-2";
    expect((await perceive(db, judge, { mode: "shadow", now: NOW })).judged).toBe(4);
  });

  it("asks only the questions that are out of date", async () => {
    const db = await seeded();
    const judge = new ScriptedJudge((input, questions) => answers(input, questions, {}));
    await perceive(db, judge, { mode: "shadow", now: NOW });
    judge.calls = [];
    // A new FIT2004 assessment changes FIT2004's link question only.
    await db.prepare(`INSERT INTO items (source, item_id, kind, title, timestamp, raw_json, created_at, updated_at, course, bucket, labeled_by) VALUES ('campus-moodle', 'assessment:3', 'assessment', 'Assignment 3', '2026-03-01T00:00:00Z', '{}', '2026-03-01T00:00:00Z', '2026-03-01T00:00:00Z', 'FIT2004', 'course/FIT2004/assignment-3', 'structure')`).run();
    expect((await perceive(db, judge, { mode: "shadow", now: NOW })).judged).toBe(3);
    expect(judge.calls.map((call) => call.questions.map((q) => q.id))).toEqual([["assessment"], ["assessment"], ["assessment"]]);
    // A moved deadline reorders nothing: no version changes.
    await db.prepare("UPDATE items SET due_at = '2026-01-01T00:00:00Z' WHERE item_id = 'assessment:3'").run();
    expect((await perceive(db, judge, { mode: "shadow", now: NOW })).judged).toBe(0);
  });

  it("stops the run when the key is refused or the quota is spent", async () => {
    const db = await seeded();
    const judge = new ScriptedJudge(() => new JudgeUnavailableError(429));
    const outcome = await perceive(db, judge, { mode: "shadow", now: NOW });
    expect(outcome).toMatchObject({ judged: 0, unavailable: 429 });
    expect(judge.calls.length).toBeLessThanOrEqual(4);
  });

  it("shows the judge the staff replies of a thread that has replies", async () => {
    const db = await seeded();
    await db.prepare("UPDATE facets SET data_json = json_set(data_json, '$.replies', 2) WHERE item_id = 'thread:12' AND type = 'engagement'").run();
    const asked: string[] = [];
    const judge = new ScriptedJudge((input, questions) => answers(input, questions, {}));
    await perceive(db, judge, { mode: "shadow", now: NOW, staffReplies: async ({ itemId }) => (asked.push(itemId), [{ at: "2026-03-11T02:00:00.000Z", body: "The deadline for Assignment 2 is now Friday." }]) });
    expect(asked).toContain("thread:12");
    expect(asked).not.toContain("thread:11");
    expect(judge.calls.find((call) => call.input.includes("Which assignment"))!.input).toContain("Replies from teaching staff:\n- The deadline for Assignment 2 is now Friday.");
    // The newest post the judge read dates the judgment, not the thread's opening.
    const observed = await db.prepare("SELECT DISTINCT observed_at FROM annotations WHERE item_id = 'thread:12'").all<{ observed_at: string }>();
    expect(observed.results).toEqual([{ observed_at: "2026-03-11T02:00:00.000Z" }]);
  });

  it("leaves a thread for the next run when its staff replies cannot be read", async () => {
    const db = await seeded();
    await db.prepare("UPDATE facets SET data_json = json_set(data_json, '$.replies', 2) WHERE item_id = 'thread:12' AND type = 'engagement'").run();
    const judge = new ScriptedJudge((input, questions) => answers(input, questions, {}));
    const outcome = await perceive(db, judge, { mode: "shadow", now: NOW, staffReplies: async ({ itemId }) => { if (itemId === "thread:12") throw new Error("ed 503"); return []; } });
    expect(outcome.failed).toBeGreaterThanOrEqual(1);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM annotations WHERE item_id = 'thread:12'").first<{ n: number }>()).toEqual({ n: 0 });
    await perceive(db, judge, { mode: "shadow", now: NOW, staffReplies: async () => [{ at: "2026-03-10T00:00:00.000Z", body: "Staff reply." }] });
    expect((await db.prepare("SELECT COUNT(*) AS n FROM annotations WHERE item_id = 'thread:12'").first<{ n: number }>())!.n).toBeGreaterThan(0);
  });

  it("never overwrites a student's correction", async () => {
    const db = await seeded();
    const judge = new ScriptedJudge((input, questions) => answers(input, questions, { assessment: ["Assignment 2", 0.95] }));
    await perceive(db, judge, { mode: "shadow", now: NOW });
    await db.prepare("UPDATE annotations SET judge = 'student', answer = 'none', probability = 1 WHERE item_id = 'thread:12' AND question = 'assessment'").run();
    judge.model = "scripted-2";
    await perceive(db, judge, { mode: "shadow", now: NOW });
    const row = await db.prepare("SELECT judge, answer FROM annotations WHERE item_id = 'thread:12' AND question = 'assessment'").first();
    expect(row).toEqual({ judge: "student", answer: "none" });
  });

  it("counts confident answers that disagree with the category rule", async () => {
    const db = await seeded();
    // thread:10 sits in assignment-1 by its category; the judge says Assignment 2 at 0.95.
    const judge = new ScriptedJudge((input, questions) => answers(input, questions, input.includes("Help with Assignment 1") ? { assessment: ["Assignment 2", 0.95] } : {}));
    expect((await perceive(db, judge, { mode: "shadow", now: NOW })).disagreements).toBe(1);
  });

  it("stays within its per-cycle limit and skips a failed call until the next cycle", async () => {
    const db = await seeded();
    let fail = true;
    const judge = new ScriptedJudge((input, questions) => (fail && input.includes("Week 5 content") ? new Error("http 503") : answers(input, questions, {})));
    expect(await perceive(db, judge, { mode: "shadow", limit: 2, now: NOW })).toMatchObject({ judged: expect.any(Number) });
    expect(judge.calls).toHaveLength(2);
    const outcome = await perceive(db, judge, { mode: "shadow", now: NOW });
    const total = (await db.prepare("SELECT COUNT(DISTINCT item_id) AS n FROM annotations").first<{ n: number }>())!.n;
    expect(outcome.failed + total).toBeGreaterThanOrEqual(4);
    expect(total).toBeLessThan(4);
    fail = false;
    expect((await perceive(db, judge, { mode: "shadow", now: NOW })).judged).toBe(1);
  });

  it("stores a refused input as blocked so it is not retried every hour", async () => {
    const db = await seeded();
    const judge = new ScriptedJudge((input, questions) => (input.includes("Week 5 content") ? new JudgeBlockedError("safety") : answers(input, questions, {})));
    expect(await perceive(db, judge, { mode: "shadow", now: NOW })).toMatchObject({ judged: 3, blocked: 1 });
    expect((await perceive(db, judge, { mode: "shadow", now: NOW })).blocked).toBe(0);
    const blocked = await db.prepare("SELECT answer, probability FROM annotations WHERE item_id = 'thread:11'").all();
    expect(blocked.results.every((row) => (row as { answer: string }).answer === "blocked")).toBe(true);
  });
});

describe("labelStructure with perceived links (mode on)", () => {
  it("files a thread the category could not place, never overrides a category match, and ignores weak links", async () => {
    const db = await seeded();
    const judge = new ScriptedJudge((input, questions) =>
      answers(input, questions, input.includes("Which assignment") ? { assessment: ["Assignment 2", 0.82] } : input.includes("Help with Assignment 1") ? { assessment: ["Assignment 2", 0.99] } : { assessment: ["Assignment 1", 0.55] }),
    );
    await perceive(db, judge, { mode: "on", now: NOW });
    const links = await perceivedLinks(db);
    expect([...links.values()].sort()).toEqual(["Assignment 2", "Assignment 2"]);
    await labelStructure(db, { perceivedLinks: links });
    const bucket = async (id: string) => (await db.prepare("SELECT bucket FROM items WHERE item_id = ?").bind(id).first<{ bucket: string }>())!.bucket;
    expect(await bucket("thread:12")).toBe("course/FIT2004/assignment-2");
    expect(await bucket("thread:10")).toBe("course/FIT2004/assignment-1");
    expect(await bucket("thread:11")).toBe("course/FIT2004/general");
  });
});

describe("Gemini Decision adapter", () => {
  it("sends one request with every question and reads probabilities back", async () => {
    let sent: { url: string; init: RequestInit } | null = null;
    const fetcher = (async (url: string, init: RequestInit) => {
      sent = { url, init };
      return Response.json({
        answers: {
          assessment: { type: "choice", choice: "a1", probabilities: { a0: 0.1, a1: 0.85, none: 0.05 }, confidence: 0.85 },
          requirement_change: { type: "choice", choice: "clarification", probabilities: { changed: 0.2, clarification: 0.7, neither: 0.1 } },
          instructs_ai: { type: "noul", noul: 0.01, confidence: 0.99 },
        },
        usage: { total_input_tokens: 512, total_output_tokens: 0 },
      });
    }) as unknown as typeof fetch;
    const judge = new GeminiDecisionJudge("key", fetcher);
    const out = await judge.judge("text", questionsFor("FIT2004", ["A1", "A2"]));
    const body = JSON.parse(String(sent!.init.body));
    expect(sent!.url).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
    expect((sent!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("key");
    expect(body).toMatchObject({ model: "gemini-decision-1", input: "text" });
    expect(body.questions.instructs_ai.type).toBe("noul");
    expect(Object.keys(body.questions.requirement_change.criteria)).toEqual(["changed", "clarification", "neither"]);
    expect(out.inputTokens).toBe(512);
    expect(out.answers.assessment).toMatchObject({ answer: "a1", probability: 0.85 });
    expect(out.answers.requirement_change).toMatchObject({ answer: "clarification", probability: 0.7 });
    expect(out.answers.instructs_ai).toMatchObject({ answer: "no", probability: 0.99 });
  });

  it("turns a safety refusal into JudgeBlockedError and never echoes the response body", async () => {
    const refuse = (async () => Response.json({ error: { code: "safety", message: "quoting: secret student text" } }, { status: 400 })) as unknown as typeof fetch;
    await expect(new GeminiDecisionJudge("k", refuse).judge("x", questionsFor("U", []))).rejects.toBeInstanceOf(JudgeBlockedError);
    const fail = (async () => Response.json({ error: { status: "RESOURCE_EXHAUSTED", message: "secret student text" } }, { status: 429 })) as unknown as typeof fetch;
    const error = await new GeminiDecisionJudge("k", fail).judge("x", questionsFor("U", [])).catch((e: Error) => e);
    expect(String(error)).toContain("http 429");
    expect(String(error)).not.toContain("secret");
  });
});

describe("staff replies", () => {
  it("keeps staff posts from answers, comments and nested replies, oldest first", () => {
    const post = (role: string | null, at: string, body: string, replies: EdPost[] = []): EdPost => ({ author: "x", role, at, body, endorsed: false, votes: 0, replies });
    const posts = [post("student", "2026-03-01", "q?", [post("tutor", "2026-03-03", "second")]), post("admin", "2026-03-02", "first")];
    expect(staffPosts(posts)).toEqual([{ at: "2026-03-02", body: "first" }, { at: "2026-03-03", body: "second" }]);
  });
});
