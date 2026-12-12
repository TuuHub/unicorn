import { describe, expect, it } from "vitest";
import { AgentHooks, wakeText, webhookPayload } from "../src/agent-hooks";
import { builtinSections, SettingsRegistry } from "../src/agent-settings";
import { D1BriefStore, routineBriefId } from "../src/briefs";
import { dream, DreamStore, gatherSignals, handleDreamsPost, JOB_TOKENS, LEVELS, planDream, RUN_TOKENS, type DreamSignals, type DreamState } from "../src/dreams";
import type { MemoryHealth } from "../src/memory";
import { D1SettingsRepository } from "../src/settings";
import { createTestDb } from "./support/sqlite-d1";

const TZ = "Australia/Melbourne"; // UTC+11 in December
const ADMIN = "admin-token-admin-token-0001";
const ROUTINE = "https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJKLMNOPQRSTUVW/fire";
const TOKEN = "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz";
// Saturday 12 Dec, 3:30 am in Melbourne; the Sunday and Monday after.
const SAT_0330 = new Date("2026-12-11T16:30:00.000Z");
const SUN_0330 = new Date("2026-12-12T16:30:00.000Z");
const MON_0330 = new Date("2026-12-13T16:30:00.000Z");
const SUN_2230 = new Date("2026-12-13T11:30:00.000Z");
const SAT_1400 = new Date("2026-12-12T03:00:00.000Z");

const EMPTY: DreamState = { lastDate: null, lastAt: null, week: null, spent: 0, pending: null, history: [] };
const QUIET: DreamSignals = { maintenance: [], changes: 0, notices: 0, unplanned: 0, exams: [] };
const BUSY: DreamSignals = { maintenance: ["12 entries are MAY BE STALE"], changes: 9, notices: 2, unplanned: 1, exams: ["FIT2004"] };

const HEALTH: MemoryHealth = {
  total: 60,
  byStore: { user: 5, notes: 55, corrections: 0, term: 0 } as MemoryHealth["byStore"],
  staleCount: 3,
  expiredCount: 0,
  unusedOldCount: 0,
  withEvidenceCount: 0,
  withTagsCount: 0,
  supersededCount: 0,
};

function fakeFetch(responses: Response[]) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return responses.shift() ?? Response.json({});
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

describe("dreams: what a night does", () => {
  it("does nothing when off, outside the window after the chosen hour, or when nothing needs doing", () => {
    expect(planDream({ now: SAT_0330, timeZone: TZ, config: { level: "off", hour: 3 }, state: EMPTY, signals: BUSY })).toBeNull();
    expect(planDream({ now: SAT_1400, timeZone: TZ, config: { level: "deep", hour: 3 }, state: EMPTY, signals: BUSY })).toBeNull();
    expect(planDream({ now: SAT_0330, timeZone: TZ, config: { level: "deep", hour: 3 }, state: EMPTY, signals: QUIET })).toBeNull();
  });

  it("light only tidies memory, at most once a week", () => {
    const plan = planDream({ now: SAT_0330, timeZone: TZ, config: { level: "light", hour: 3 }, state: EMPTY, signals: BUSY });
    expect(plan?.jobs.map((job) => job.name)).toEqual(["consolidate"]);
    expect(plan?.tokens).toBe(RUN_TOKENS + JOB_TOKENS.consolidate);
    const ranTuesday = { ...EMPTY, lastDate: "2026-12-08" };
    expect(planDream({ now: SAT_0330, timeZone: TZ, config: { level: "light", hour: 3 }, state: ranTuesday, signals: BUSY })).toBeNull();
  });

  it("standard catches up nightly and plans the week and zooms out the night before Monday", () => {
    const saturday = planDream({ now: SAT_0330, timeZone: TZ, config: { level: "standard", hour: 3 }, state: EMPTY, signals: BUSY });
    expect(saturday?.jobs.map((job) => job.name)).toEqual(["consolidate", "catch-up"]);
    expect(planDream({ now: SUN_0330, timeZone: TZ, config: { level: "standard", hour: 3 }, state: { ...EMPTY, lastDate: "2026-12-12" }, signals: QUIET })).toBeNull();
    const monday = planDream({ now: MON_0330, timeZone: TZ, config: { level: "standard", hour: 3 }, state: { ...EMPTY, lastDate: "2026-12-13" }, signals: QUIET });
    expect(monday?.jobs.map((job) => job.name)).toEqual(["weekly-plan", "zoom-out"]);
    // A 10 pm run on Sunday is the same night.
    const evening = planDream({ now: SUN_2230, timeZone: TZ, config: { level: "standard", hour: 22 }, state: { ...EMPTY, lastDate: "2026-12-12" }, signals: QUIET });
    expect(evening?.jobs.map((job) => job.name)).toEqual(["weekly-plan", "zoom-out"]);
    // Once a night.
    expect(planDream({ now: MON_0330, timeZone: TZ, config: { level: "standard", hour: 3 }, state: { ...EMPTY, lastDate: "2026-12-14" }, signals: BUSY })).toBeNull();
  });

  it("deep adds exam prep, assignment plans, forum briefs and habits", () => {
    const plan = planDream({ now: MON_0330, timeZone: TZ, config: { level: "deep", hour: 3 }, state: EMPTY, signals: BUSY });
    expect(plan?.jobs.map((job) => job.name)).toEqual(["consolidate", "exam-prep", "decompose-assignment", "catch-up", "forum-brief", "weekly-plan", "zoom-out", "learn-habits"]);
    expect(plan?.jobs.find((job) => job.name === "exam-prep")?.course).toBe("FIT2004");
  });

  it("cuts a night to what is left of the week's tokens, dropping the lowest priority first", () => {
    const week = "2026-W50";
    const nearlySpent = { ...EMPTY, week, spent: LEVELS.standard.weeklyTokens - RUN_TOKENS - JOB_TOKENS.consolidate };
    const plan = planDream({ now: SAT_0330, timeZone: TZ, config: { level: "standard", hour: 3 }, state: nearlySpent, signals: BUSY });
    expect(plan?.jobs.map((job) => job.name)).toEqual(["consolidate"]);
    expect(plan?.dropped).toEqual(["catch-up"]);
    expect(plan?.remaining).toBe(0);
    // Last week's spend doesn't count.
    const lastWeek = { ...nearlySpent, week: "2026-W49" };
    expect(planDream({ now: SAT_0330, timeZone: TZ, config: { level: "standard", hour: 3 }, state: lastWeek, signals: BUSY })?.jobs).toHaveLength(2);
  });

  it("Dream now skips the window and the once-a-night rule, never the budget", () => {
    const plan = planDream({ now: SAT_1400, timeZone: TZ, config: { level: "standard", hour: 3 }, state: { ...EMPTY, lastDate: "2026-12-12" }, signals: QUIET, manual: true });
    expect(plan?.jobs.map((job) => job.name)).toEqual(["weekly-plan", "zoom-out"]);
    const spent = { ...EMPTY, week: "2026-W50", spent: LEVELS.light.weeklyTokens };
    expect(planDream({ now: SAT_1400, timeZone: TZ, config: { level: "light", hour: 3 }, state: spent, signals: BUSY, manual: true })).toBeNull();
  });
});

describe("dreams: reading signals", () => {
  it("counts changes and staff notices since the last run", async () => {
    const db = await createTestDb();
    const insert = (type: string, at: string) =>
      db.prepare("INSERT INTO changes (type, source, item_id, kind, title, created_at) VALUES (?, 'campus-ed', 'thread:1', 'thread', 'x', ?)").bind(type, at).run();
    await insert("item.added", "2026-12-10T00:00:00.000Z");
    await insert("item.added", "2026-12-11T10:00:00.000Z");
    await insert("notice.posted", "2026-12-11T11:00:00.000Z");
    const signals = await gatherSignals(db, { now: SAT_0330, since: "2026-12-11T00:00:00.000Z", health: HEALTH });
    expect(signals).toMatchObject({ changes: 2, notices: 1, unplanned: 0, exams: [] });
    expect(signals.maintenance.join(" ")).toMatch(/3 entries are MAY BE STALE/);
  });
});

describe("dreams: waking the agent", () => {
  async function setup(level: "light" | "standard" = "standard") {
    const db = await createTestDb();
    await new DreamStore(db).saveConfig({ level, hour: 3, origin: "https://u.example" });
    const hooks = new AgentHooks(db, ADMIN, () => SAT_0330);
    return { db, hooks };
  }

  it("sleeps without a hook, and says so", async () => {
    const { db } = await setup();
    const outcome = await dream({ db, adminToken: ADMIN, now: SAT_0330, timeZone: TZ, health: HEALTH });
    expect(outcome.status).toBe("no-hook");
    expect((await new DreamStore(db).state()).history).toHaveLength(0);
  });

  it("fires only the first enabled hook with the jobs, and records the run until the agent files its brief", async () => {
    const { db, hooks } = await setup();
    await hooks.add("routine", { url: ROUTINE, token: TOKEN, name: "Claude" });
    await hooks.add("webhook", { url: "https://hooks.example.com/x" });
    const { calls, fetcher } = fakeFetch([Response.json({ claude_code_session_url: "https://claude.ai/code/session_01" })]);
    const outcome = await dream({ db, adminToken: ADMIN, now: SAT_0330, timeZone: TZ, health: HEALTH, fetcher });
    expect(outcome.status).toBe("woke");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(ROUTINE);
    const text = JSON.parse(String(calls[0].init.body)).text as string;
    expect(text).toContain('run_playbook({name:"dream"})');
    expect(text).toContain("- consolidate: 3 entries are MAY BE STALE");
    expect(text).toContain(`idempotencyKey:"${outcome.run!.id}"`);
    expect(text).toContain("https://u.example/mcp");

    const store = new DreamStore(db, () => SAT_0330);
    const state = await store.state();
    expect(state).toMatchObject({ lastDate: "2026-12-12", week: "2026-W50", spent: RUN_TOKENS + JOB_TOKENS.consolidate });
    expect(state.history[0]).toMatchObject({ ok: true, link: "https://claude.ai/code/session_01", via: "scheduled" });
    expect((await store.pending())?.id).toBe(outcome.run!.id);

    // The same night doesn't wake it twice.
    expect((await dream({ db, adminToken: ADMIN, now: new Date(SAT_0330.getTime() + 3_600_000), timeZone: TZ, health: HEALTH, fetcher })).status).toBe("asleep");

    await new D1BriefStore(db).insert({ id: routineBriefId("dream", outcome.run!.id), kind: "dream", subject: "2026-12-12", title: "While you were away", body: "Merged 2." });
    expect(await store.pending()).toBeNull();
  });

  it("a failed wake costs nothing and doesn't hold off the next hour", async () => {
    const { db, hooks } = await setup();
    await hooks.add("routine", { url: ROUTINE, token: TOKEN });
    const failed = fakeFetch([Response.json({ error: { message: "rate" } }, { status: 429 })]);
    const outcome = await dream({ db, adminToken: ADMIN, now: SAT_0330, timeZone: TZ, health: HEALTH, fetcher: failed.fetcher });
    expect(outcome.status).toBe("failed");
    const state = await new DreamStore(db).state();
    expect(state).toMatchObject({ lastDate: null, spent: 0, pending: null });
    expect(state.history[0]).toMatchObject({ ok: false });
    expect(state.history[0]!.text).toMatch(/hourly limit/);
  });

  it("names the dream in a webhook's payload", () => {
    const event = { type: "dream" as const, dream: { id: "dream_1", level: "deep", jobs: [{ name: "zoom-out", why: "Monday" }] }, mcpUrl: null, panelUrl: null };
    expect(wakeText(event)).toContain("- zoom-out: Monday");
    expect(webhookPayload(event, "msg_1", SAT_0330)).toMatchObject({ type: "dream", data: { dream: { id: "dream_1", playbook: { tool: "run_playbook", arguments: { name: "dream" } } } } });
  });
});

describe("dreams: settings and the panel", () => {
  it("lets an agent change the level and hour, warning about the tokens, but not the spend", async () => {
    const db = await createTestDb();
    const registry = new SettingsRegistry(
      builtinSections({
        db,
        settings: new D1SettingsRepository(db),
        isValidTimeZone: () => true,
        sourceStates: async () => [],
        notifications: { prefs: async () => ({}) as never, savePrefs: async () => undefined, summaries: async () => [] },
        now: () => SAT_0330,
      }),
    );
    expect((await registry.read(["dreams"])).dreams).toMatchObject({ level: "off", hour: 3, weekTokens: 0, lastRun: null });
    const plan = await registry.apply({ dreams: { level: "standard", hour: 2 } });
    expect(plan.warnings.join(" ")).toMatch(/400k tokens a week/);
    const applied = await registry.apply({ dreams: { level: "standard", hour: 2 } }, plan.token);
    expect(applied.applied).toBe(true);
    expect(await new DreamStore(db).config()).toMatchObject({ level: "standard", hour: 2 });
    await expect(registry.plan({ dreams: { weekTokens: 0 } })).rejects.toThrow(/read-only/);
  });

  it("saves from the panel and Dream now wakes the agent outside the window", async () => {
    const db = await createTestDb();
    const form = (fields: Record<string, string>) => {
      const data = new FormData();
      for (const [key, value] of Object.entries(fields)) data.set(key, value);
      return data;
    };
    const context = { db, adminToken: ADMIN, now: SAT_1400, timeZone: TZ, origin: "https://u.example", health: async () => null };
    const saved = await (await handleDreamsPost(form({ action: "save", level: "standard", hour: "3" }), context)).json();
    expect(saved).toMatchObject({ ok: true, dreams: { level: "standard", hour: 3 } });
    type Answer = { ok: boolean; error?: string; dreams: { history: Array<{ via: string; finished: boolean; jobs: Array<{ name: string }> }> } };
    const noHook = (await (await handleDreamsPost(form({ action: "run" }), context)).json()) as Answer;
    expect(noHook.error).toMatch(/hook/);
    await new AgentHooks(db, ADMIN, () => SAT_1400).add("routine", { url: ROUTINE, token: TOKEN });
    const { calls, fetcher } = fakeFetch([Response.json({})]);
    const ran = (await (await handleDreamsPost(form({ action: "run" }), { ...context, fetcher })).json()) as Answer;
    expect(ran.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(ran.dreams.history[0]).toMatchObject({ via: "manual", finished: false });
    expect(ran.dreams.history[0]!.jobs.map((job) => job.name)).toEqual(["weekly-plan", "zoom-out"]);
  });
});

describe("dreams: the door's dream and zoom-out playbooks", () => {
  async function door(db: D1Database, now: Date) {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const { createDoorMcpServer } = await import("../src/mcp/door");
    const { D1DoorRepository } = await import("../src/mcp/door-repository");
    const { D1MemoryStore } = await import("../src/memory");
    const server = await createDoorMcpServer({
      briefs: new D1BriefStore(db),
      memory: new D1MemoryStore(db, () => now),
      repo: new D1DoorRepository(db),
      settings: new D1SettingsRepository(db),
      schedulerStatus: async () => ({ running: true }),
      now: () => now,
      db,
    });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    const run = async (name: string) => {
      const result = await client.callTool({ name: "run_playbook", arguments: { name } });
      expect(result.isError).toBeFalsy();
      return (result.structuredContent as { data: Record<string, unknown> }).data;
    };
    return { run, close: () => Promise.all([client.close(), server.close()]) };
  }

  it("hands the agent the run unicorn woke it for, or plans one when asked in a chat", async () => {
    const db = await createTestDb();
    await new D1SettingsRepository(db).save({ ...(await new D1SettingsRepository(db).get()), timezone: TZ });
    await new DreamStore(db).saveConfig({ level: "deep", hour: 3 });
    await new AgentHooks(db, ADMIN, () => SAT_0330).add("routine", { url: ROUTINE, token: TOKEN });
    const woke = await dream({ db, adminToken: ADMIN, now: SAT_0330, timeZone: TZ, health: HEALTH, fetcher: fakeFetch([Response.json({})]).fetcher });
    const tonight = await door(db, SAT_0330);
    expect(await tonight.run("dream")).toMatchObject({ dream: { id: woke.run!.id, level: "deep", jobs: [{ name: "consolidate" }] } });
    await tonight.close();

    // A day later the run has gone stale; asked in a chat, the playbook plans one.
    const later = await door(db, SAT_1400 /* same day, afternoon */);
    await new D1BriefStore(db).insert({ id: routineBriefId("dream", woke.run!.id), kind: "dream", subject: "2026-12-12", title: "t", body: "b" });
    const manual = (await later.run("dream")) as { dream: { manual: boolean; jobs: Array<{ name: string }> } };
    expect(manual.dream.manual).toBe(true);
    expect(manual.dream.jobs.map((job) => job.name)).toContain("zoom-out");
    await later.close();
  });

  it("plans the week ahead from Sunday noon", async () => {
    const db = await createTestDb();
    await new D1SettingsRepository(db).save({ ...(await new D1SettingsRepository(db).get()), timezone: TZ });
    const morning = await door(db, SUN_0330);
    expect((await morning.run("weekly-plan")).isoWeek).toBe("2026-W50");
    await morning.close();
    const evening = await door(db, SUN_2230);
    expect((await evening.run("weekly-plan")).isoWeek).toBe("2026-W51");
    await evening.close();
  });

  it("zoom-out prefetches the whole term in one call", async () => {
    const db = await createTestDb();
    const { run, close } = await door(db, SAT_1400);
    const data = await run("zoom-out");
    expect(Object.keys(data).sort()).toEqual(["ahead", "goals", "habits", "isoWeek", "lastZoomOut", "load", "marks", "notes", "today", "units"].sort());
    expect(data.isoWeek).toBe("2026-W50");
    await close();
  });
});
