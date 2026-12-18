import { describe, expect, it } from "vitest";
import { AgentHooks, webhookPayload } from "../src/agent-hooks";
import { wakeForAssignments } from "../src/pass/wake";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2026-09-26T10:00:00.000Z");
const ADMIN = "admin-token-admin-token-0001";
const ROUTINE = "https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJKLMNOPQRSTUVW/fire";
const TOKEN = "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz";

async function change(db: D1Database, type: string, kind: string, title: string, after: unknown = null, source = "campus-moodle", itemId = title) {
  await db
    .prepare("INSERT INTO changes (type, source, item_id, kind, title, url, field, before_json, after_json, topic, created_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, NULL, ?)")
    .bind(type, source, itemId, kind, title, after === null ? null : JSON.stringify(after), NOW.toISOString())
    .run();
}

function recorder() {
  const bodies: string[] = [];
  const fetcher = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)).text);
    return Response.json({ claude_code_session_url: "https://claude.ai/code/session_x" });
  }) as unknown as typeof fetch;
  return { bodies, fetcher };
}

describe("assignment wake", () => {
  it("only moves the cursor with no hook on, and on its first run", async () => {
    const db = await createTestDb();
    await change(db, "item.added", "assignment", "Assignment 1");
    const { fetcher, bodies } = recorder();
    expect((await wakeForAssignments({ db, adminToken: ADMIN, now: NOW, fetcher })).status).toBe("off");
    await new AgentHooks(db, ADMIN, () => NOW).add("routine", { name: "Claude", url: ROUTINE, token: TOKEN });
    await change(db, "item.added", "assignment", "Assignment 2");
    // The cursor was set while no hook was on, so Assignment 2 is news but Assignment 1 is not.
    const outcome = await wakeForAssignments({ db, adminToken: ADMIN, now: NOW, fetcher });
    expect(outcome.status).toBe("woke");
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain("Assignment 2");
    expect(bodies[0]).not.toContain("Assignment 1");
  });

  it("wakes once per change, for new, re-dated and re-specified assessments only", async () => {
    const db = await createTestDb();
    await new AgentHooks(db, ADMIN, () => NOW).add("routine", { name: "Claude", url: ROUTINE, token: TOKEN });
    const { fetcher, bodies } = recorder();
    expect((await wakeForAssignments({ db, adminToken: ADMIN, now: NOW, fetcher })).status).toBe("first");
    await change(db, "item.added", "assignment", "Assignment 1");
    await change(db, "deadline.changed", "quiz", "Quiz 3", "2026-10-02T13:59:00.000Z");
    await change(db, "item.added", "announcement", "Welcome");
    await change(db, "state.changed", "assignment", "Assignment 0");
    const first = await wakeForAssignments({ db, adminToken: ADMIN, now: NOW, fetcher });
    expect(first).toMatchObject({ status: "woke", event: "assignment.new", items: 2 });
    expect(bodies[0]).toContain("Assignment 1 (new)");
    expect(bodies[0]).toContain("Quiz 3 (due date: now 2026-10-02T13:59:00.000Z)");
    expect(bodies[0]).not.toContain("Welcome");
    expect(bodies[0]).toMatch(/changes\(\{cursor:\d+\}\)/);
    expect(bodies[0]).toContain("never do it from this run");
    expect((await wakeForAssignments({ db, adminToken: ADMIN, now: NOW, fetcher })).status).toBe("nothing");
    expect(bodies).toHaveLength(1);
  });

  it("stays quiet about a source's first import", async () => {
    const db = await createTestDb();
    await new AgentHooks(db, ADMIN, () => NOW).add("routine", { name: "Claude", url: ROUTINE, token: TOKEN });
    const { fetcher, bodies } = recorder();
    await wakeForAssignments({ db, adminToken: ADMIN, now: NOW, fetcher });
    await change(db, "item.added", "assessment", "Task 1.1P", null, "campus-ontrack");
    const outcome = await wakeForAssignments({ db, adminToken: ADMIN, now: NOW, fetcher, importedSources: new Set(["campus-ontrack"]) });
    expect(outcome.status).toBe("nothing");
    expect(bodies).toHaveLength(0);
  });

  it("gives a webhook the changes and where to start", () => {
    const payload = webhookPayload({ type: "assignment.changed", assignments: { since: 41, items: [{ change: "spec", title: "A1", course: "FIT2004", url: null }] }, mcpUrl: "https://u.example/mcp", panelUrl: "https://u.example" }, "msg_1", NOW);
    expect(payload.type).toBe("assignment.changed");
    expect(payload.data).toMatchObject({ assignments: { since: 41 }, next: { tool: "changes", arguments: { cursor: 41 } } });
  });
});
