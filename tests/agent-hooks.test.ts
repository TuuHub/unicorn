import { describe, expect, it, vi } from "vitest";
import { AgentHooks, handleAgentHooksPost, HookError, signWebhook, validateRoutine, validateWebhook, wakeText, type HookOutcome, type HookSummary, type WakeEvent } from "../src/agent-hooks";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2026-09-26T10:00:00.000Z");
const ADMIN = "admin-token-admin-token-0001";
const ROUTINE = "https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJKLMNOPQRSTUVW/fire";
const TOKEN = "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz";

type Call = { url: string; init: RequestInit };

function fakeFetch(responses: Array<Response | Error>) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift() ?? new Response("{}", { status: 200 });
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

/** An assessment that appeared, as src/pass/wake.ts reports it. */
const NEW_ASSESSMENT: WakeEvent = {
  type: "assignment.new",
  assignments: { since: 41, items: [{ change: "new", title: "Assignment 2", course: "FIT2004", url: null }] },
  mcpUrl: "https://u.example/mcp",
  panelUrl: "https://u.example",
};

type Body = { ok: boolean; hooks: HookSummary[]; secret: string | null; outcome: HookOutcome; error?: string };
const read = async (response: Response | Promise<Response>) => (await (await response).json()) as Body;

const headers = (call: Call) => call.init.headers as Record<string, string>;
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

describe("agent hooks: validation and signing (ADR-0063)", () => {
  it("takes a routine's fire URL or just its id, and a token", () => {
    expect(validateRoutine({ url: ROUTINE, token: TOKEN })).toEqual({ url: ROUTINE, token: TOKEN });
    expect(validateRoutine({ url: " trig_01ABCDEFGHJKLMNOPQRSTUVW ", token: TOKEN }).url).toBe(ROUTINE);
    expect(() => validateRoutine({ url: "https://evil.example/v1/claude_code/routines/trig_01ABCDEFGH/fire", token: TOKEN })).toThrow(HookError);
    expect(() => validateRoutine({ url: ROUTINE, token: "short" })).toThrow(HookError);
  });

  it("takes only public https webhooks, with credentials kept out of the URL", () => {
    expect(validateWebhook({ url: "https://hooks.example.com/unicorn", authorization: "Bearer x" })).toEqual({ url: "https://hooks.example.com/unicorn", authorization: "Bearer x" });
    expect(() => validateWebhook({ url: "http://hooks.example.com/" })).toThrow(HookError);
    expect(() => validateWebhook({ url: "https://user:pw@hooks.example.com/" })).toThrow(HookError);
    expect(() => validateWebhook({ url: "https://127.0.0.1/" })).toThrow(HookError);
    expect(() => validateWebhook({ url: "https://hooks.example.com/", authorization: "a\nb" })).toThrow(HookError);
  });

  it("signs the Standard Webhooks way", async () => {
    // The example from the Standard Webhooks spec.
    const signature = await signWebhook("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}');
    expect(signature).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });
});

describe("agent hooks: store and firing", () => {
  it("keeps the token encrypted and never lists it", async () => {
    const db = await createTestDb();
    const hooks = new AgentHooks(db, ADMIN, () => NOW);
    const { hook, secret } = await hooks.add("routine", { url: ROUTINE, token: TOKEN });
    expect(secret).toBeNull();
    expect(hook).toMatchObject({ kind: "routine", name: "Claude Code routine", hint: "trig_01ABCDEFGHJKLMNOPQRSTUVW", enabled: true });
    const raw = JSON.stringify(await db.prepare("SELECT * FROM agent_hooks").all());
    expect(raw).not.toContain(TOKEN);
    expect(raw).not.toContain("trig_01ABCDEFGHJKLMNOPQRSTUVW/fire");
    expect(JSON.stringify(await hooks.list())).not.toContain(TOKEN);
    // A different ADMIN_TOKEN can't read it: the panel asks for it again.
    expect((await new AgentHooks(db, "another-admin-token-0000000").list())[0]).toMatchObject({ invalid: true });
  });

  it("fires a routine once with its token, what changed and where to read it, and keeps the run's link", async () => {
    const db = await createTestDb();
    const hooks = new AgentHooks(db, ADMIN, () => NOW);
    await hooks.add("routine", { url: ROUTINE, token: TOKEN, name: "Claude" });
    const { calls, fetcher } = fakeFetch([
      Response.json({ type: "routine_fire", claude_code_session_id: "session_01", claude_code_session_url: "https://claude.ai/code/session_01" }),
    ]);
    const [outcome] = await hooks.fire(NEW_ASSESSMENT, { fetcher });
    expect(outcome).toMatchObject({ ok: true, link: "https://claude.ai/code/session_01" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(ROUTINE);
    expect(headers(calls[0])).toMatchObject({ authorization: `Bearer ${TOKEN}`, "anthropic-version": "2023-06-01", "anthropic-beta": "experimental-cc-routine-2026-04-01" });
    const text = JSON.parse(String(calls[0].init.body)).text as string;
    expect(text).toContain("FIT2004: Assignment 2 (new)");
    expect(text).toContain("changes({cursor:41})");
    expect(text).toContain("https://u.example/mcp");
    expect((await hooks.list())[0]).toMatchObject({ lastOk: true, lastLink: "https://claude.ai/code/session_01" });
  });

  it("never retries a routine (each fire is a new session) and says why it failed", async () => {
    const db = await createTestDb();
    const hooks = new AgentHooks(db, ADMIN, () => NOW);
    await hooks.add("routine", { url: ROUTINE, token: TOKEN });
    const { calls, fetcher } = fakeFetch([Response.json({ type: "error", error: { type: "authentication_error", message: "bad" } }, { status: 401 })]);
    const [outcome] = await hooks.fire({ type: "test", mcpUrl: null, panelUrl: null }, { fetcher });
    expect(calls).toHaveLength(1);
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toMatch(/token/);
    expect(outcome.text).not.toContain(TOKEN);
  });

  it("signs a webhook, retries a server error with the same id, and stops on a client error", async () => {
    const db = await createTestDb();
    const hooks = new AgentHooks(db, ADMIN, () => NOW);
    const { secret } = await hooks.add("webhook", { url: "https://hooks.example.com/unicorn", authorization: "Bearer abc" });
    expect(secret).toMatch(/^whsec_/);
    const { calls, fetcher } = fakeFetch([new Response("down", { status: 502 }), Response.json({ link: "https://agent.example/run/7" })]);
    const sleep = vi.fn().mockResolvedValue(undefined);
    const [outcome] = await hooks.fire(NEW_ASSESSMENT, { fetcher, sleep });
    expect(outcome).toMatchObject({ ok: true, link: "https://agent.example/run/7" });
    expect(calls).toHaveLength(2);
    expect(headers(calls[0])["webhook-id"]).toBe(headers(calls[1])["webhook-id"]);
    const sent = calls[1];
    const h = headers(sent);
    expect(h.authorization).toBe("Bearer abc");
    expect(h["webhook-signature"]).toBe(await signWebhook(secret!, h["webhook-id"], Number(h["webhook-timestamp"]), String(sent.init.body)));
    const payload = JSON.parse(String(sent.init.body));
    expect(payload).toMatchObject({ type: "assignment.new", data: { assignments: NEW_ASSESSMENT.assignments, mcpUrl: "https://u.example/mcp" } });

    const refused = fakeFetch([new Response("no", { status: 410 })]);
    const [gone] = await hooks.fire({ type: "test", mcpUrl: null, panelUrl: null }, { fetcher: refused.fetcher, sleep });
    expect(refused.calls).toHaveLength(1);
    expect(gone).toMatchObject({ ok: false, text: "It answered 410." });
  });

  it("only calls hooks that are on", async () => {
    const db = await createTestDb();
    const hooks = new AgentHooks(db, ADMIN, () => NOW);
    const { hook } = await hooks.add("routine", { url: ROUTINE, token: TOKEN });
    await hooks.setEnabled(hook.id, false);
    const { calls, fetcher } = fakeFetch([]);
    expect(await hooks.fire({ type: "test", mcpUrl: null, panelUrl: null }, { fetcher })).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("starts one run for an assessment, with the first hook that still works", async () => {
    const db = await createTestDb();
    await new AgentHooks(db, "another-admin-token-0000000", () => NOW).add("routine", { url: ROUTINE, token: TOKEN });
    const hooks = new AgentHooks(db, ADMIN, () => NOW);
    await hooks.add("webhook", { url: "https://hooks.example.com/a" });
    await hooks.add("webhook", { url: "https://hooks.example.com/b" });
    const { calls, fetcher } = fakeFetch([]);
    expect(await hooks.fire(NEW_ASSESSMENT, { first: true, fetcher })).toHaveLength(1);
    expect(calls.map((call) => call.url)).toEqual(["https://hooks.example.com/a"]);
  });

  it("is set up from the panel, and a webhook's signing secret is shown once", async () => {
    const db = await createTestDb();
    const hooks = new AgentHooks(db, ADMIN, () => NOW);
    const added = await read(handleAgentHooksPost(hooks, form({ action: "add", kind: "webhook", url: "https://hooks.example.com/x", name: "n8n" }), { mcpUrl: null, panelUrl: null }));
    expect(added).toMatchObject({ ok: true, hooks: [{ name: "n8n", hint: "hooks.example.com" }] });
    expect(added.secret).toMatch(/^whsec_/);
    const bad = await handleAgentHooksPost(hooks, form({ action: "add", kind: "routine", url: "nope", token: TOKEN }), { mcpUrl: null, panelUrl: null });
    expect(bad.status).toBe(400);
    const { fetcher } = fakeFetch([new Response(null, { status: 204 })]);
    const tested = await read(handleAgentHooksPost(hooks, form({ action: "test", id: added.hooks[0].id }), { mcpUrl: null, panelUrl: null, fetcher }));
    expect(tested).toMatchObject({ ok: true, outcome: { ok: true } });
    const removed = await read(handleAgentHooksPost(hooks, form({ action: "remove", id: added.hooks[0].id }), { mcpUrl: null, panelUrl: null }));
    expect(removed.hooks).toEqual([]);
  });

  it("tells a test run there is nothing to do", () => {
    expect(wakeText({ type: "test", mcpUrl: null, panelUrl: null })).toMatch(/Nothing to do/);
  });
});
