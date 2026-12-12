import { describe, expect, it, vi } from "vitest";
import {
  computeCsrfToken,
  D1SettingsRepository,
  handleSettings,
  MOODLE_OKTA_PROBE_KEY,
  type AppSettings,
  type SettingsRepository,
  type SettingsRuntime,
} from "../src/settings";
import type { CredentialLookup, SourceCredentialStore, SourceId } from "../src/sources";
import { createTestDb } from "./support/sqlite-d1";

// handleSourceTestPost calls testSource() imported directly by src/settings.ts,
// so it's mocked at the module boundary rather than through SettingsRuntime.
const { testSourceMock } = vi.hoisted(() => ({ testSourceMock: vi.fn() }));
vi.mock("../src/sources", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/sources")>();
  return { ...actual, testSource: testSourceMock };
});

const current: AppSettings = {
  retentionDays: 180,
  syncEnabled: true,
  timezone: "Australia/Melbourne",
  gmailDomains: [],
  gmailAllowlist: [],
  disabledSources: [],
  addedSources: ["ed", "moodle", "canvas", "gmail"],
  gradeScale: "percent",
};

describe("settings", () => {
  it("renders current non-secret settings, deployment health, and every source card", async () => {
    const response = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      runtime(),
    );
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain('value="180"');
    expect(html).toContain("Australia/Melbourne");
    expect(html).toContain("Ed Discussion");
    expect(html).toContain("Moodle");
    expect(html).toContain("Canvas");
    expect(html).toContain("Gmail");
    expect(html).toContain("Syncing every hour");
    expect(html).toContain("Connected apps");
    expect(html).not.toContain("admin-secret");
  });

  it("renders the empty-state hint when no OAuth connector has been granted yet", async () => {
    const response = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      runtime(),
    );
    const html = await response.text();

    expect(html).toContain("No connected apps yet");
  });

  it("renders a connected app with its name and a revoke action", async () => {
    const response = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      {
        ...runtime(),
        oauth: {
          grants: [
            {
              id: "grant-1",
              clientId: "client-abc",
              userId: "door",
              scope: ["mcp"],
              metadata: { clientName: "Claude" },
              createdAt: 1_700_000_000,
            },
          ],
        },
      },
    );
    const html = await response.text();

    expect(html).toContain("Claude");
    expect(html).toContain('action="/settings/oauth/apps/revoke"');
    expect(html).toContain('value="grant-1"');
    expect(html).not.toContain("No connected apps yet");
  });

  it("leaves the MCP token to the Connect page", async () => {
    const response = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      runtime(),
    );
    const html = await response.text();

    expect(html).not.toContain("mcp-secret");
  });

  it("never renders a saved source credential value back into the page", async () => {
    const credentials = credentialStoreStub();
    credentials.get = vi.fn(async (id: SourceId) => (id === "ed" ? { status: "ok" as const, fields: { token: "super-secret-token", region: "au" } } : { status: "none" as const }));
    const response = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      runtime(repositoryStub(), credentials),
    );
    const html = await response.text();

    expect(html).not.toContain("super-secret-token");
    expect(html).toContain("Replace token");
  });

  it("shows a re-enter hint when a stored credential no longer decrypts", async () => {
    const credentials = credentialStoreStub();
    credentials.get = vi.fn(async (id: SourceId) => (id === "canvas" ? { status: "invalid" as const } : { status: "none" as const }));
    const response = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      runtime(repositoryStub(), credentials),
    );
    const html = await response.text();

    expect(html).toContain("no longer decrypts");
  });

  it("hides the Gmail connect action when Google secrets are not configured", async () => {
    const response = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      runtime(),
    );
    const html = await response.text();

    expect(html).toContain("Gmail");
    expect(html).toContain("PLUGIN_SECRET_GOOGLE_CLIENT_ID");
    expect(html).not.toContain("/settings/oauth/gmail/start");
  });

  it("shows a Connect Gmail button once Google secrets are configured but not yet connected", async () => {
    const response = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      { ...runtime(), connections: { ...runtime().connections, google: true, gmailConnected: false } },
    );
    const html = await response.text();

    expect(html).toContain('href="/settings/oauth/gmail/start"');
    expect(html).toContain("Connect Gmail");
    expect(html).not.toContain("Connected — Gmail");
  });

  it("shows Gmail as connected once a token is on file", async () => {
    const response = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      { ...runtime(), connections: { ...runtime().connections, google: true, gmailConnected: true } },
    );
    const html = await response.text();

    expect(html).toContain("Reads only mail that matches your Gmail scope");
    expect(html).not.toContain(">Connect Gmail<");
    expect(html).toContain("Reconnect");
  });

  it("warns when the scheduler is stopped", async () => {
    const stopped = { ...runtime(), status: { schedulerRunning: false } };
    const response = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      stopped,
    );
    const html = await response.text();

    expect(html).toContain("Hourly sync is stopped");
  });

  it("shows the last cycle time when one is recorded", async () => {
    const response = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      { ...runtime(), lastCycle: { at: "2026-08-01T00:00:00.000Z", byPlugin: {} } },
    );
    const html = await response.text();

    expect(html).toContain("2026-08-01T00:00:00.000Z");
    expect(html).not.toContain("Never run");
  });

  it("offers only Connect and Remove on a source that is added but not connected", async () => {
    const response = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      runtime(), // default credentialStoreStub() reports every source as status "none"
    );
    const html = await response.text();

    expect(html).not.toContain("Test connection");
    expect(html).toContain('action="/settings/sources/canvas/disconnect"');
    expect(html).not.toContain('role="switch" aria-checked');
  });

  it("offers Test connection, Remove and a pause switch once a source is configured", async () => {
    const credentials = credentialStoreStub();
    credentials.get = vi.fn(async (id: SourceId) => (id === "ed" ? { status: "ok" as const, fields: { token: "t", region: "us" } } : { status: "none" as const }));
    const response = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      runtime(repositoryStub(), credentials),
    );
    const html = await response.text();

    expect(html).toContain("Test connection");
    expect(html).toContain('action="/settings/sources/ed/disconnect"');
    expect(html).toContain('action="/settings/sources/ed/enabled"');
    expect(html).toContain('aria-checked="true"');
  });

  it("renders a backticked instruction as real <code>, not raw backticks", async () => {
    const response = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      runtime(),
    );
    const html = await response.text();

    expect(html).toContain("<code>npm run moodle:push -- &lt;Moodle URL&gt;</code>");
    expect(html).not.toContain("`npm run moodle:push --");
  });

  it("shows a compact synced/item-count line per source, and the error only when one exists", async () => {
    const credentials = credentialStoreStub();
    const stored: Partial<Record<SourceId, Record<string, string>>> = { ed: { token: "t" }, canvas: { token: "t", baseUrl: "https://canvas.example" } };
    credentials.get = vi.fn(async (id: SourceId): Promise<CredentialLookup> => (stored[id] ? { status: "ok", fields: stored[id] } : { status: "none" }));
    const withError = { ...runtime(repositoryStub(), credentials), lastCycle: { at: null, byPlugin: { "campus-canvas": { lastSyncAt: null, lastError: "canvas_api_401" } } } };
    const response = await handleSettings(new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }), withError);
    const html = await response.text();

    expect(html).toContain("Not synced yet · 0 items");
    expect(html).toContain("Last sync failed");
    expect(html).toContain('<p class="src-error">canvas_api_401</p>');
  });

  it("offers Start hourly sync when stopped, and Sync now when running", async () => {
    const stopped = await handleSettings(
      new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
      { ...runtime(), status: { schedulerRunning: false } },
    );
    const stoppedHtml = await stopped.text();
    expect(stoppedHtml).toContain('action="/settings/start-scheduler"');
    expect(stoppedHtml).toContain("Start hourly sync");
    expect(stoppedHtml).not.toContain("curl");

    const running = await handleSettings(new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }), runtime());
    const runningHtml = await running.text();
    expect(runningHtml).not.toContain("/settings/start-scheduler");
    expect(runningHtml).toContain('action="/settings/sync-now"');
  });


  describe("POST /settings (maintenance)", () => {
    it("saves validated settings from the same origin with a valid csrf token", async () => {
      const repository = repositoryStub();
      const csrf = await computeCsrfToken("admin-secret");
      const body = new URLSearchParams({ retentionDays: "90", syncEnabled: "on", csrf });
      const response = await handleSettings(
        new Request("https://unicorn.example/settings", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body,
        }),
        runtime(repository),
      );

      expect(response.status).toBe(303);
      expect(repository.save).toHaveBeenCalledWith(expect.objectContaining({ retentionDays: 90, syncEnabled: true }));
    });

    it("saves the chat app prompts open in, and clears it with an empty value", async () => {
      const csrf = await computeCsrfToken("admin-secret");
      const post = (askClient: string, repository = repositoryStub()) =>
        handleSettings(
          new Request("https://unicorn.example/settings/ask-client", {
            method: "POST",
            headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example", accept: "application/json", "x-unicorn-ajax": "1" },
            body: new URLSearchParams({ askClient, csrf }),
          }),
          runtime(repository),
        ).then(async (response) => ({ response, repository }));
      const saved = await post("gemini");
      expect(saved.response.status).toBe(200);
      expect(await saved.response.json()).toMatchObject({ ok: true, askClient: "gemini", message: "Prompts open in Gemini." });
      expect(saved.repository.save).toHaveBeenCalledWith(expect.objectContaining({ askClient: "gemini" }));
      const cleared = await post("");
      expect(cleared.repository.save).toHaveBeenCalledWith(expect.objectContaining({ askClient: null }));
      const bad = await post("copilot");
      expect(bad.response.status).toBe(400);
      expect(bad.repository.save).not.toHaveBeenCalled();
    });

    it("rejects a missing or wrong csrf token even from the right origin", async () => {
      const repository = repositoryStub();
      const body = new URLSearchParams({ retentionDays: "90", syncEnabled: "on", csrf: "wrong" });
      const response = await handleSettings(
        new Request("https://unicorn.example/settings", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body,
        }),
        runtime(repository),
      );

      expect(response.status).toBe(403);
      expect(repository.save).not.toHaveBeenCalled();
    });

    it("rejects a cross-origin POST even with a valid csrf token", async () => {
      const repository = repositoryStub();
      const csrf = await computeCsrfToken("admin-secret");
      const body = new URLSearchParams({ retentionDays: "90", syncEnabled: "on", csrf });
      const response = await handleSettings(
        new Request("https://unicorn.example/settings", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example" },
          body,
        }),
        runtime(repository),
      );

      expect(response.status).toBe(403);
      expect(repository.save).not.toHaveBeenCalled();
    });

    it("rejects invalid retention", async () => {
      const repository = repositoryStub();
      const csrf = await computeCsrfToken("admin-secret");
      const body = new URLSearchParams({ retentionDays: "3", syncEnabled: "on", csrf });
      const response = await handleSettings(
        new Request("https://unicorn.example/settings", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body,
        }),
        runtime(repository),
      );

      expect(response.status).toBe(400);
      expect(repository.save).not.toHaveBeenCalled();
    });
  });

  describe("POST /settings/timezone", () => {
    it("saves a valid IANA timezone", async () => {
      const repository = repositoryStub();
      const csrf = await computeCsrfToken("admin-secret");
      const body = new URLSearchParams({ timezone: "America/New_York", csrf });
      const response = await handleSettings(
        new Request("https://unicorn.example/settings/timezone", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body,
        }),
        runtime(repository),
      );

      expect(response.status).toBe(303);
      expect(repository.save).toHaveBeenCalledWith(expect.objectContaining({ timezone: "America/New_York" }));
    });

    it("rejects an invalid timezone", async () => {
      const repository = repositoryStub();
      const csrf = await computeCsrfToken("admin-secret");
      const body = new URLSearchParams({ timezone: "Not/A_Zone", csrf });
      const response = await handleSettings(
        new Request("https://unicorn.example/settings/timezone", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body,
        }),
        runtime(repository),
      );

      expect(response.status).toBe(400);
      expect(repository.save).not.toHaveBeenCalled();
    });
  });

  describe("POST /settings/gmail-scope", () => {
    it("parses newline-separated domains and allowlist entries", async () => {
      const repository = repositoryStub();
      const csrf = await computeCsrfToken("admin-secret");
      const body = new URLSearchParams({
        gmailDomains: "monash.edu\nstudent.monash.edu\nmonash.edu\n",
        gmailAllowlist: " unit-convenor@example.edu \n\nother@example.edu",
        csrf,
      });
      const response = await handleSettings(
        new Request("https://unicorn.example/settings/gmail-scope", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body,
        }),
        runtime(repository),
      );

      expect(response.status).toBe(303);
      expect(repository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          gmailDomains: ["monash.edu", "student.monash.edu"],
          gmailAllowlist: ["unit-convenor@example.edu", "other@example.edu"],
        }),
      );
    });
  });

  describe("POST /settings/sources/:id", () => {
    it("merges submitted non-secret fields with the existing secret when the password field is left blank", async () => {
      const credentials = credentialStoreStub();
      credentials.get = vi.fn(async () => ({ status: "ok" as const, fields: { token: "existing-token", region: "us" } }));
      const csrf = await computeCsrfToken("admin-secret");
      const body = new URLSearchParams({ token: "", region: "au", csrf });
      const response = await handleSettings(
        new Request("https://unicorn.example/settings/sources/ed", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body,
        }),
        runtime(repositoryStub(), credentials),
      );

      expect(response.status).toBe(303);
      expect(credentials.save).toHaveBeenCalledWith("ed", { token: "existing-token", region: "us" });
    });

    it("overwrites the secret when a new one is submitted", async () => {
      const credentials = credentialStoreStub();
      credentials.get = vi.fn(async () => ({ status: "ok" as const, fields: { token: "old-token", region: "us" } }));
      const csrf = await computeCsrfToken("admin-secret");
      const body = new URLSearchParams({ token: "new-token", region: "us", csrf });
      await handleSettings(
        new Request("https://unicorn.example/settings/sources/ed", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body,
        }),
        { ...runtime(repositoryStub(), credentials), fetch: edAccepts("eu") },
      );

      expect(credentials.save).toHaveBeenCalledWith("ed", { token: "new-token", region: "eu" });
    });

    it("keeps the old token when Ed rejects the new one in every region", async () => {
      const credentials = credentialStoreStub();
      const csrf = await computeCsrfToken("admin-secret");
      const response = await handleSettings(
        new Request("https://unicorn.example/settings/sources/ed", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body: new URLSearchParams({ token: "bad-token", csrf }),
        }),
        { ...runtime(repositoryStub(), credentials), fetch: edAccepts(null) },
      );

      expect(response.status).toBe(400);
      expect(await response.text()).toContain("Ed did not accept that token");
      expect(credentials.save).not.toHaveBeenCalled();
    });

    it("rejects an unknown source id", async () => {
      const csrf = await computeCsrfToken("admin-secret");
      const body = new URLSearchParams({ csrf });
      const response = await handleSettings(
        new Request("https://unicorn.example/settings/sources/foo", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body,
        }),
        runtime(),
      );

      expect(response.status).toBe(404);
    });
  });

  describe("POST /settings/sources/:id/test", () => {
    it("reports success and the pulled item count", async () => {
      testSourceMock.mockResolvedValueOnce({ ok: true, count: 3 });
      const response = await handleSettings(
        new Request("https://unicorn.example/settings/sources/canvas/test", {
          method: "POST",
          headers: {
            authorization: basic("admin-secret"),
            "content-type": "application/x-www-form-urlencoded",
            origin: "https://unicorn.example",
          },
          body: new URLSearchParams({ csrf: await computeCsrfToken("admin-secret") }),
        }),
        runtime(),
      );
      const html = await response.text();

      expect(response.status).toBe(200);
      expect(html).toContain("returned 3 items");
      expect(testSourceMock).toHaveBeenCalledWith("canvas", expect.anything(), expect.anything());
    });

    it("reports a stable error message on failure without leaking a secret", async () => {
      testSourceMock.mockResolvedValueOnce({ ok: false, error: "Canvas authentication failed." });
      const response = await handleSettings(
        new Request("https://unicorn.example/settings/sources/canvas/test", {
          method: "POST",
          headers: {
            authorization: basic("admin-secret"),
            "content-type": "application/x-www-form-urlencoded",
            origin: "https://unicorn.example",
          },
          body: new URLSearchParams({ csrf: await computeCsrfToken("admin-secret") }),
        }),
        runtime(),
      );
      const html = await response.text();

      expect(response.status).toBe(200);
      expect(html).toContain("Canvas authentication failed.");
    });
  });

  describe("POST /settings/sources/:id/disconnect", () => {
    it("deletes the stored credential", async () => {
      const credentials = credentialStoreStub();
      const csrf = await computeCsrfToken("admin-secret");
      const response = await handleSettings(
        new Request("https://unicorn.example/settings/sources/moodle/disconnect", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body: new URLSearchParams({ csrf }),
        }),
        runtime(repositoryStub(), credentials),
      );

      expect(response.status).toBe(303);
      expect(credentials.delete).toHaveBeenCalledWith("moodle");
    });
  });

  describe("POST /settings/sync-now", () => {
    it("redirects with a synced flag on success", async () => {
      const runSync = vi.fn(async () => ({ ok: true as const }));
      const csrf = await computeCsrfToken("admin-secret");
      const response = await handleSettings(
        new Request("https://unicorn.example/settings/sync-now", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body: new URLSearchParams({ csrf }),
        }),
        { ...runtime(), runSync },
      );

      expect(runSync).toHaveBeenCalledOnce();
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toContain("synced=1");
    });

    it("redirects with a syncError flag on failure", async () => {
      const runSync = vi.fn(async () => ({ ok: false as const, error: "campus-canvas: pull:canvas_api_401" }));
      const csrf = await computeCsrfToken("admin-secret");
      const response = await handleSettings(
        new Request("https://unicorn.example/settings/sync-now", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body: new URLSearchParams({ csrf }),
        }),
        { ...runtime(), runSync },
      );

      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toContain("syncError=");
    });
  });

  describe("POST /settings/start-scheduler", () => {
    it("redirects with a schedulerStarted flag on success", async () => {
      const startScheduler = vi.fn(async () => ({ ok: true as const }));
      const csrf = await computeCsrfToken("admin-secret");
      const response = await handleSettings(
        new Request("https://unicorn.example/settings/start-scheduler", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body: new URLSearchParams({ csrf }),
        }),
        { ...runtime(), startScheduler },
      );

      expect(startScheduler).toHaveBeenCalledOnce();
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toContain("schedulerStarted=1");
    });

    it("redirects with a schedulerError flag on failure", async () => {
      const startScheduler = vi.fn(async () => ({ ok: false as const, error: "scheduler responded 500" }));
      const csrf = await computeCsrfToken("admin-secret");
      const response = await handleSettings(
        new Request("https://unicorn.example/settings/start-scheduler", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://unicorn.example" },
          body: new URLSearchParams({ csrf }),
        }),
        { ...runtime(), startScheduler },
      );

      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toContain("schedulerError=");
    });

    it("rejects a cross-origin POST with 403 before calling startScheduler", async () => {
      const startScheduler = vi.fn(async () => ({ ok: true as const }));
      const csrf = await computeCsrfToken("admin-secret");
      const response = await handleSettings(
        new Request("https://unicorn.example/settings/start-scheduler", {
          method: "POST",
          headers: { authorization: basic("admin-secret"), "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example" },
          body: new URLSearchParams({ csrf }),
        }),
        { ...runtime(), startScheduler },
      );

      expect(response.status).toBe(403);
      expect(startScheduler).not.toHaveBeenCalled();
    });
  });

  describe("non-blocking Okta hint, error escaping, and waiting poll endpoint", () => {
    it("never blocks GET /settings or GET /settings/api on live outbound moodleUsesOkta HTTP probes", async () => {
      const repository = repositoryStub();
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
        throw new Error("GET /settings must not perform blocking outbound fetch");
      });
      try {
        const pageRes = await handleSettings(
          new Request("https://unicorn.example/settings", {
            headers: { authorization: basic("admin-secret") },
          }),
          runtime(repository),
        );
        expect(pageRes.status).toBe(200);
        const apiRes = await handleSettings(
          new Request("https://unicorn.example/settings/api", {
            headers: { authorization: basic("admin-secret") },
          }),
          runtime(repository),
        );
        expect(apiRes.status).toBe(200);
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("does not double-escape syncError or schedulerError on GET /settings", async () => {
      const response = await handleSettings(
        new Request("https://unicorn.example/settings?syncError=Bad+%26+%3Cxml%3E", {
          headers: { authorization: basic("admin-secret") },
        }),
        runtime(),
      );
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("Bad &amp; &lt;xml&gt;");
      expect(html).not.toContain("&amp;amp;");
      expect(html).not.toContain("&amp;lt;");
      expect(html).toContain('data-cfasync="false"');
    });

    it("serves progressive fetch polling and ?poll=1 JSON on the Moodle remote sign-in waiting page", async () => {
      const store = new Map<string, string>();
      const fakeDb = {
        prepare(sql: string) {
          return {
            bind(...args: unknown[]) {
              return {
                async first<T>() {
                  if (sql.includes("FROM settings")) {
                    const key = String(args[0]);
                    const val = store.get(key);
                    return (val !== undefined ? { value_json: val } : null) as T;
                  }
                  return null as T;
                },
                async run() {
                  if (sql.includes("INSERT INTO settings")) {
                    store.set(String(args[0]), String(args[1]));
                  } else if (sql.includes("DELETE FROM settings")) {
                    store.delete(String(args[0]));
                  }
                  return { success: true };
                },
              };
            },
          };
        },
      } as unknown as D1Database;
      const browser = {
        open: vi.fn(async () => ({
          sessionId: "s1",
          targetId: "t1",
          liveViewUrl: "https://live.example/view/s1",
        })),
        readMoodleCookie: vi.fn(async () => null),
        onLoginPage: vi.fn(async () => true),
        close: vi.fn(async () => undefined),
      };
      const rt = { ...runtime(), db: fakeDb, browser };
      const csrf = await computeCsrfToken("admin-secret");
      const started = await handleSettings(
        new Request("https://unicorn.example/settings/sources/moodle/sign-in", {
          method: "POST",
          headers: {
            authorization: basic("admin-secret"),
            origin: "https://unicorn.example",
            "content-type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({ csrf, baseUrl: "https://learning.monash.edu" }),
        }),
        rt,
      );
      expect(started.status).toBe(303);

      const waitRes = await handleSettings(
        new Request("https://unicorn.example/settings/sources/moodle/sign-in", {
          headers: { authorization: basic("admin-secret") },
        }),
        rt,
      );
      expect(waitRes.status).toBe(200);
      expect(waitRes.headers.get("refresh")).toBeNull();
      expect(waitRes.headers.get("content-security-policy")).toContain("connect-src 'self'");
      const waitHtml = await waitRes.text();
      expect(waitHtml).toContain('<noscript><meta http-equiv="refresh" content="4"></noscript>');
      expect(waitHtml).toContain('data-cfasync="false"');

      const pollRes = await handleSettings(
        new Request("https://unicorn.example/settings/sources/moodle/sign-in?poll=1", {
          headers: { authorization: basic("admin-secret") },
        }),
        rt,
      );
      expect(pollRes.status).toBe(200);
      expect(await pollRes.json()).toMatchObject({ state: "waiting", seen: "login_page" });

      // Execute the waiting page's inline script: sequential polling (no overlapping polls) and inline terminal error rendering (no reload!)
      const scriptMatch = waitHtml.match(/<script data-cfasync="false">([\s\S]*?)<\/script>/);
      expect(scriptMatch).not.toBeNull();
      const pollCode = scriptMatch![1]!;
      expect(() => new Function(pollCode)).not.toThrow();

      let scheduledCb: (() => void) | null = null;
      let timerSeq = 0;
      const probEl = { hidden: true, textContent: "", innerHTML: "" };
      const waitWrapEl = { hidden: false };
      const waitTextEl = { textContent: "" };
      const appended: Array<{ tag: string; href?: string; textContent?: string; className?: string }> = [];
      const actionsEl = {
        textContent: "existing",
        appendChild(child: { tag: string; href?: string; textContent?: string; className?: string }) {
          appended.push(child);
        },
      };
      const fakeDoc = {
        hidden: false,
        addEventListener() {},
        createElement(tag: string) {
          return { tag, href: "", textContent: "", className: "" };
        },
        querySelector(sel: string) {
          if (sel === "[data-signin-problem]") return probEl;
          if (sel === ".signin-wait") return waitWrapEl;
          if (sel === "[data-signin-wait]") return waitTextEl;
          if (sel === ".signin-actions") return actionsEl;
          return null;
        },
      };
      let reloaded = false;
      const fakeLoc = {
        reload() {
          reloaded = true;
        },
        assign() {},
      };
      let fetchCalls = 0;
      const fakeFetch = async () => {
        fetchCalls += 1;
        return new Response(
          JSON.stringify({ state: "failed", status: "error", error: "The sign-in window closed before Moodle finished. Start again." }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      };
      const runner = new Function(
        "window",
        "document",
        "location",
        "fetch",
        "setTimeout",
        "clearTimeout",
        pollCode,
      );
      runner(
        { addEventListener() {} },
        fakeDoc,
        fakeLoc,
        fakeFetch,
        (cb: () => void) => {
          scheduledCb = cb;
          timerSeq += 1;
          return timerSeq;
        },
        () => {
          scheduledCb = null;
        },
      );
      expect(scheduledCb).toBeTypeOf("function");
      const firstTick = scheduledCb!;
      scheduledCb = null;
      firstTick();
      await new Promise((r) => setTimeout(r, 15));

      expect(fetchCalls).toBe(1);
      expect(reloaded).toBe(false);
      expect(probEl.hidden).toBe(false);
      expect(probEl.textContent).toBe("The sign-in window closed before Moodle finished. Start again.");
      expect(waitWrapEl.hidden).toBe(true);
      expect(appended).toHaveLength(1);
      expect(appended[0]!.href).toBe("/settings#source-moodle");
      // Terminal error stops further polling
      expect(scheduledCb).toBeNull();
    });

    it("persists Okta probe under dedicated moodle_okta_probe key so concurrent app settings saves are never clobbered", async () => {
      const db = await createTestDb();
      const repository = new D1SettingsRepository(db);
      const csrf = await computeCsrfToken("admin-secret");

      // 1. Start POST /settings/sources/moodle/add with a slow Okta probe fetch
      let releaseProbe!: () => void;
      let markStarted!: () => void;
      const startedPromise = new Promise<void>((r) => {
        markStarted = r;
      });
      const slowOktaFetch = vi.fn(async () => {
        markStarted();
        await new Promise<void>((r) => {
          releaseProbe = r;
        });
        return new Response(null, { status: 303, headers: { location: "https://school.okta.com/app/moodle/sso/saml" } });
      });

      const rt: SettingsRuntime = {
        ...runtime(),
        repository,
        db,
        fetch: slowOktaFetch as unknown as typeof fetch,
      };

      const addPromise = handleSettings(
        new Request("https://unicorn.example/settings/sources/moodle/add", {
          method: "POST",
          headers: {
            authorization: basic("admin-secret"),
            origin: "https://unicorn.example",
            "content-type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({ csrf }),
        }),
        rt,
      );

      await startedPromise;

      // 2. While the Okta probe is in flight, save timezone AND retention to `app` settings concurrently!
      const tzRes = await handleSettings(
        new Request("https://unicorn.example/settings/timezone", {
          method: "POST",
          headers: {
            authorization: basic("admin-secret"),
            origin: "https://unicorn.example",
            "content-type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({ csrf, timezone: "America/New_York" }),
        }),
        rt,
      );
      expect(tzRes.status).toBe(303);

      // 3. Finish Okta probe and await addPromise
      releaseProbe();
      const addRes = await addPromise;
      expect(addRes.status).toBe(303);

      // Timezone MUST still be America/New_York (never reverted!) and moodle_okta_probe holds the probe result
      const afterApp = await repository.get();
      expect(afterApp.timezone).toBe("America/New_York");
      expect(afterApp.addedSources).toContain("moodle");
      const probeRow = await db
        .prepare("SELECT value_json FROM settings WHERE key = ?")
        .bind(MOODLE_OKTA_PROBE_KEY)
        .first<{ value_json: string }>();
      expect(probeRow).not.toBeNull();
      expect(JSON.parse(probeRow!.value_json)).toMatchObject({
        baseUrl: "https://learning.monash.edu",
        usesOkta: true,
      });

      // 4. Background waitUntil refresh also writes ONLY to moodle_okta_probe and never clobbers `app`
      await db.prepare("DELETE FROM settings WHERE key = ?").bind(MOODLE_OKTA_PROBE_KEY).run();
      const bgTasks: Promise<unknown>[] = [];
      let releaseBg!: () => void;
      let markBgStarted!: () => void;
      const bgStarted = new Promise<void>((r) => {
        markBgStarted = r;
      });
      const bgFetch = vi.fn(async () => {
        markBgStarted();
        await new Promise<void>((r) => {
          releaseBg = r;
        });
        return new Response(null, { status: 303, headers: { location: "https://school.okta.com/app/moodle/sso/saml" } });
      });
      const bgRt: SettingsRuntime = {
        ...rt,
        fetch: bgFetch as unknown as typeof fetch,
        waitUntil: (p) => bgTasks.push(p),
      };
      const pageRes = await handleSettings(
        new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
        bgRt,
      );
      expect(pageRes.status).toBe(200);
      await bgStarted;

      // Save another timezone change while background Okta refresh is running
      await handleSettings(
        new Request("https://unicorn.example/settings/timezone", {
          method: "POST",
          headers: {
            authorization: basic("admin-secret"),
            origin: "https://unicorn.example",
            "content-type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({ csrf, timezone: "Europe/London" }),
        }),
        bgRt,
      );
      releaseBg();
      await Promise.all(bgTasks);

      expect((await repository.get()).timezone).toBe("Europe/London");
      const refreshedRow = await db
        .prepare("SELECT value_json FROM settings WHERE key = ?")
        .bind(MOODLE_OKTA_PROBE_KEY)
        .first<{ value_json: string }>();
      expect(JSON.parse(refreshedRow!.value_json)).toMatchObject({ usesOkta: true });

      // 5. Backward compatibility: legacy `app.moodleOkta` still works when `moodle_okta_probe` is absent
      await db.prepare("DELETE FROM settings WHERE key = ?").bind(MOODLE_OKTA_PROBE_KEY).run();
      await repository.save({
        ...(await repository.get()),
        moodleOkta: { baseUrl: "https://learning.monash.edu", okta: true, checkedAt: new Date().toISOString() },
      });
      const legacyHtml = await (
        await handleSettings(
          new Request("https://unicorn.example/settings", { headers: { authorization: basic("admin-secret") } }),
          { ...rt, fetch: undefined },
        )
      ).text();
      expect(legacyHtml).toContain("Your school signs in through Okta");
    });
  });
});

function runtime(repository = repositoryStub(), credentials = credentialStoreStub()): SettingsRuntime {
  return {
    adminToken: "admin-secret",
    repository,
    sourceEnv: { MOODLE_BASE_URL: "https://learning.monash.edu" },
    credentials,
    lastCycle: { at: null, byPlugin: {} },
    itemCounts: {},
    mcpToken: "mcp-secret",
    connections: {
      mcp: true,
    },
    status: {
      schedulerRunning: true,
    },
  };
}

// A fetch where only the given Ed region's API answers 200.
function edAccepts(region: "au" | "us" | "eu" | null): typeof fetch {
  const hosts = { au: "https://edstem.org/api/", us: "https://us.edstem.org/api/", eu: "https://eu.edstem.org/api/" };
  return (async (input: RequestInfo | URL) =>
    new Response(null, { status: region && String(input).startsWith(hosts[region]) ? 200 : 401 })) as typeof fetch;
}

function repositoryStub(): SettingsRepository & { save: ReturnType<typeof vi.fn> } {
  return {
    get: vi.fn().mockResolvedValue(current),
    save: vi.fn().mockResolvedValue(undefined),
  };
}

function credentialStoreStub(): SourceCredentialStore & { save: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> } {
  return {
    get: vi.fn(async (): Promise<CredentialLookup> => ({ status: "none" })),
    save: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  };
}

function basic(password: string): string {
  return `Basic ${btoa(`unicorn:${password}`)}`;
}
