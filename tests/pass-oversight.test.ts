import { describe, expect, it } from "vitest";
import { MePage } from "../src/me";
import { AgentLog, loadPolicies, modeFor, parsePolicies, savePolicies } from "../src/pass/agent-log";
import { handlePassRequest, type PassDeps } from "../src/pass/server";
import { handleAgentApi, handleAgentDecide, handleAgentRules } from "../src/panel-agent";
import { D1SourceCredentialStore } from "../src/sources";
import { mcpBody, RESULT_META } from "./support/pass-rpc";
import { createTestDb } from "./support/sqlite-d1";

const ORIGIN = "https://unicorn.example";
const ADMIN = "admin-secret-admin-secret-0000";

function deps(db: D1Database, overrides: Partial<PassDeps> = {}): PassDeps {
  return {
    db,
    env: { ED_API_TOKEN: "ed-token" },
    credentials: new D1SourceCredentialStore(db, ADMIN),
    origin: ORIGIN,
    timeZone: "Australia/Melbourne",
    disabledSources: [],
    configuredSources: ["ed"],
    caller: { actor: "Claude", via: "oauth" },
    ...overrides,
  };
}

async function call(d: PassDeps, name: string, args: Record<string, unknown>) {
  const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
  const request = new Request(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify(body),
  });
  const response = await handlePassRequest(request, body, d);
  return ((await mcpBody(response)) as { result: Record<string, any> }).result;
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const REPLY = { action: "reply", path: "/ed/threads/555", fields: { body: "Is the deadline moved?" } };
const ASK = { action: "post", path: "/FIT2004/ed", fields: { title: "A2", body: "Is the deadline moved?", type: "question" } };

describe("the student's rules for their agent", () => {
  it("lets the most specific rule win, and the stricter one among equals", () => {
    const policies = parsePolicies({
      defaults: { submit: "approve" },
      rules: [
        { action: "post", source: "ed", unit: null, mode: "approve" },
        { action: "post", source: null, unit: "fit2004", mode: "allow" },
        { action: "post", source: "ed", unit: "FIT2004", mode: "block" },
        { action: "reply", source: null, unit: "FIT2099", mode: "allow" },
        { action: "reply", source: "ed", unit: "FIT2099", mode: "approve" },
        { action: "nope", source: null, unit: null, mode: "block" },
      ],
    });
    expect(policies.rules).toHaveLength(5);
    expect(modeFor(policies, "submit", "moodle", null)).toBe("approve");
    expect(modeFor(policies, "post", "ed", "FIT1008")).toBe("approve");
    expect(modeFor(policies, "post", "ed", "FIT2004")).toBe("block");
    expect(modeFor(policies, "reply", "ed", "FIT2099")).toBe("approve");
    expect(modeFor(policies, "comment", "ontrack", "FIT2099")).toBe("allow");
  });

  it("refuses a blocked action and logs it", async () => {
    const db = await createTestDb();
    await savePolicies(db, parsePolicies({ defaults: { reply: "block" } }));
    const result = await call(deps(db), "act", REPLY);
    expect(result._meta[RESULT_META].error.code).toBe("BLOCKED_BY_STUDENT");
    const [entry] = await new AgentLog(db).list();
    expect(entry).toMatchObject({ kind: "act", action: "reply", source: "ed", status: "blocked", actor: "Claude" });
  });

  it("holds an action that needs approval, and runs it only when the student approves", async () => {
    const db = await createTestDb();
    await savePolicies(db, parsePolicies({ defaults: { post: "approve" } }));
    const held = await call(deps(db), "act", ASK);
    expect(held._meta[RESULT_META]).toMatchObject({ held: true, action: "post", source: "ed" });

    const log = new AgentLog(db);
    const pending = await log.pending();
    expect(pending).toHaveLength(1);
    expect(pending[0].args).toMatchObject({ body: "Is the deadline moved?" });

    const runs: Array<Record<string, unknown>> = [];
    const panel = { db, adminToken: ADMIN, runPassAction: async (payload: Record<string, unknown>) => (runs.push(payload), { content: [{ type: "text" as const, text: "Posted: https://edstem.org/x" }] }) };
    const first = await (await handleAgentDecide(panel, form({ id: pending[0].id, decision: "approve" }))).json();
    expect(first).toMatchObject({ ok: true, status: "approved" });
    expect(runs).toEqual([{ source: "ed", op: "create_thread", args: { ...ASK.fields, courseId: "FIT2004" } }]);
    // A second click can't send it twice.
    const second = await handleAgentDecide(panel, form({ id: pending[0].id, decision: "approve" }));
    expect(second.status).toBe(409);
    expect(runs).toHaveLength(1);

    const api = (await (await handleAgentApi(panel, new URL(`${ORIGIN}/panel/api/agent?kind=act`))).json()) as any;
    expect(api.pending).toHaveLength(0);
    const decided = api.entries.find((entry: { id: string }) => entry.id === pending[0].id);
    expect(decided).toMatchObject({ status: "approved", resultText: "Posted: https://edstem.org/x" });
  });

  it("rejects without running", async () => {
    const db = await createTestDb();
    const log = new AgentLog(db);
    const id = await log.record({ kind: "act", tool: "act", action: "post", path: "/FIT2004/ed", source: "ed", unit: "FIT2004", args: { title: "Hi" }, status: "pending", resultText: null, actor: "Claude", via: null, payload: { source: "ed", op: "create_thread", args: {} } });
    let ran = false;
    const panel = { db, adminToken: ADMIN, runPassAction: async () => ((ran = true), { content: [] }) };
    expect(await (await handleAgentDecide(panel, form({ id, decision: "reject" }))).json()).toMatchObject({ ok: true, status: "rejected" });
    expect(ran).toBe(false);
    expect((await log.list())[0].status).toBe("rejected");
  });

  it("saves rules from the panel, cleaned on the way in", async () => {
    const db = await createTestDb();
    const res = await handleAgentRules({ db, adminToken: ADMIN }, form({ policies: JSON.stringify({ defaults: { submit: "block", post: "sometimes" }, rules: [{ action: "post", source: "web", unit: "fit2004", mode: "approve" }] }) }));
    expect(((await res.json()) as any).ok).toBe(true);
    const saved = await loadPolicies(db);
    expect(saved.defaults.submit).toBe("block");
    expect(saved.defaults.post).toBe("approve"); // unknown words fall back to the default
    expect(saved.rules).toEqual([{ action: "post", source: null, unit: "FIT2004", mode: "approve" }]);
  });

  it("logs reads with where they went, and keeps file bytes out of the log", async () => {
    const db = await createTestDb();
    await call(deps(db), "fetch", { path: "/FIT2004/ontrack" });
    await call(deps(db, { configuredSources: ["moodle"] }), "act", { action: "submit", path: "/moodle/items/42", fields: { attachments: [{ name: "a.pdf", content_base64: "QUJD" }] } });
    const entries = await new AgentLog(db).list();
    const read = entries.find((entry) => entry.kind === "read")!;
    expect(read).toMatchObject({ tool: "fetch", path: "/FIT2004/ontrack", unit: "FIT2004", source: "ontrack", status: "error" });
    const submit = entries.find((entry) => entry.kind === "act")!;
    expect(JSON.stringify(submit.args)).not.toContain("QUJD");
    expect(submit.args).toMatchObject({ attachments: [{ name: "a.pdf", bytes: 3 }] });
  });
});

describe("the student's own page, /me", () => {
  it("is on the front page, takes what the agent adds, and says what a replaced section said before", async () => {
    const db = await createTestDb();
    const d = deps(db, { now: () => new Date("2026-12-16T01:00:00Z") });
    expect((await call(d, "fetch", { path: "/" })).content[0].text).toContain("## The student's own page (/me)");

    const plan = { section: "This week", text: "- [ ] FIT2004 A2 tests" };
    const draft = await call(d, "act", { action: "post", path: "/me", fields: plan, preview: true });
    expect(draft._meta[RESULT_META]).toMatchObject({ preview: true, path: "/me" });
    expect(await new MePage(db).current()).toMatchObject({ id: 0, content: "" });

    const written = await call(d, "act", { action: "post", path: "/me", fields: plan });
    expect(written._meta[RESULT_META].written).toBe(true);
    const page = (await call(d, "fetch", { path: "/me" })).content[0].text as string;
    expect(page).toContain("## This week\n\n- [ ] FIT2004 A2 tests");
    expect(page).toContain("by Claude");
    expect((await call(d, "fetch", { path: "/" })).content[0].text).toContain("- [ ] FIT2004 A2 tests");

    const replaced = await call(d, "act", { action: "edit", path: "/me", fields: { section: "This week", text: "- [ ] Rest" } });
    expect(replaced.content[0].text).toContain("It said before:\n- [ ] FIT2004 A2 tests");
  });

  it("names its sections when one is wrong, and its actions when one doesn't fit", async () => {
    const d = deps(await createTestDb());
    const section = await call(d, "act", { action: "post", path: "/me", fields: { section: "Secrets", text: "x" } });
    expect(section.isError).toBe(true);
    expect(section.content[0].text).toContain("Preferences, Goals, Teammates, This week, Notes");
    const action = await call(d, "act", { action: "submit", path: "/me", fields: {} });
    expect(action.isError).toBe(true);
    expect(action.content[0].text).toContain("post — Add to a section");
  });

  it("is not held or blocked by the rules for the sites", async () => {
    const db = await createTestDb();
    await savePolicies(db, parsePolicies({ defaults: { post: "block" } }));
    const result = await call(deps(db), "act", { action: "post", path: "/me", fields: { section: "Notes", text: "hi" } });
    expect(result._meta[RESULT_META].written).toBe(true);
  });
});
