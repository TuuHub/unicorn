// /settings/*: the JSON behind Connect and Settings on the panel.

import { describe, expect, it, vi } from "vitest";
import type { LoginBrowser } from "../src/moodle-browser";
import { KeptLists } from "../src/pass/lists";
import { computeCsrfToken, D1SettingsRepository } from "../src/settings";
import { buildSettingsPayload, handleSettings, type SettingsRuntime } from "../src/settings-api";
import type { CredentialLookup, SourceCredentialStore, SourceId } from "../src/sources";
import { createTestDb } from "./support/sqlite-d1";

const { testSource } = vi.hoisted(() => ({ testSource: vi.fn() }));
vi.mock("../src/sources", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/sources")>()), testSource }));

const ORIGIN = "https://unicorn.example";
const ADMIN = "admin-secret";
const MOODLE = "https://moodle.example.edu";
const NOW = new Date("2026-12-20T00:00:00.000Z");

function keeper(saved: Partial<Record<SourceId, Record<string, string>>> = {}): SourceCredentialStore & { saved: Map<SourceId, Record<string, string>> } {
  const map = new Map(Object.entries(saved) as Array<[SourceId, Record<string, string>]>);
  return {
    saved: map,
    get: async (id): Promise<CredentialLookup> => (map.has(id) ? { status: "ok", fields: map.get(id)! } : { status: "none" }),
    save: async (id, fields) => void map.set(id, fields),
    delete: async (id) => void map.delete(id),
  };
}

async function setup(extra: Partial<SettingsRuntime> = {}, saved: Parameters<typeof keeper>[0] = {}) {
  const db = await createTestDb();
  const credentials = keeper(saved);
  const runtime: SettingsRuntime = {
    adminToken: ADMIN,
    repository: new D1SettingsRepository(db),
    sourceEnv: { MOODLE_BASE_URL: MOODLE },
    credentials,
    lastCycle: { at: null, byPlugin: {} },
    itemCounts: {},
    schedulerRunning: true,
    db,
    now: () => NOW,
    ...extra,
  };
  return { db, runtime, saved: credentials.saved };
}

type Answer = { status: number; body: Record<string, any> };

async function get(path: string, runtime: SettingsRuntime): Promise<Answer> {
  const response = await handleSettings(new Request(`${ORIGIN}${path}`), runtime);
  return { status: response.status, body: await response.json() };
}

async function post(path: string, fields: Record<string, string>, runtime: SettingsRuntime, over: { origin?: string; csrf?: string } = {}): Promise<Answer> {
  const body = new URLSearchParams({ ...fields, csrf: over.csrf ?? (await computeCsrfToken(ADMIN)) });
  const response = await handleSettings(
    new Request(`${ORIGIN}${path}`, { method: "POST", headers: { origin: over.origin ?? ORIGIN, "content-type": "application/x-www-form-urlencoded" }, body }),
    runtime,
  );
  return { status: response.status, body: await response.json() };
}

const card = async (runtime: SettingsRuntime, id: SourceId) => (await buildSettingsPayload(runtime)).sources.find((source) => source.id === id)!;

describe("what the page shows", () => {
  it("lists the three sites and the preferences", async () => {
    const { runtime } = await setup();
    const { status, body } = await get("/settings/api", runtime);
    expect(status).toBe(200);
    expect(body.sources.map((source: { id: string }) => source.id)).toEqual(["moodle", "ed", "ontrack"]);
    expect(body.settings).toEqual({ timezone: "Australia/Melbourne", gradeScale: expect.any(String), askClient: null, syncEnabled: true, retentionDays: expect.any(Number) });
    expect(body.gradeScales.length).toBeGreaterThanOrEqual(3);
  });

  it("never sends a saved password, token or session back", async () => {
    const { runtime } = await setup({}, {
      ed: { token: "ed-secret", region: "au" },
      ontrack: { username: "sam", token: "ontrack-secret", baseUrl: "https://ontrack.example.edu" },
      moodle: { baseUrl: MOODLE, session: "moodle-secret", oktaUsername: "sam", oktaPassword: "okta-secret", oktaTotpSecret: "TOTPSECRET" },
    });
    const text = JSON.stringify(await buildSettingsPayload(runtime));
    for (const secret of ["ed-secret", "ontrack-secret", "moodle-secret", "okta-secret", "TOTPSECRET", ADMIN]) expect(text).not.toContain(secret);
  });

  it("says how each sign-in is doing", async () => {
    const failing = await setup({ lastCycle: { at: null, byPlugin: { "campus-ed": { lastSyncAt: null, lastError: "pull:unauthorized" } } } }, { ed: { token: "t", region: "au" } });
    expect((await card(failing.runtime, "ed")).state).toEqual({ tone: "bad", text: "Last sync failed" });
    expect((await card(failing.runtime, "ed")).errorText).toBe("Ed Discussion refused the saved sign-in. Sign in again.");
    expect((await card(failing.runtime, "ontrack")).state).toEqual({ tone: "idle", text: "Not connected" });

    const fresh = await setup({ itemCounts: { "campus-ed": 1 }, lastCycle: { at: null, byPlugin: { "campus-ed": { lastSyncAt: "2026-12-19T23:30:00.000Z", lastError: null } } } }, { ed: { token: "t", region: "au" } });
    expect((await card(fresh.runtime, "ed")).state).toMatchObject({ tone: "ok", text: expect.stringMatching(/^Synced .* · 1 item$/) });
  });

  it("asks for a sign-in again when the saved one can't be read", async () => {
    const { runtime } = await setup();
    runtime.credentials.get = async () => ({ status: "invalid" });
    expect(await card(runtime, "ontrack")).toMatchObject({ needsReentry: true, state: { tone: "bad" }, errorText: expect.stringContaining("Enter it again") });
  });
});

describe("a write", () => {
  it("needs the panel's own origin and a form token", async () => {
    const { runtime } = await setup();
    expect((await post("/settings/timezone", { timezone: "Asia/Tokyo" }, runtime, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post("/settings/timezone", { timezone: "Asia/Tokyo" }, runtime, { csrf: "wrong" })).status).toBe(403);
    expect((await runtime.repository.get()).timezone).toBe("Australia/Melbourne");
  });

  it("saves a preference and answers with the settings as they are now", async () => {
    const { runtime } = await setup();
    const { body } = await post("/settings/timezone", { timezone: "Asia/Tokyo" }, runtime);
    expect(body).toMatchObject({ ok: true, payload: { settings: { timezone: "Asia/Tokyo" } } });
    await post("/settings", { retentionDays: "90" }, runtime);
    await post("/settings/grade-scale", { gradeScale: "percent" }, runtime);
    expect(await runtime.repository.get()).toMatchObject({ timezone: "Asia/Tokyo", retentionDays: 90, syncEnabled: false, gradeScale: "percent" });
  });

  it("refuses a value that makes no sense and keeps the old one", async () => {
    const { runtime } = await setup();
    const before = await runtime.repository.get();
    expect((await post("/settings/timezone", { timezone: "Not/A_Zone" }, runtime)).status).toBe(400);
    expect((await post("/settings", { retentionDays: "3", syncEnabled: "on" }, runtime)).status).toBe(400);
    expect((await post("/settings/grade-scale", { gradeScale: "stars" }, runtime)).status).toBe(400);
    expect((await post("/settings/ask-client", { askClient: "copilot" }, runtime)).status).toBe(400);
    expect(await runtime.repository.get()).toEqual(before);
  });

  it("saves the chat app prompts open in, and clears it with an empty value", async () => {
    const { runtime } = await setup();
    expect((await post("/settings/ask-client", { askClient: "gemini" }, runtime)).body).toMatchObject({ ok: true, askClient: "gemini", message: "Prompts open in Gemini." });
    expect((await runtime.repository.get()).askClient).toBe("gemini");
    await post("/settings/ask-client", { askClient: "" }, runtime);
    expect((await runtime.repository.get()).askClient ?? null).toBeNull();
  });

  it("starts a sync and the hourly schedule, and passes on why one failed", async () => {
    const runSync = vi.fn(async () => ({ ok: true }));
    const { runtime } = await setup({ runSync, startScheduler: async () => ({ ok: false, error: "scheduler responded 500" }) });
    expect(await post("/settings/sync-now", {}, runtime)).toEqual({ status: 200, body: { ok: true } });
    expect(runSync).toHaveBeenCalledOnce();
    expect(await post("/settings/start-scheduler", {}, runtime)).toEqual({ status: 502, body: { ok: false, error: "scheduler responded 500" } });
  });
});

/** Ed's API in one region only; null refuses everywhere. */
function edAccepts(region: "au" | "us" | "eu" | null): typeof fetch {
  const hosts = { au: "https://edstem.org/api/", us: "https://us.edstem.org/api/", eu: "https://eu.edstem.org/api/" };
  return (async (input: RequestInfo | URL) => new Response(null, { status: region && String(input).startsWith(hosts[region]) ? 200 : 401 })) as typeof fetch;
}

describe("signing in to a site", () => {
  it("keeps the saved token when the box is left blank", async () => {
    const { runtime, saved } = await setup({}, { ed: { token: "old", region: "us" } });
    expect((await post("/settings/sources/ed", { token: "" }, runtime)).status).toBe(200);
    expect(saved.get("ed")).toEqual({ token: "old", region: "us" });
  });

  it("finds the region a new Ed token works in", async () => {
    const { runtime, saved } = await setup({ fetch: edAccepts("eu") }, { ed: { token: "old", region: "us" } });
    await post("/settings/sources/ed", { token: "new" }, runtime);
    expect(saved.get("ed")).toEqual({ token: "new", region: "eu" });
  });

  it("keeps the old token when Ed refuses the new one everywhere", async () => {
    const { runtime, saved } = await setup({ fetch: edAccepts(null) }, { ed: { token: "old", region: "us" } });
    const { status, body } = await post("/settings/sources/ed", { token: "bad" }, runtime);
    expect(status).toBe(400);
    expect(body.error).toContain("Ed did not accept that token");
    expect(saved.get("ed")!.token).toBe("old");
  });

  it("needs a Moodle address before it saves a session", async () => {
    const { runtime, saved } = await setup({ sourceEnv: {} });
    expect((await post("/settings/sources/moodle", { session: "s" }, runtime)).status).toBe(400);
    expect((await post("/settings/sources/moodle", { baseUrl: "http://moodle.example.edu", session: "s" }, runtime)).status).toBe(400);
    expect(saved.has("moodle")).toBe(false);
    expect((await post("/settings/sources/moodle", { baseUrl: `${MOODLE}/`, session: "s" }, runtime)).status).toBe(200);
    expect(saved.get("moodle")).toMatchObject({ baseUrl: MOODLE, session: "s" });
  });

  it("pauses, resumes and signs out", async () => {
    const { runtime, saved, db } = await setup({}, { ed: { token: "t", region: "au" } });
    const lists = new KeptLists(db);
    for (const source of ["ed", "ontrack"] as const) await lists.read(source, source === "ed" ? "list_courses" : "units", {}, async () => [], String);
    await post("/settings/sources/ed/enabled", { enabled: "0" }, runtime);
    expect((await runtime.repository.get()).disabledSources).toEqual(["ed"]);
    expect((await card(runtime, "ed")).state.text).toBe("Paused");
    await post("/settings/sources/ed/enabled", { enabled: "1" }, runtime);
    expect((await runtime.repository.get()).disabledSources).toEqual([]);
    await post("/settings/sources/ed/disconnect", {}, runtime);
    expect(saved.has("ed")).toBe(false);
    // What was read as them goes too: the next sign-in can be another account.
    expect((await db.prepare("SELECT source FROM kept_lists").all()).results).toEqual([{ source: "ontrack" }]);
  });

  it("tests a sign-in and says what came back", async () => {
    const { runtime } = await setup();
    testSource.mockResolvedValueOnce({ ok: true, count: 3 });
    expect((await post("/settings/sources/ed/test", {}, runtime)).body.cardResult).toEqual({ id: "ed", ok: true, text: "Works. It returned 3 items just now." });
    testSource.mockResolvedValueOnce({ ok: false, error: "unauthorized" });
    expect((await post("/settings/sources/ed/test", {}, runtime)).body).toMatchObject({ ok: false, error: expect.stringContaining("refused the saved sign-in") });
  });

  it("knows no other sites", async () => {
    const { runtime } = await setup();
    for (const id of ["gmail", "canvas", "foo"]) expect((await post(`/settings/sources/${id}`, {}, runtime)).status).toBe(404);
  });
});

function fakeBrowser() {
  return {
    open: vi.fn(async () => ({ sessionId: "s1", targetId: "t1", liveViewUrl: "https://live.example/view/s1" })),
    readMoodleCookie: vi.fn(async (): Promise<{ name: string; value: string } | null> => null),
    onLoginPage: vi.fn(async () => true),
    close: vi.fn(async () => undefined),
  } satisfies LoginBrowser;
}

describe("signing in to Moodle in a remote browser", () => {
  const dashboard = async () => new Response('<script>M.cfg = {"sesskey":"abc"}</script>');

  it("is offered only when the Worker has a browser", async () => {
    const { runtime } = await setup();
    expect((await buildSettingsPayload(runtime)).hasRemoteBrowser).toBe(false);
    expect((await post("/settings/sources/moodle/sign-in", {}, runtime)).status).toBe(404);
  });

  it("opens the school's sign-in, waits, and saves the session once Moodle loads", async () => {
    const browser = fakeBrowser();
    const { runtime, saved } = await setup({ browser, fetch: dashboard as typeof fetch });

    const started = await post("/settings/sources/moodle/sign-in", { baseUrl: `${MOODLE}/` }, runtime);
    expect(started.body.signIn).toMatchObject({ state: "waiting", liveViewUrl: "https://live.example/view/s1", closesIn: expect.any(String) });
    expect(browser.open).toHaveBeenCalledWith(`${MOODLE}/my/`, expect.any(Number));
    expect((await get("/settings/sources/moodle/sign-in", runtime)).body.signIn).toMatchObject({ state: "waiting" });

    browser.readMoodleCookie.mockResolvedValue({ name: "MoodleSession", value: "fresh" });
    const done = await get("/settings/sources/moodle/sign-in", runtime);
    expect(done.body.signIn.state).toBe("done");
    expect(JSON.stringify(done.body)).not.toContain("fresh");
    expect(saved.get("moodle")).toEqual({ baseUrl: MOODLE, session: "fresh", cookieName: "MoodleSession" });
    expect(browser.close).toHaveBeenCalledOnce();
  });

  it("closes the browser when the student cancels", async () => {
    const browser = fakeBrowser();
    const { runtime } = await setup({ browser });
    await post("/settings/sources/moodle/sign-in", {}, runtime);
    await post("/settings/sources/moodle/sign-in/cancel", {}, runtime);
    expect(browser.close).toHaveBeenCalledOnce();
    expect((await get("/settings/sources/moodle/sign-in", runtime)).body.signIn.state).not.toBe("waiting");
  });
});

describe("a school that signs in through Okta", () => {
  const toOkta = () => vi.fn(async () => new Response(null, { status: 303, headers: { location: "https://school.okta.com/app/moodle/sso/saml" } }));

  it("is found in the background, once, without holding up the page or losing another save", async () => {
    let answer!: () => void;
    const slow = vi.fn(async () => {
      await new Promise<void>((resolve) => (answer = resolve));
      return new Response(null, { status: 303, headers: { location: "https://school.okta.com/app/moodle/sso/saml" } });
    });
    const background: Promise<unknown>[] = [];
    const { runtime } = await setup({ fetch: slow as unknown as typeof fetch, waitUntil: (promise) => void background.push(promise) });

    expect((await card(runtime, "moodle")).usesOkta).toBe(false); // the page doesn't wait
    await runtime.repository.save({ ...(await runtime.repository.get()), timezone: "Europe/London" });
    answer();
    await Promise.all(background);

    expect((await card(runtime, "moodle")).usesOkta).toBe(true);
    expect(slow).toHaveBeenCalledOnce();
    expect((await runtime.repository.get()).timezone).toBe("Europe/London");
  });

  it("asks a site it could not reach again an hour later, not a week later", async () => {
    let at = NOW;
    const down = vi.fn(async () => {
      throw new Error("offline");
    });
    const background: Promise<unknown>[] = [];
    const { runtime } = await setup({ fetch: down as unknown as typeof fetch, waitUntil: (promise) => void background.push(promise), now: () => at });
    await card(runtime, "moodle");
    await Promise.all(background);
    await card(runtime, "moodle");
    expect(down).toHaveBeenCalledOnce();

    at = new Date(NOW.getTime() + 61 * 60_000);
    runtime.fetch = toOkta() as unknown as typeof fetch;
    await card(runtime, "moodle");
    await Promise.all(background);
    expect((await card(runtime, "moodle")).usesOkta).toBe(true);
  });

  it("needs the username, the password and the setup key together", async () => {
    const { runtime, saved } = await setup();
    const { status, body } = await post("/settings/sources/moodle/okta", { oktaUsername: "sam", oktaPassword: "pw" }, runtime);
    expect(status).toBe(400);
    expect(body.error).toContain("all three");
    expect(saved.has("moodle")).toBe(false);
  });
});
