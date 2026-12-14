import { describe, expect, it, vi } from "vitest";
import { builtinSections, SettingsRegistry } from "../src/agent-settings";
import { JudgeKeyStore, withJudgeKey } from "../src/perception/judge-key";
import { computeCsrfToken, handleSettings, type SettingsRuntime } from "../src/settings";
import { DEFAULT_SETTINGS, type SettingsRepository } from "../src/settings";
import { createTestDb } from "./support/sqlite-d1";

const KEY = "AIzaTestKey_0123456789abcdefWXYZ";

function decisionFetch(status = 200): typeof fetch {
  return vi.fn(async () =>
    status === 200
      ? Response.json({ answers: { test: { type: "noul", noul: 0.9, confidence: 0.9 } }, usage: { total_input_tokens: 5 } })
      : Response.json({ error: { code: status, status: "INVALID_ARGUMENT", message: `bad key ${KEY}` } }, { status }),
  ) as unknown as typeof fetch;
}

async function runtime(db: D1Database, fetcher: typeof fetch, env: Record<string, string> = {}): Promise<SettingsRuntime> {
  const repository: SettingsRepository = { get: vi.fn().mockResolvedValue(DEFAULT_SETTINGS), save: vi.fn() } as unknown as SettingsRepository;
  return {
    adminToken: "admin-secret",
    repository,
    sourceEnv: env,
    credentials: { get: vi.fn(async () => ({ status: "missing" })), getAll: vi.fn(async () => new Map()), save: vi.fn(), remove: vi.fn() } as never,
    lastCycle: { at: null, byPlugin: {} },
    itemCounts: {},
    mcpToken: "mcp-secret",
    connections: { mcp: true },
    status: { schedulerRunning: true },
    db,
    fetch: fetcher,
  };
}

async function post(rt: SettingsRuntime, fields: Record<string, string>) {
  const body = new URLSearchParams({ ...fields, csrf: await computeCsrfToken("admin-secret") });
  const response = await handleSettings(
    new Request("https://unicorn.example/settings/judge-key", {
      method: "POST",
      headers: { authorization: `Basic ${btoa("unicorn:admin-secret")}`, "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example", accept: "application/json" },
      body,
    }),
    rt,
  );
  return { status: response.status, text: await response.text() };
}

describe("the judge key", () => {
  it("is sealed at rest, and only its last 4 characters are stored in the clear", async () => {
    const db = await createTestDb();
    const store = new JudgeKeyStore(db, "admin-secret");
    await store.save(KEY);
    const row = await db.prepare("SELECT * FROM judge_key").first<Record<string, string>>();
    expect(JSON.stringify(row)).not.toContain(KEY);
    expect(row?.last4).toBe("WXYZ");
    expect(await store.get()).toBe(KEY);
    expect(await new JudgeKeyStore(db, "another-admin-token").get()).toBeNull();
    await store.remove();
    expect(await store.get()).toBeNull();
  });

  it("comes from the Worker secret first, then the panel, and never on a hosted tenant", async () => {
    const db = await createTestDb();
    await new JudgeKeyStore(db, "admin-secret").save(KEY);
    expect((await withJudgeKey<{ DB: D1Database; ADMIN_TOKEN: string; GEMINI_API_KEY?: string; HOSTED?: string }>({ DB: db, ADMIN_TOKEN: "admin-secret" })).GEMINI_API_KEY).toBe(KEY);
    expect((await withJudgeKey({ DB: db, ADMIN_TOKEN: "admin-secret", GEMINI_API_KEY: "env-key" })).GEMINI_API_KEY).toBe("env-key");
    expect((await withJudgeKey<{ DB: D1Database; ADMIN_TOKEN: string; GEMINI_API_KEY?: string; HOSTED?: string }>({ DB: db, ADMIN_TOKEN: "admin-secret", HOSTED: "1" })).GEMINI_API_KEY).toBeUndefined();
  });

  it("is saved from the panel only after one test call works, and never echoed back", async () => {
    const db = await createTestDb();
    const refused = await post(await runtime(db, decisionFetch(400)), { action: "save", key: KEY });
    expect(refused.status).toBe(400);
    expect(refused.text).toContain("Google refused the key");
    expect(refused.text).not.toContain(KEY);
    expect(await new JudgeKeyStore(db, "admin-secret").get()).toBeNull();

    const saved = await post(await runtime(db, decisionFetch()), { action: "save", key: KEY });
    expect(saved.status).toBe(200);
    expect(saved.text).not.toContain(KEY);
    expect(JSON.parse(saved.text).payload.judgeKey).toMatchObject({ set: true, from: "panel", last4: "WXYZ" });

    const removed = await post(await runtime(db, decisionFetch()), { action: "remove" });
    expect(JSON.parse(removed.text).payload.judgeKey).toMatchObject({ set: false });
  });

  it("can't be set on a hosted tenant", async () => {
    const db = await createTestDb();
    const response = await post(await runtime(db, decisionFetch(), { HOSTED: "1" }), { action: "save", key: KEY });
    expect(response.status).toBe(403);
  });

  it("is visible to an agent as set or not, and an agent can't set it", async () => {
    const db = await createTestDb();
    const registry = new SettingsRegistry(
      builtinSections({
        db,
        settings: { get: async () => ({}), save: async () => undefined } as never,
        isValidTimeZone: () => true,
        sourceStates: async () => [],
        notifications: { prefs: async () => ({}) as never, savePrefs: async () => undefined, summaries: async () => [] },
        judge: async () => ({ keySet: true, mode: "on" }),
      }),
    );
    const values = await registry.read(["judge"]);
    expect(values).toEqual({ judge: { judgeKeySet: true, mode: "on" } });
    await expect(registry.plan({ judge: { judgeKeySet: false } })).rejects.toThrow(/panel/);
    await expect(registry.plan({ judge: { key: "AIza-new" } })).rejects.toThrow();
  });
});
