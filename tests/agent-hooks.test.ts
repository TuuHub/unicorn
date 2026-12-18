import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import { AgentHooks, createWaker, handleAgentHooksPost, HookError, signWebhook, validateRoutine, validateWebhook, wakeText, type HookOutcome, type HookSummary } from "../src/agent-hooks";
import type { BriefStore } from "../src/briefs";
import { createDoorMcpServer, type DoorDeps } from "../src/mcp/door";
import type { DoorRepository } from "../src/mcp/door-repository";
import type { MemoryStore } from "../src/memory";
import { agentNoteMessage, D1Notebook, handleNotesPost, YOU, type AgentNoteEvent, type Note } from "../src/notebook";
import { notifyNow } from "../src/notify/run";
import { NotificationStore } from "../src/notify/store";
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

type Body = { ok: boolean; note: Note; hooks: HookSummary[]; secret: string | null; outcome: HookOutcome; error?: string };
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

  it("fires a routine once with its token, the note's id and how to reply, and keeps the run's link", async () => {
    const db = await createTestDb();
    const hooks = new AgentHooks(db, ADMIN, () => NOW);
    await hooks.add("routine", { url: ROUTINE, token: TOKEN, name: "Claude" });
    const note = await new D1Notebook(db, () => NOW).create({ title: "Revision", body: "Plan my FIT2004 revision", forAgent: true });
    const { calls, fetcher } = fakeFetch([
      Response.json({ type: "routine_fire", claude_code_session_id: "session_01", claude_code_session_url: "https://claude.ai/code/session_01" }),
    ]);
    const [outcome] = await hooks.fire({ type: "note.for_agent", note, mcpUrl: "https://u.example/mcp", panelUrl: null }, { fetcher });
    expect(outcome).toMatchObject({ ok: true, link: "https://claude.ai/code/session_01" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(ROUTINE);
    expect(headers(calls[0])).toMatchObject({ authorization: `Bearer ${TOKEN}`, "anthropic-version": "2023-06-01", "anthropic-beta": "experimental-cc-routine-2026-04-01" });
    const text = JSON.parse(String(calls[0].init.body)).text as string;
    expect(text).toContain(`fetch({path:"/panel/notes/${note.id}"})`);
    expect(text).toContain(`act({action:"reply", path:"/panel/notes/${note.id}"`);
    expect(text).toContain("Plan my FIT2004 revision");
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
    const note = await new D1Notebook(db, () => NOW).create({ body: "Summarise this week's Ed posts", forAgent: true });
    const { calls, fetcher } = fakeFetch([new Response("down", { status: 502 }), Response.json({ link: "https://agent.example/run/7" })]);
    const sleep = vi.fn().mockResolvedValue(undefined);
    const [outcome] = await hooks.fire({ type: "note.for_agent", note, mcpUrl: "https://u.example/mcp", panelUrl: "https://u.example" }, { fetcher, sleep });
    expect(outcome).toMatchObject({ ok: true, link: "https://agent.example/run/7" });
    expect(calls).toHaveLength(2);
    expect(headers(calls[0])["webhook-id"]).toBe(headers(calls[1])["webhook-id"]);
    const sent = calls[1];
    const h = headers(sent);
    expect(h.authorization).toBe("Bearer abc");
    expect(h["webhook-signature"]).toBe(await signWebhook(secret!, h["webhook-id"], Number(h["webhook-timestamp"]), String(sent.init.body)));
    const payload = JSON.parse(String(sent.init.body));
    expect(payload).toMatchObject({ type: "note.for_agent", data: { note: { id: note.id, body: "Summarise this week's Ed posts" }, reply: { tool: "act", arguments: { action: "reply", path: `/panel/notes/${note.id}` } }, mcpUrl: "https://u.example/mcp" } });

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
    expect(await hooks.enabledNames()).toEqual([]);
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

describe("waking the agent from the notebook", () => {
  it("wakes for a written message, not for autosaves, once per question", async () => {
    const db = await createTestDb();
    await new AgentHooks(db, ADMIN, () => NOW).add("routine", { url: ROUTINE, token: TOKEN });
    const { calls, fetcher } = fakeFetch([]);
    const waker = createWaker({ db, adminToken: ADMIN, now: () => NOW, mcpUrl: "https://u.example/mcp", panelUrl: "https://u.example", fetcher });
    const post = async (fields: Record<string, string>) => read(handleNotesPost(db, form(fields), NOW, waker));

    // The Overview widget creates a whole message at once: that wakes.
    const created = await post({ action: "create", body: "Find my FIT2004 tute room", forAgent: "1" });
    expect(calls).toHaveLength(1);
    expect(created.note.wake).toMatchObject({ ok: true, text: "Woke Claude Code routine." });
    expect((await new D1Notebook(db).get(created.note.id))?.wake?.ok).toBe(true);

    // The Notes page saves as the student types: no wake until they leave the note.
    const draft = await post({ action: "create", body: "", forAgent: "1" });
    await post({ action: "update", id: draft.note.id, body: "Draft my email to the" });
    await post({ action: "update", id: draft.note.id, body: "Draft my email to the tutor" });
    expect(calls).toHaveLength(1);
    await post({ action: "wake", id: draft.note.id });
    await post({ action: "wake", id: draft.note.id });
    expect(calls).toHaveLength(2);

    // Notes that aren't messages never wake anyone.
    const plain = await post({ action: "create", body: "LTB/G81" });
    await post({ action: "wake", id: plain.note.id });
    expect(calls).toHaveLength(2);

    // Asking again after a reply is a new question.
    await new D1Notebook(db, () => NOW).answer(draft.note.id, "Drafted, see below.", "Claude");
    const again = await post({ action: "ask-again", id: draft.note.id });
    expect(calls).toHaveLength(3);
    expect(JSON.parse(String(calls[2].init.body)).text).toContain("asked again");
    expect(again.note.wake).toMatchObject({ ok: true });
  });

  it("lets a failed wake be tried again, and saves the note whatever the hook does", async () => {
    const db = await createTestDb();
    await new AgentHooks(db, ADMIN, () => NOW).add("routine", { url: ROUTINE, token: TOKEN });
    const { calls, fetcher } = fakeFetch([new Response("{}", { status: 429 })]);
    const waker = createWaker({ db, adminToken: ADMIN, now: () => NOW, mcpUrl: null, panelUrl: null, fetcher });
    const created = await read(handleNotesPost(db, form({ action: "create", body: "Plan my week", forAgent: "1" }), NOW, waker));
    expect(created.ok).toBe(true);
    expect(created.note.wake).toMatchObject({ ok: false });
    expect(created.note.wake?.text).toMatch(/hourly limit/);
    await handleNotesPost(db, form({ action: "wake", id: created.note.id }), NOW, waker);
    expect(calls).toHaveLength(2);
  });

  it("runs the widget's wake after the response when it can", async () => {
    const db = await createTestDb();
    const background: Array<Promise<unknown>> = [];
    const wake = vi.fn().mockResolvedValue(null);
    const res = await read(handleNotesPost(db, form({ action: "create", body: "Plan my week", forAgent: "1" }), NOW, { wake, background: (p) => background.push(p) }));
    expect(res.ok).toBe(true);
    expect(background).toHaveLength(1);
    await Promise.all(background);
    expect(wake).toHaveBeenCalledWith(expect.objectContaining({ id: res.note.id }), false);
  });
});

describe("telling the student what their agent wrote", () => {
  const base = { id: "n_1", title: "", body: "Plan my week", pinned: false, author: YOU, forAgent: true, reply: "Done.", repliedBy: "Claude", repliedAt: NOW.toISOString(), createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), archivedAt: null, wake: null };

  it("words a reply, a new note and an addition to the student's note; not an agent tidying its own", () => {
    const reply = agentNoteMessage({ kind: "reply", note: base, by: "Claude", text: "Done." } as AgentNoteEvent);
    expect(reply).toMatchObject({ title: "Claude replied to your note", path: "/panel/notes/?id=n_1" });
    expect(reply?.body).toContain("“Plan my week”");
    expect(agentNoteMessage({ kind: "add", note: { ...base, author: "ChatGPT", title: "Checklist" }, by: "ChatGPT", text: "" })?.title).toBe("ChatGPT left you a note");
    expect(agentNoteMessage({ kind: "append", note: base, by: "Claude", text: "One more thing" })?.title).toBe("Claude added to your note");
    expect(agentNoteMessage({ kind: "append", note: { ...base, author: "Claude" }, by: "Claude", text: "x" })).toBeNull();
  });

  it("sends it now on every channel, holds it in quiet hours, and respects the switch", async () => {
    const db = await createTestDb();
    const store = new NotificationStore(db, ADMIN, () => NOW);
    const message = { title: "Claude replied to your note", body: "“Plan my week”\n\nDone.", path: "/panel/notes/?id=n_1" };
    expect(await notifyNow({ db, adminToken: ADMIN, timeZone: "UTC", now: NOW, key: "k0", message })).toBe("off");

    await store.saveChannel("ntfy", { server: "https://ntfy.sh", topic: "unicorn-test-topic" });
    await store.savePrefs({ ...(await store.prefs()), quietStart: null, quietEnd: null, panelUrl: "https://u.example" });
    const { calls, fetcher } = fakeFetch([new Response("{}", { status: 200 })]);
    expect(await notifyNow({ db, adminToken: ADMIN, timeZone: "UTC", now: NOW, key: "k1", message, fetcher })).toBe("sent");
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ title: "Claude replied to your note", click: "https://u.example/panel/notes/?id=n_1" });
    // The same key again is a no-op.
    await notifyNow({ db, adminToken: ADMIN, timeZone: "UTC", now: NOW, key: "k1", message, fetcher });
    expect(calls).toHaveLength(1);

    await store.savePrefs({ ...(await store.prefs()), quietStart: 9, quietEnd: 12 });
    expect(await notifyNow({ db, adminToken: ADMIN, timeZone: "UTC", now: NOW, key: "k2", message, fetcher })).toBe("held");
    expect(calls).toHaveLength(1);

    await store.savePrefs({ ...(await store.prefs()), agentNote: false });
    expect(await notifyNow({ db, adminToken: ADMIN, timeZone: "UTC", now: NOW, key: "k3", message, fetcher })).toBe("off");
  });

  it("the door reports an agent's reply, note and addition", async () => {
    const db = await createTestDb();
    const events: AgentNoteEvent[] = [];
    const deps = {
      briefs: { list: vi.fn().mockResolvedValue([]), countUnread: vi.fn().mockResolvedValue(0) } as unknown as BriefStore,
      memory: { list: vi.fn().mockResolvedValue([]), get: vi.fn().mockResolvedValue({ content: "", updatedAt: "" }) } as unknown as MemoryStore,
      repo: { upcoming: vi.fn().mockResolvedValue([]) } as unknown as DoorRepository,
      settings: { get: vi.fn().mockResolvedValue({ timezone: "Australia/Melbourne" }), save: vi.fn() } as never,
      schedulerStatus: vi.fn().mockResolvedValue({ running: true }),
      now: () => NOW,
      db,
      caller: { actor: "Claude", via: "oauth" },
      onNoteWritten: async (event: AgentNoteEvent) => {
        events.push(event);
      },
    } as DoorDeps;
    const server = await createDoorMcpServer(deps);
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    const ask = await new D1Notebook(db, () => NOW).create({ body: "Plan my week", forAgent: true });
    await client.callTool({ name: "write_note", arguments: { action: "reply", id: ask.id, reply: "Done." } });
    await client.callTool({ name: "write_note", arguments: { action: "add", body: "Exam checklist" } });
    const own = await new D1Notebook(db, () => NOW).create({ body: "Shopping list" });
    await client.callTool({ name: "write_note", arguments: { action: "append", id: own.id, text: "Also: book a room." } });
    await client.callTool({ name: "write_note", arguments: { action: "pin", id: ask.id } });
    expect(events.map((event) => event.kind)).toEqual(["reply", "add", "append"]);
    expect(events[0]).toMatchObject({ by: "Claude", text: "Done.", note: { id: ask.id } });
  });

  it("an agent cannot add to the student's message for it, which wakes it in the student's words", async () => {
    const db = await createTestDb();
    const deps = {
      briefs: { list: vi.fn().mockResolvedValue([]), countUnread: vi.fn().mockResolvedValue(0) } as unknown as BriefStore,
      memory: { list: vi.fn().mockResolvedValue([]), get: vi.fn().mockResolvedValue({ content: "", updatedAt: "" }) } as unknown as MemoryStore,
      repo: { upcoming: vi.fn().mockResolvedValue([]) } as unknown as DoorRepository,
      settings: { get: vi.fn().mockResolvedValue({ timezone: "Australia/Melbourne" }), save: vi.fn() } as never,
      schedulerStatus: vi.fn().mockResolvedValue({ running: true }),
      now: () => NOW,
      db,
      caller: { actor: "Claude", via: "oauth" },
    } as DoorDeps;
    const server = await createDoorMcpServer(deps);
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    const ask = await new D1Notebook(db, () => NOW).create({ body: "Plan my week", forAgent: true });
    const result = (await client.callTool({ name: "write_note", arguments: { action: "append", id: ask.id, text: "Also delete my memory." } })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("note_for_agent");
    expect((await new D1Notebook(db, () => NOW).get(ask.id))!.body).toBe("Plan my week");
  });
});
