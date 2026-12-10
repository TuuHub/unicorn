import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { wrapSqliteD1 } from "../server/sqlite-d1";
import { D1ActivityLog } from "../src/activity";
import { applyDeadlineMarks, handleDeadlineMarkPost, loadDeadlineMarks } from "../src/deadline-marks";
import { D1MemoryStore } from "../src/memory";
import {
  detectPlanRhythm,
  handleCandidatePost,
  listCandidates,
  loadDeadlineRules,
  proposeCandidate,
  titleStem,
} from "../src/memory-candidates";

const MIGRATIONS_DIR = path.join(import.meta.dirname, "..", "migrations");
const NOW = new Date("2026-12-09T09:00:00Z");

function openDb(): D1Database {
  const raw = new DatabaseSync(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    raw.exec(readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
  }
  return wrapSqliteD1(raw);
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

async function addItem(db: D1Database, itemId: string, title: string, course = "FIT2004", due = "2026-12-01T00:00:00Z"): Promise<void> {
  await db
    .prepare("INSERT INTO items (source, item_id, kind, title, timestamp, raw_json, created_at, updated_at, course) VALUES ('moodle', ?, 'assessment', ?, ?, '{}', ?, ?, ?)")
    .bind(itemId, title, due, due, due, course)
    .run();
}

async function hideThree(db: D1Database, activity: D1ActivityLog): Promise<Response> {
  for (const n of ["3", "4", "5"]) await addItem(db, `a${n}`, `Week ${n} attendance check-in`);
  let last: Response | null = null;
  for (const n of ["3", "4", "5"]) last = await handleDeadlineMarkPost(db, form({ source: "moodle", itemId: `a${n}`, mark: "ignored" }), NOW, activity);
  return last!;
}

describe("titleStem", () => {
  it("folds numbers, unit codes and punctuation so a series shares one stem", () => {
    expect(titleStem("Week 3 attendance check-in")).toBe("week # attendance check in");
    expect(titleStem("FIT2004 Week 11 Attendance Check-in")).toBe("week # attendance check in");
    expect(titleStem("第 8 周 测验")).toBe("第 # 周 测验");
  });
});

describe("habits from deadline marks", () => {
  it("suggests hiding lookalikes after three hides, and the rule acts only once accepted", async () => {
    const db = openDb();
    const activity = new D1ActivityLog(db, () => NOW);
    const res = await hideThree(db, activity);
    const body = (await res.json()) as { suggestions: Array<{ id: string; kind: string; content: string; count: number }> };
    expect(body.suggestions).toHaveLength(1);
    expect(body.suggestions[0]).toMatchObject({ kind: "deadline.hide", count: 3 });
    expect(body.suggestions[0]!.content).toContain('"Week N attendance check-in" in FIT2004');

    const lookalike = { source: "moodle", itemId: "a6", title: "Week 6 Attendance check-in", course: "FIT2004", state: null, dueAt: "2026-12-12T00:00:00Z" };
    const other = { source: "moodle", itemId: "q1", title: "Quiz 1", course: "FIT2004", state: null, dueAt: "2026-12-12T00:00:00Z" };
    expect(applyDeadlineMarks([lookalike, other], await loadDeadlineMarks(db), await loadDeadlineRules(db), NOW)).toHaveLength(2);

    const memory = new D1MemoryStore(db, () => NOW);
    const accepted = await handleCandidatePost(db, memory, activity, form({ id: body.suggestions[0]!.id, decision: "accept" }), NOW);
    expect(accepted.status).toBe(200);
    const corrections = await memory.items("corrections");
    expect(corrections.map((i) => i.content).join("\n")).toContain("attendance check-in");

    const rules = await loadDeadlineRules(db);
    expect(applyDeadlineMarks([lookalike, other], {}, rules, NOW).map((i) => i.itemId)).toEqual(["q1"]);

    // Deleting the memory entry turns the rule off.
    await db.prepare("UPDATE memory_items SET deleted_at = ? WHERE store = 'corrections'").bind(NOW.toISOString()).run();
    expect(await loadDeadlineRules(db)).toEqual([]);
  });

  it("does not count an item the student hid and then restored", async () => {
    const db = openDb();
    const activity = new D1ActivityLog(db, () => NOW);
    for (const n of ["3", "4", "5"]) await addItem(db, `a${n}`, `Week ${n} attendance check-in`);
    await handleDeadlineMarkPost(db, form({ source: "moodle", itemId: "a3", mark: "ignored" }), NOW, activity);
    await handleDeadlineMarkPost(db, form({ source: "moodle", itemId: "a3", mark: "clear" }), NOW, activity);
    await handleDeadlineMarkPost(db, form({ source: "moodle", itemId: "a4", mark: "ignored" }), NOW, activity);
    const res = await handleDeadlineMarkPost(db, form({ source: "moodle", itemId: "a5", mark: "ignored" }), NOW, activity);
    expect(((await res.json()) as { suggestions: unknown[] }).suggestions).toEqual([]);
  });

  it("never offers a rejected habit again", async () => {
    const db = openDb();
    const activity = new D1ActivityLog(db, () => NOW);
    const res = await hideThree(db, activity);
    const id = ((await res.json()) as { suggestions: Array<{ id: string }> }).suggestions[0]!.id;
    await handleCandidatePost(db, new D1MemoryStore(db, () => NOW), activity, form({ id, decision: "reject" }), NOW);
    await addItem(db, "a6", "Week 6 attendance check-in");
    const again = await handleDeadlineMarkPost(db, form({ source: "moodle", itemId: "a6", mark: "ignored" }), NOW, activity);
    expect(((await again.json()) as { suggestions: unknown[] }).suggestions).toEqual([]);
    expect(await listCandidates(db, "pending")).toEqual([]);
  });

  it("counts lookalikes handed in elsewhere as done once their date passes", async () => {
    const db = openDb();
    const activity = new D1ActivityLog(db, () => NOW);
    for (const n of ["1", "2", "3"]) await addItem(db, `l${n}`, `Lab ${n} sign-off`, "FIT1045");
    let res: Response | null = null;
    for (const n of ["1", "2", "3"]) res = await handleDeadlineMarkPost(db, form({ source: "moodle", itemId: `l${n}`, mark: "done" }), NOW, activity);
    const id = ((await res!.json()) as { suggestions: Array<{ id: string; kind: string }> }).suggestions.find((s) => s.kind === "deadline.done")!.id;
    await handleCandidatePost(db, new D1MemoryStore(db, () => NOW), activity, form({ id, decision: "accept" }), NOW);
    const past = { source: "moodle", itemId: "l4", title: "Lab 4 sign-off", course: "FIT1045", state: null, dueAt: "2026-12-08T00:00:00Z" };
    const future = { ...past, itemId: "l5", title: "Lab 5 sign-off", dueAt: "2026-12-15T00:00:00Z" };
    const out = applyDeadlineMarks([past, future], {}, await loadDeadlineRules(db), NOW);
    expect(out[0]).toMatchObject({ state: "done", markedBy: "rule" });
    expect(out[1]!.markedBy).toBeUndefined();
  });
});

describe("plan rhythm", () => {
  it("suggests the time of week the student ticks tasks off", async () => {
    const db = openDb();
    const sundays = ["2026-11-01", "2026-11-08", "2026-11-15", "2026-11-22", "2026-11-29", "2026-12-06"];
    const log = (at: string) => new D1ActivityLog(db, () => new Date(at));
    // 20:00 in Melbourne on a Sunday is 09:00 UTC the same day.
    for (const day of sundays) await log(`${day}T09:00:00Z`).record({ kind: "memory", name: "plan", status: "ok", via: "panel", detail: { status: "ticked" } });
    for (const at of ["2026-11-03T01:00:00Z", "2026-11-11T02:00:00Z", "2026-11-19T03:00:00Z"]) {
      await log(at).record({ kind: "memory", name: "plan", status: "ok", via: "panel", detail: { status: "ticked" } });
    }
    const candidate = await detectPlanRhythm(db, NOW, "Australia/Melbourne");
    expect(candidate?.content).toBe("Usually works through the week's plan on Sunday evenings (6 of the last 9 tasks were ticked off then).");
    expect(candidate?.target).toBe("user");
  });
});

describe("activity retention", () => {
  it("keeps the student's panel actions longer than tool calls", async () => {
    const db = openDb();
    const old = new D1ActivityLog(db, () => new Date("2026-10-01T00:00:00Z"));
    await old.record({ kind: "tool", name: "upcoming", status: "ok", via: "oauth" });
    await old.record({ kind: "action", name: "deadline.mark", status: "ok", via: "panel" });
    await new D1ActivityLog(db, () => NOW).prune(30);
    const { results } = await db.prepare("SELECT kind FROM activity_log").all<{ kind: string }>();
    expect(results.map((r) => r.kind)).toEqual(["action"]);
  });
});

describe("agent proposals", () => {
  it("refreshes a pending proposal instead of adding a second one", async () => {
    const db = openDb();
    const input = { ruleKey: "agent:abc", kind: "agent" as const, target: "user" as const, content: "Starts plans four days early", count: 2, proposedBy: "Claude" };
    expect((await proposeCandidate(db, input, NOW)).status).toBe("added");
    expect((await proposeCandidate(db, { ...input, count: 3 }, NOW)).status).toBe("updated");
    expect(await listCandidates(db, "pending")).toHaveLength(1);
  });
});

describe("answering a suggestion safely", () => {
  it("answers once when the student double-clicks Keep it", async () => {
    const db = openDb();
    const activity = new D1ActivityLog(db, () => NOW);
    const id = ((await (await hideThree(db, activity)).json()) as { suggestions: Array<{ id: string }> }).suggestions[0]!.id;
    const memory = new D1MemoryStore(db, () => NOW);
    const [a, b] = await Promise.all([
      handleCandidatePost(db, memory, activity, form({ id, decision: "accept" }), NOW),
      handleCandidatePost(db, memory, activity, form({ id, decision: "accept" }), NOW),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((await memory.items("corrections")).filter((i) => i.content.includes("attendance"))).toHaveLength(1);
  });

  it("links to the entry that already says it instead of failing", async () => {
    const db = openDb();
    const activity = new D1ActivityLog(db, () => NOW);
    const memory = new D1MemoryStore(db, () => NOW);
    await proposeCandidate(db, { ruleKey: "agent:x", kind: "agent", target: "user", content: "Works best in the mornings", count: 1, proposedBy: "Claude" }, NOW);
    const [pending] = await listCandidates(db, "pending");
    const { writeMemory } = await import("../src/agent-memory");
    await writeMemory(memory, "user", [{ action: "add", content: "Works best in the mornings" }], { now: NOW });
    const res = await handleCandidatePost(db, memory, activity, form({ id: pending!.id, decision: "accept" }), NOW);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { candidate: { memoryId: string | null } }).candidate.memoryId).toMatch(/^m_[0-9a-f]{8}$/);
  });

  it("keeps a habit acting after its memory entry is reworded", async () => {
    const db = openDb();
    const activity = new D1ActivityLog(db, () => NOW);
    const memory = new D1MemoryStore(db, () => NOW);
    const id = ((await (await hideThree(db, activity)).json()) as { suggestions: Array<{ id: string }> }).suggestions[0]!.id;
    await handleCandidatePost(db, memory, activity, form({ id, decision: "accept" }), NOW);
    const entry = (await memory.items("corrections")).find((i) => i.content.includes("attendance"))!;
    const { writeMemory } = await import("../src/agent-memory");
    await writeMemory(memory, "corrections", [{ action: "supersede", id: entry.id, content: "Skip FIT2004 weekly attendance check-ins in deadlines" }], { now: NOW });
    expect(await loadDeadlineRules(db)).toHaveLength(1);
  });

  it("does not bring back a refused suggestion when an agent rewords it", async () => {
    const db = openDb();
    const activity = new D1ActivityLog(db, () => NOW);
    const memory = new D1MemoryStore(db, () => NOW);
    const first = await proposeCandidate(db, { ruleKey: "agent:1", kind: "agent", target: "user", content: "Prefers studying late at night after work", count: 1, proposedBy: "Claude" }, NOW);
    await handleCandidatePost(db, memory, activity, form({ id: first.candidate!.id, decision: "reject" }), NOW);
    const reworded = await proposeCandidate(db, { ruleKey: "agent:2", kind: "agent", target: "user", content: "Prefers studying late at night, after work", count: 1, proposedBy: "Codex" }, NOW);
    expect(reworded.status).toBe("decided");
    const different = await proposeCandidate(db, { ruleKey: "agent:3", kind: "agent", target: "user", content: "Keeps lecture notes in Notion", count: 1, proposedBy: "Codex" }, NOW);
    expect(different.status).toBe("added");
  });
});

describe("door: memory({propose:true}) and learn-habits", () => {
  it("sends an agent's habit to the inbox, not memory, and the playbook lists actions and suggestions", async () => {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const { D1BriefStore } = await import("../src/briefs");
    const { createDoorMcpServer } = await import("../src/mcp/door");
    const { D1DoorRepository } = await import("../src/mcp/door-repository");
    const { D1SettingsRepository } = await import("../src/settings");
    const db = openDb();
    const activity = new D1ActivityLog(db, () => NOW);
    await hideThree(db, activity);
    const memory = new D1MemoryStore(db, () => NOW);
    const server = await createDoorMcpServer({
      briefs: new D1BriefStore(db),
      memory,
      repo: new D1DoorRepository(db),
      settings: new D1SettingsRepository(db),
      schedulerStatus: async () => ({ running: true }),
      now: () => NOW,
      db,
      caller: { actor: "Claude", via: "oauth", userAgent: "Claude-User" },
    });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);

    const proposed = await client.callTool({
      name: "memory",
      arguments: { target: "user", propose: true, operations: [{ action: "add", content: "Starts assignment plans four days before they are due" }] },
    });
    expect(proposed.isError).toBeFalsy();
    expect(await memory.items("user")).toEqual([]);
    const pending = await listCandidates(db, "pending");
    expect(pending.find((c) => c.kind === "agent")).toMatchObject({ proposedBy: "Claude", target: "user" });

    const run = await client.callTool({ name: "run_playbook", arguments: { name: "learn-habits" } });
    const data = (run.structuredContent as { data: { actions: Array<{ what: string; title?: string }>; suggestions: Array<{ status: string }> } }).data;
    expect(data.actions.filter((x) => x.what === "deadline.mark")).toHaveLength(3);
    expect(data.suggestions).toHaveLength(2);
    await client.close();
    await server.close();
  });
});
