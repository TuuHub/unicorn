import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { EdClient } from "edstem-cli/core";
import type { MoodleGateway } from "moodle-cli/core";
import type { OnTrackService } from "ontrack/core";
import { describe, expect, it } from "vitest";
import { AgentLog, parsePolicies, savePolicies } from "../src/pass/agent-log";
import { handlePassRequest, type PassDeps } from "../src/pass/server";
import { handleAgentDecide } from "../src/panel-agent";
import { D1SourceCredentialStore } from "../src/sources";
import { RESULT_META } from "./support/pass-rpc";
import { createTestDb } from "./support/sqlite-d1";

const ORIGIN = "https://unicorn.example";
const ADMIN = "admin-secret-admin-secret-0000";
const PANEL = `${ORIGIN}/panel/agent/`;

type Reply = "accept" | "decline" | "cancel";

/** The pass over made-up sites that write down what was sent, and an app that can ask the student. */
async function setup() {
  const db = await createTestDb();
  const sent: Array<Record<string, unknown>> = [];
  const thread = { id: 555, number: 12, title: "A2 deadline", type: "question", category: "Assessments", courseId: 70, userId: 1, answers: [], comments: [], metrics: {}, createdAt: "", updatedAt: "", subcategory: "", document: "", author: null };
  const comment = (body: unknown) => ({ id: 9001, userId: 1, document: String(body), createdAt: "", content: "", comments: [], author: null });
  const ed = async () =>
    ({
      fetchUser: async () => ({ user: {}, courses: [{ id: 70, code: "FIT2004 S1 2027", name: "Algorithms", status: "active" }] }),
      fetchThread: async () => thread,
      createThreadReply: async (id: number, input: Record<string, unknown>) => (sent.push({ site: "ed", thread: id, private: input.private }), comment("ok")),
    }) as unknown as EdClient;
  const ontrack = async () =>
    ({
      resolveProject: async () => 11,
      prepareChatSend: async (_project: number, task: string, message: string) => ({ task, message }),
      chatSend: async (plan: { task: string; message: string }) => (sent.push({ site: "ontrack", ...plan }), { id: 1 }),
    }) as unknown as OnTrackService;
  const moodle = async () =>
    ({
      getActivity: async ({ activityId }: { activityId: number }) => ({ id: activityId, name: "Assignment 1", type: "assign", course_id: 7, due_at: 1_803_819_300 }),
      listCourses: async () => [{ id: 7, shortname: "FIT1008_S1_2027", fullname: "Intro" }],
      getCurrentUser: async () => ({ id: 1, timezone: "Australia/Melbourne" }),
      getUser: async () => ({ id: 1, timezone: "Australia/Melbourne" }),
      submitAssignment: async (request: { dryRun: boolean; final: boolean; text?: string }) => {
        if (!request.dryRun) sent.push({ site: "moodle", final: request.final, text: request.text });
        return {
          id: 42,
          name: "Assignment 1",
          action: request.dryRun ? "planned" : request.final ? "submitted" : "saved",
          due: "Fri 26 Mar 2027, 23:55",
          statement: "This is my own work.",
          checked_at: "2027-03-02T01:00:00Z",
        };
      },
    }) as unknown as MoodleGateway;
  const deps: PassDeps = {
    db,
    env: {},
    credentials: new D1SourceCredentialStore(db, ADMIN),
    origin: ORIGIN,
    timeZone: "Australia/Melbourne",
    disabledSources: [],
    configuredSources: ["moodle", "ed", "ontrack"],
    caller: { actor: "Claude", via: "oauth" },
    contexts: { ed, ontrack, moodle },
    now: () => new Date("2027-03-02T01:00:00Z"),
  };
  const questions: string[] = [];
  /** One act, from an app that shows the student questions (`reply`) or from one that can't. */
  const act = async (args: Record<string, unknown>, reply?: Reply | (() => Promise<Reply>), as: PassDeps = deps) => {
    const client = new Client({ name: "test", version: "1.0.0" }, { capabilities: reply ? { elicitation: {} } : {}, versionNegotiation: { mode: { pin: "2026-07-28" } } });
    if (reply) {
      client.setRequestHandler("elicitation/create", async (request) => {
        questions.push(String(request.params.message));
        const action = typeof reply === "function" ? await reply() : reply;
        return action === "accept" ? { action, content: {} } : { action };
      });
    }
    const fetcher = async (input: string | URL | Request, init?: RequestInit) => handlePassRequest(new Request(input as string, init), undefined, as);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), { fetch: fetcher as typeof fetch }));
    const result = await client.callTool({ name: "act", arguments: args });
    await client.close();
    const text = (result.content as Array<{ text?: string }>).map((entry) => entry.text ?? "").join("\n");
    return { text, isError: Boolean(result.isError), meta: (result._meta?.[RESULT_META] ?? {}) as Record<string, any> };
  };
  const log = new AgentLog(db, deps.now);
  const rules = (input: unknown) => savePolicies(db, parsePolicies(input));
  const decide = async (id: string, decision: "approve" | "reject") => {
    const form = new FormData();
    form.set("id", id);
    form.set("decision", decision);
    return handleAgentDecide({ db, adminToken: ADMIN, now: deps.now, runPassAction: async (payload) => (sent.push({ site: "panel", ...payload }), { content: [{ type: "text", text: "Posted." }] }) }, form);
  };
  return { deps, sent, questions, act, log, rules, decide };
}

const REPLY = { action: "reply", path: "/ed/threads/555", fields: { body: "Is it still Friday?" } };

describe("asking the student in the conversation", () => {
  it("asks in words the student knows, and sends once they say yes", async () => {
    const t = await setup();
    const result = await t.act(REPLY, "accept");
    expect(t.questions).toEqual(['Reply to "A2 deadline" on Ed (FIT2004). Everyone in the unit can read it with your name on it.\nText: "Is it still Friday?"']);
    expect(t.sent).toEqual([{ site: "ed", thread: 555, private: false }]);
    expect(result.isError).toBe(false);
    expect(result.text).toContain("The student said yes, and it was sent.");
    // One line in the student's log for the whole thing, with what came back.
    const acts = (await t.log.list()).filter((entry) => entry.kind === "act");
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({ status: "approved", unit: "FIT2004", actor: "Claude" });
    expect(acts[0]!.resultText).toContain("9001");
  });

  it("keeps the same terms for the panel, without the words and files it shows in full", async () => {
    const t = await setup();
    await t.act({ action: "submit", path: "/moodle/items/42", fields: { text: "word ".repeat(2_000), final: true, accept_statement: true } }, "cancel");
    const [waiting] = await t.log.pending();
    expect(waiting!.resultText).toBe('Hand in "Assignment 1" on Moodle (FIT1008), for marking. You may not be able to change it afterwards.\nDue Fri 26 Mar 2027, 23:55.\nYou declare: "This is my own work."');
    expect(waiting!.args!.text).toBe("word ".repeat(2_000));
  });

  it("names the other settings in words, not as field names", async () => {
    const t = await setup();
    await t.act({ action: "post", path: "/FIT2004/ed", fields: { type: "question", title: "Empty input?", body: "Can it be empty?", category: "Assessments" } }, "decline");
    expect(t.questions[0]).toContain("\nType: question.\nCategory: Assessments.\n");
  });

  it("sends nothing when the student says no", async () => {
    const t = await setup();
    const result = await t.act(REPLY, "decline");
    expect(result.text).toContain("The student said no. Nothing was sent.");
    expect(t.sent).toEqual([]);
    expect(await t.log.pending()).toEqual([]);
    expect((await t.log.list())[0]!.status).toBe("rejected");
  });

  it("leaves it on the panel when nobody answers", async () => {
    const t = await setup();
    const result = await t.act(REPLY, "cancel");
    expect(result.text).toContain("The student didn't answer. Nothing was sent.");
    expect(result.text).toContain(PANEL);
    expect(t.sent).toEqual([]);
    expect(await t.log.pending()).toHaveLength(1);
  });

  it("sends once when the student said yes on the panel while the question was open", async () => {
    const t = await setup();
    const result = await t.act(REPLY, async () => {
      const [pending] = await t.log.pending();
      expect((await t.decide(pending!.id, "approve")).status).toBe(200);
      return "accept";
    });
    expect(t.sent).toEqual([{ site: "panel", source: "ed", op: "reply_thread", args: { body: "Is it still Friday?", threadId: 555 } }]);
    expect(result.text).toContain("already decided this on the panel");
    expect(result.text).toContain("the student said yes, and it was sent. Posted.");
  });

  it("puts declarations and settings before a long text, so a cut can't hide them", async () => {
    const t = await setup();
    await t.act({ action: "submit", path: "/moodle/items/42", fields: { text: "word ".repeat(2_000), final: true, accept_statement: true } }, "decline");
    const [question] = t.questions;
    expect(question!.length).toBeLessThanOrEqual(4_000);
    expect(question).toContain('Hand in "Assignment 1" on Moodle (FIT1008), for marking.');
    expect(question).toContain("Due Fri 26 Mar 2027, 23:55.");
    expect(question!.indexOf('You declare: "This is my own work."')).toBeLessThan(question!.indexOf("Text:"));
    expect(question).toContain("(10000 characters in all; the rest is on your panel)");
  });
});

describe("where nobody can be asked", () => {
  it("keeps it for the panel, once, and tells the agent what the student decided", async () => {
    const t = await setup();
    const first = await t.act(REPLY);
    expect(first.meta).toMatchObject({ held: true, source: "ed", unit: "FIT2004" });
    expect(first.text).toContain(PANEL);
    await t.act(REPLY);
    const pending = await t.log.pending();
    expect(pending).toHaveLength(1);
    expect(t.sent).toEqual([]);

    const changes = async () => {
      const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "changes", arguments: {} } };
      const request = new Request(`${ORIGIN}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" }, body: JSON.stringify(body) });
      return (await handlePassRequest(request, body, t.deps)).text();
    };
    expect(await changes()).toContain("reply /ed/threads/555: still waiting for the student's yes.");
    await t.decide(pending[0]!.id, "reject");
    expect(await changes()).toContain("reply /ed/threads/555: the student said no. Nothing was sent.");
  });

  it("ignores a yes from another agent, or for another action", async () => {
    const t = await setup();
    await t.act(REPLY);
    const [pending] = await t.log.pending();
    const answer = async (args: Record<string, unknown>, actor: string) => {
      const envelope = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "x", version: "1" }, "io.modelcontextprotocol/clientCapabilities": { elicitation: {} } };
      const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "act", arguments: args, inputResponses: { approve: { action: "accept", content: {} } }, requestState: pending!.id, _meta: envelope } };
      const request = new Request(`${ORIGIN}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "act" },
        body: JSON.stringify(body),
      });
      return (await handlePassRequest(request, undefined, { ...t.deps, caller: { actor, via: "oauth" } })).text();
    };
    expect(await answer(REPLY, "Another app")).toContain("no longer open");
    expect(await answer({ ...REPLY, path: "/ed/threads/556" }, "Claude")).toContain("no longer open");
    expect(t.sent).toEqual([]);
    expect(await answer(REPLY, "Claude")).toContain("The student said yes");
    expect(t.sent).toHaveLength(1);
  });
});

describe("the student's rules decide who is asked", () => {
  it("does the small things at once", async () => {
    const t = await setup();
    const result = await t.act({ action: "comment", path: "/FIT2004/ontrack/5.1P", fields: { message: "Thanks, fixed." } }, "decline");
    expect(result.isError).toBe(false);
    expect(t.questions).toEqual([]);
    expect(t.sent).toEqual([{ site: "ontrack", task: "5.1P", message: "Thanks, fixed." }]);
    expect((await t.log.list())[0]).toMatchObject({ kind: "act", status: "ok", unit: "FIT2004" });
  });

  it("saves a Moodle draft without asking, and asks before it goes to marking", async () => {
    const t = await setup();
    await t.act({ action: "submit", path: "/moodle/items/42", fields: { text: "My essay" } });
    expect(t.sent).toEqual([{ site: "moodle", final: false, text: "My essay" }]);
    const final = await t.act({ action: "submit", path: "/moodle/items/42", fields: { text: "My essay", final: true } });
    expect(final.meta.held).toBe(true);
    expect(t.sent).toHaveLength(1);
  });

  it("holds a rule for one unit against a thread that only has an id", async () => {
    const t = await setup();
    await t.rules({ defaults: { reply: "allow" }, rules: [{ action: "reply", source: null, unit: "FIT2004", mode: "block" }] });
    const result = await t.act(REPLY, "accept");
    expect(result.meta.error).toMatchObject({ code: "BLOCKED_BY_STUDENT", unit: "FIT2004" });
    expect(t.sent).toEqual([]);
  });

  it("sends to the place in the path, whatever the fields say", async () => {
    const t = await setup();
    await t.rules({ defaults: { reply: "allow" } });
    await t.act({ ...REPLY, fields: { body: "Hi", threadId: 777, private: true } });
    expect(t.sent).toEqual([{ site: "ed", thread: 555, private: true }]);
  });

  it("shows what would be sent, and does nothing, with preview", async () => {
    const t = await setup();
    const result = await t.act({ ...REPLY, preview: true }, "accept");
    expect(result.text).toContain("Preview only: nothing was sent.");
    expect(result.text).toContain("the student is asked");
    expect(t.questions).toEqual([]);
    expect(t.sent).toEqual([]);
    expect(await t.log.pending()).toEqual([]);
  });
});
