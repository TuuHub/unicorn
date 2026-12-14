import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHostedApp } from "../../server/app";
import { directoryAssets, isPublicAsset } from "../../server/assets";
import { ControlStore } from "../../server/control";
import { blockOutboundFetch, DemoInstances, type DemoOptions } from "../../server/demo";
import { validateSql } from "../../src/tools/user-tools";
import { clientIp } from "../../server/http";
import { HostedScheduler } from "../../server/scheduler";
import { TenantManager } from "../../server/tenants";

const ORIGIN = "https://demo.example.test";
const MIGRATIONS = path.resolve(__dirname, "../../migrations");

function makeTempDir(): string {
  return mkdtempSync(path.join(tmpdir(), "unicorn-demo-test-"));
}

interface DemoHarness {
  dir: string;
  control: ControlStore;
  tenants: TenantManager;
  demo: DemoInstances;
  scheduler: HostedScheduler;
  app: ReturnType<typeof createHostedApp>;
  setNow: (date: Date) => void;
  getNow: () => Date;
  cleanup: () => void;
}

function setupDemo(options: { demoOptions?: Partial<DemoOptions>; webDir?: string; memoryOnly?: boolean; trustProxy?: boolean } = {}): DemoHarness {
  const dir = makeTempDir();
  let current = new Date("2026-12-11T08:00:00.000Z");
  const now = () => current;
  const controlDb = options.memoryOnly
    ? new DatabaseSync(":memory:")
    : new DatabaseSync(path.join(dir, "control.sqlite"));
  const control = new ControlStore(controlDb, "s".repeat(48), now);
  const assets = options.webDir ? directoryAssets(options.webDir) : undefined;
  const ttlMs = options.demoOptions?.ttlMs ?? 24 * 60 * 60 * 1000;
  const tenants = new TenantManager(
    DatabaseSync,
    control,
    {
      dataDir: options.memoryOnly ? ":memory:" : dir,
      migrationsDir: MIGRATIONS,
      assets,
      demo: true,
      demoTtlMs: ttlMs,
      now,
    },
    control.kv(),
  );
  const demo = new DemoInstances(control, tenants, options.demoOptions, () => undefined, now);
  const scheduler = new HostedScheduler({ control, tenants, demo, log: () => undefined, now });
  const app = createHostedApp({
    control,
    tenants,
    config: {
      publicUrl: ORIGIN,
      operator: "TuuHub",
      repoUrl: "https://github.com/TuuHub/unicorn",
      signupOpen: false,
      assets,
      demo,
      trustProxy: options.trustProxy,
    },
    log: () => undefined,
  });
  return {
    dir,
    control,
    tenants,
    demo,
    scheduler,
    app,
    setNow: (date: Date) => {
      current = date;
    },
    getNow: now,
    cleanup: () => {
      scheduler.stop();
      tenants.closeAll();
      control.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function postForm(pathname: string, fields: Record<string, string>, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(),
  });
}

async function openCopy(app: DemoHarness["app"], ip = "203.0.113.10", next = "/panel"): Promise<{ cookie: string; response: Response }> {
  const response = await app.fetch(postForm("/login", { token: "unicorn-demo", next }), ip);
  const setCookie = response.headers.get("set-cookie") ?? "";
  return { cookie: setCookie.split(";")[0]!, response };
}

function mcpCall(token: string, method: string, params: unknown): Request {
  return new Request(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

describe("per-visitor demo mode", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
  });

  function create(options?: Parameters<typeof setupDemo>[0]): DemoHarness {
    const h = setupDemo(options);
    cleanups.push(h.cleanup);
    return h;
  }

  it("redirects GET / to /login?next=%2Fpanel and renders pre-filled demo door", async () => {
    const h = create({ memoryOnly: true });

    const root = await h.app.fetch(new Request(`${ORIGIN}/`));
    expect(root.status).toBe(303);
    expect(root.headers.get("location")).toBe("/login?next=%2Fpanel");

    const door = await h.app.fetch(new Request(`${ORIGIN}/login?next=%2Fpanel`));
    expect(door.status).toBe(200);
    const html = await door.text();
    expect(html).toContain('name="token"');
    expect(html).toContain('value="unicorn-demo"');
    expect(html).toContain('name="next" value="/panel"');
    expect(html).toContain("Open the demo");
    expect(html).toContain("Try Unicorn");
    expect(html).toContain("data-horn");
    expect(html).toContain('data-cfasync="false"');
    expect(html).toContain('href="/privacy"');
    expect(html).toContain("Privacy Policy");
    expect(html).not.toContain('class="sub"');
    expect(html).not.toContain('class="trust"');
    expect(html).not.toMatch(/monash/i);
    // The demo proxy adds Turnstile by matching these two tags exactly (see renderDemoDoor).
    expect(html).toContain('<form class="auth-form" method="post" action="/login">');
    expect(html).toContain('<button type="submit" class="lg auth-submit" autofocus>Open the demo');

    // /privacy renders clean demo privacy policy
    const privacy = await h.app.fetch(new Request(`${ORIGIN}/privacy`));
    expect(privacy.status).toBe(200);
    const privacyHtml = await privacy.text();
    expect(privacyHtml).toContain("Privacy Policy");
    expect(privacyHtml).toContain("24 hours");
    expect(privacyHtml).toContain("HttpOnly");

    // Untrusted x-unicorn-demo-sid is ignored when trustProxy is false
    const untrusted = await h.app.fetch(
      new Request(`${ORIGIN}/login?next=%2Fpanel`, { headers: { "x-unicorn-demo-sid": "deadbeef" } }),
    );
    expect(await untrusted.text()).not.toContain("deadbeef");

    // Trusted proxy header renders non-secret Session ID in door footer and panel bootstrap
    const proxied = create({ memoryOnly: true, trustProxy: true });
    const doorWithSid = await proxied.app.fetch(
      new Request(`${ORIGIN}/login?next=%2Fpanel`, { headers: { "x-unicorn-demo-sid": "a1b2c3d4" } }),
    );
    expect(await doorWithSid.text()).toContain("Session <code");
    expect(await (await proxied.app.fetch(
      new Request(`${ORIGIN}/login?next=%2Fpanel`, { headers: { "x-unicorn-demo-sid": "a1b2c3d4" } }),
    )).text()).toContain("a1b2c3d4");
  });

  it("creates a seeded copy on POST /login and serves panel routes with seeded content", async () => {
    const h = create({ memoryOnly: true });
    const { cookie, response } = await openCopy(h.app);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/panel");
    expect(cookie.startsWith("__Host-unicorn_session=")).toBe(true);

    for (const page of ["/panel", "/panel/memory", "/panel/connect"]) {
      const res = await h.app.fetch(new Request(`${ORIGIN}${page}`, { headers: { cookie } }));
      expect(res.status, page).toBe(200);
    }

    const bootstrapRes = await h.app.fetch(new Request(`${ORIGIN}/panel/api/bootstrap`, { headers: { cookie } }));
    expect(bootstrapRes.status).toBe(200);
    const bootstrap = (await bootstrapRes.json()) as {
      meta: { demo: boolean; demoExpiresAt: string | null; demoSessionId: string | null };
      courses: string[];
    };
    expect(bootstrap.meta.demo).toBe(true);
    expect(bootstrap.meta.demoExpiresAt).toBeTruthy();
    expect(bootstrap.meta.demoSessionId).toMatch(/^[0-9a-f]{8}$/);
    expect(bootstrap.courses).toContain("FIT2004");

    const connectRes = await h.app.fetch(new Request(`${ORIGIN}/panel/api/connect`, { headers: { cookie } }));
    expect(connectRes.status).toBe(200);
    const connect = (await connectRes.json()) as { demo: boolean; demoExpiresAt: string | null; bearerToken: string; doorUrl: string };
    expect(connect.demo).toBe(true);
    expect(connect.demoExpiresAt).toBeTruthy();
    expect(connect.doorUrl).toBe(`${ORIGIN}/mcp`);
    expect(connect.bearerToken.startsWith("uni_t")).toBe(true);

    // Already-signed-in GET / and GET /login go straight to /panel.
    const signedRoot = await h.app.fetch(new Request(`${ORIGIN}/`, { headers: { cookie } }));
    expect(signedRoot.status).toBe(303);
    expect(signedRoot.headers.get("location")).toBe("/panel");
  });

  it("isolates two visitors so memory writes in copy A never appear in copy B", async () => {
    const h = create({ memoryOnly: true });
    await openCopy(h.app, "203.0.113.1");
    await openCopy(h.app, "203.0.113.2");
    const accounts = h.control.list();
    expect(accounts).toHaveLength(2);

    const tokenA = h.control.personalToken(accounts[0]!);
    const tokenB = h.control.personalToken(accounts[1]!);

    const write = await h.app.fetch(
      mcpCall(tokenA, "tools/call", {
        name: "memory",
        arguments: { target: "user", operations: [{ action: "add", content: "Visitor A secret marker 9911" }] },
      }),
    );
    expect(write.status).toBe(200);

    const readA = await (await h.app.fetch(mcpCall(tokenA, "tools/call", { name: "get_memory", arguments: {} }))).text();
    const readB = await (await h.app.fetch(mcpCall(tokenB, "tools/call", { name: "get_memory", arguments: {} }))).text();
    expect(readA).toContain("Visitor A secret marker 9911");
    expect(readB).not.toContain("Visitor A secret marker 9911");
  });

  it("rejects wrong token and wrong origin without creating an account", async () => {
    const h = create({ memoryOnly: true });
    const badToken = await h.app.fetch(postForm("/login", { token: "wrong-token", next: "/panel" }), "203.0.113.10");
    expect(badToken.status).toBe(400);
    expect(await badToken.text()).toContain("not valid");
    expect(h.control.count()).toBe(0);

    const badOrigin = await h.app.fetch(
      postForm("/login", { token: "unicorn-demo", next: "/panel" }, { origin: "https://evil.example" }),
      "203.0.113.10",
    );
    expect(badOrigin.status).toBe(403);
    expect(h.control.count()).toBe(0);
  });

  it("does not create a second tenant on a signed-in POST /login", async () => {
    const h = create({ memoryOnly: true });
    const { cookie } = await openCopy(h.app, "203.0.113.10");
    expect(h.control.count()).toBe(1);

    const second = await h.app.fetch(postForm("/login", { token: "unicorn-demo", next: "/panel/memory" }, { cookie }), "203.0.113.10");
    expect(second.status).toBe(303);
    expect(second.headers.get("location")).toBe("/panel/memory");
    expect(h.control.count()).toBe(1);
  });

  it("enforces the per-IP hourly limit on the 13th copy from one IP", async () => {
    const h = create({ memoryOnly: true, demoOptions: { perIpPerHour: 12 } });
    for (let i = 0; i < 12; i += 1) {
      const { response } = await openCopy(h.app, "198.51.100.7");
      expect(response.status, `attempt ${i + 1}`).toBe(303);
    }
    const thirteenth = await h.app.fetch(postForm("/login", { token: "unicorn-demo", next: "/panel" }), "198.51.100.7");
    expect(thirteenth.status).toBe(429);
    expect(await thirteenth.text()).toContain("Too many demo copies");
    expect(h.control.count()).toBe(12);

    // A different IP is still allowed.
    const otherIp = await openCopy(h.app, "198.51.100.8");
    expect(otherIp.response.status).toBe(303);
    expect(h.control.count()).toBe(13);
  }, 15_000);

  it("reaps expired copies after 24 h, deleting account, sessions, grants, and SQLite files", async () => {
    const h = create();
    const { cookie } = await openCopy(h.app, "203.0.113.20");
    const account = h.control.list()[0]!;
    const dbPath = path.join(h.dir, "tenants", `${account.id}.sqlite`);
    expect(existsSync(dbPath)).toBe(true);

    // Advance past 24 h and reap.
    h.setNow(new Date(h.getNow().getTime() + 24 * 60 * 60 * 1000 + 1_000));
    const removed = h.demo.reap();
    h.control.pruneSessions();

    expect(removed).toBe(1);
    expect(h.control.count()).toBe(0);
    expect(h.control.sessionAccount(cookie.split("=")[1]!)).toBeNull();
    expect(existsSync(dbPath)).toBe(false);
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(existsSync(`${dbPath}-shm`)).toBe(false);
    expect(h.demo.stats().trackedIps).toBe(0);
  });

  it("evicts the oldest copy when maxInstances is reached", async () => {
    const h = create({ demoOptions: { maxInstances: 2 } });
    await openCopy(h.app, "203.0.113.1");
    const firstId = h.control.list()[0]!.id;
    h.setNow(new Date(h.getNow().getTime() + 1_000));
    await openCopy(h.app, "203.0.113.2");
    h.setNow(new Date(h.getNow().getTime() + 2_000));
    await openCopy(h.app, "203.0.113.3");

    const ids = h.control.list().map((a) => a.id);
    expect(ids).toHaveLength(2);
    expect(ids).not.toContain(firstId);
    expect(existsSync(path.join(h.dir, "tenants", `${firstId}.sqlite`))).toBe(false);
  });

  it("locks down /signup, /account, /api/sources/moodle/session and reports mode=demo on /health", async () => {
    const h = create({ memoryOnly: true });
    const health = await (await h.app.fetch(new Request(`${ORIGIN}/health`))).json() as { status: string; mode: string };
    expect(health.status).toBe("ready");
    expect(health.mode).toBe("demo");

    const signupGet = await h.app.fetch(new Request(`${ORIGIN}/signup`));
    expect(signupGet.status).toBe(303);
    expect(signupGet.headers.get("location")).toBe("/login");

    const signupPost = await h.app.fetch(postForm("/signup", { email: "real@uni.edu", password: "correct-horse-1" }));
    expect(signupPost.status).toBe(400);
    expect(h.control.count()).toBe(0);

    const { cookie } = await openCopy(h.app);
    const account = h.control.list()[0]!;
    const accountPage = await h.app.fetch(new Request(`${ORIGIN}/account`, { headers: { cookie } }));
    expect(accountPage.status).toBe(303);
    expect(accountPage.headers.get("location")).toBe("/panel");

    const moodlePush = await h.app.fetch(
      new Request(`${ORIGIN}/api/sources/moodle/session`, {
        method: "POST",
        headers: { authorization: `Bearer ${h.control.personalToken(account)}`, "content-type": "application/json" },
        body: JSON.stringify({ session: "abc" }),
      }),
    );
    expect(moodlePush.status).toBe(404);
  });

  it("connects a real OAuth agent end-to-end, enforces 60/min MCP limit, and returns demo expiry message", async () => {
    const h = create({ memoryOnly: true });

    // Unauthenticated /authorize shows the demo door in bare pop-up layout.
    const unauthAuthz = await h.app.fetch(new Request(`${ORIGIN}/authorize?response_type=code&client_id=test`));
    expect(unauthAuthz.status).toBe(200);
    const unauthHtml = await unauthAuthz.text();
    expect(unauthHtml).toContain("An app wants to connect to your demo copy");
    expect(unauthHtml).toContain('value="unicorn-demo"');

    // Open two copies: A will connect via OAuth, B checks isolation.
    const { cookie: cookieA } = await openCopy(h.app, "203.0.113.31");
    await openCopy(h.app, "203.0.113.32");
    const [accountA, accountB] = h.control.list();

    // 1. Dynamic client registration (/register)
    const redirectUri = "https://claude.ai/api/mcp/auth_callback";
    const regRes = await h.app.fetch(
      new Request(`${ORIGIN}/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Claude",
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
      }),
    );
    expect(regRes.status).toBe(201);
    const client = (await regRes.json()) as { client_id: string };
    expect(client.client_id).toBeTruthy();

    // 2. PKCE S256 authorization code flow with demo session cookie
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const authUrl = `${ORIGIN}/authorize?response_type=code&client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=memory&state=st1&code_challenge=${challenge}&code_challenge_method=S256`;
    const consentRes = await h.app.fetch(new Request(authUrl, { headers: { cookie: cookieA } }));
    expect(consentRes.status).toBe(200);
    // Regression: Chromium enforces CSP `form-action` on 302 redirects after form POSTs;
    // `form-action 'self'` on /authorize silently blocks the cross-origin callback to claude.ai / ChatGPT.
    const consentCsp = consentRes.headers.get("content-security-policy") ?? "";
    expect(consentCsp).not.toContain("form-action 'self'");
    expect(consentCsp).toContain("frame-ancestors 'none'");
    const consentHtml = await consentRes.text();
    const handle = consentHtml.match(/name="handle" value="([^"]+)"/)?.[1];
    expect(handle).toBeTruthy();
    const consentCookies = consentRes.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");

    const approveRes = await h.app.fetch(
      postForm("/authorize", { handle: handle!, action: "approve" }, { cookie: `${cookieA}; ${consentCookies}` }),
    );
    expect(approveRes.status).toBe(302);
    const callbackUrl = new URL(approveRes.headers.get("location")!);
    const code = callbackUrl.searchParams.get("code");
    expect(code).toBeTruthy();

    // 3. Exchange code for OAuth access token
    const tokenRes = await h.app.fetch(
      new Request(`${ORIGIN}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: code!,
          redirect_uri: redirectUri,
          client_id: client.client_id,
          code_verifier: verifier,
        }).toString(),
      }),
    );
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as { access_token: string };
    expect(tokens.access_token).toBeTruthy();

    // 4. Call tools/list and add a memory entry through OAuth access token
    const toolsRes = await h.app.fetch(mcpCall(tokens.access_token, "tools/list", {}));
    expect(toolsRes.status).toBe(200);
    expect(await toolsRes.text()).toContain("\"name\":\"memory\"");

    const addRes = await h.app.fetch(
      mcpCall(tokens.access_token, "tools/call", {
        name: "memory",
        arguments: { target: "user", operations: [{ action: "add", content: "OAuth agent note 4242" }] },
      }),
    );
    expect(addRes.status).toBe(200);

    // Visible in copy A, not in copy B.
    const memA = await (await h.app.fetch(mcpCall(tokens.access_token, "tools/call", { name: "get_memory", arguments: {} }))).text();
    const memB = await (
      await h.app.fetch(mcpCall(h.control.personalToken(accountB!), "tools/call", { name: "get_memory", arguments: {} }))
    ).text();
    expect(memA).toContain("OAuth agent note 4242");
    expect(memB).not.toContain("OAuth agent note 4242");

    // 5. Per-tenant 60/min limit: 3 calls already made on copy A -> next 57 succeed, 61st gets 429.
    for (let i = 3; i < 60; i += 1) {
      const ok = await h.app.fetch(mcpCall(tokens.access_token, "tools/list", {}));
      expect(ok.status, `call ${i + 1}`).toBe(200);
    }
    const limited = await h.app.fetch(mcpCall(tokens.access_token, "tools/list", {}));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");

    // 6. After copy expiry + reap, OAuth token and personal token both get 401 with demo reconnect hint.
    h.setNow(new Date(h.getNow().getTime() + 24 * 60 * 60 * 1000 + 5_000));
    h.demo.reap();
    h.control.pruneSessions();

    const expiredOAuth = await h.app.fetch(mcpCall(tokens.access_token, "tools/list", {}));
    expect(expiredOAuth.status).toBe(401);
    const expiredBody = (await expiredOAuth.json()) as { error: string; error_description: string };
    expect(expiredBody.error).toBe("invalid_token");
    expect(expiredBody.error_description).toContain(`This demo copy has expired. Open ${ORIGIN} again and reconnect.`);

    const expiredPat = await h.app.fetch(mcpCall(h.control.personalToken(accountA!), "tools/list", {}));
    expect(expiredPat.status).toBe(401);
    const expiredPatBody = (await expiredPat.json()) as { error: string; error_description: string };
    expect(expiredPatBody.error).toBe("invalid_token");
    expect(expiredPatBody.error_description).toContain(`This demo copy has expired. Open ${ORIGIN} again and reconnect.`);

    // 7. Registered OAuth client also expires from KV after the TTL!
    expect(await h.control.kv().get(`client:${client.client_id}`)).toBeNull();
  });

  it("sweeps stale orphan tenant files while preserving fresh orphans and live copies", async () => {
    const h = create();
    await openCopy(h.app, "203.0.113.40");
    const liveAccount = h.control.list()[0]!;
    const tenantsDir = path.join(h.dir, "tenants");

    const oldOrphanId = "t" + "a".repeat(20);
    const freshOrphanId = "t" + "b".repeat(20);
    const oldFile = path.join(tenantsDir, `${oldOrphanId}.sqlite`);
    const oldWal = path.join(tenantsDir, `${oldOrphanId}.sqlite-wal`);
    const freshFile = path.join(tenantsDir, `${freshOrphanId}.sqlite`);

    writeFileSync(oldFile, "orphan");
    writeFileSync(oldWal, "wal");
    writeFileSync(freshFile, "fresh");

    const tenMinAgo = new Date(h.getNow().getTime() - 10 * 60 * 1000);
    const tenSecAgo = new Date(h.getNow().getTime() - 10 * 1000);
    utimesSync(oldFile, tenMinAgo, tenMinAgo);
    utimesSync(oldWal, tenMinAgo, tenMinAgo);
    utimesSync(freshFile, tenSecAgo, tenSecAgo);

    const swept = h.demo.sweepOrphans();
    expect(swept).toBe(1);
    expect(existsSync(oldFile)).toBe(false);
    expect(existsSync(oldWal)).toBe(false);
    expect(existsSync(freshFile)).toBe(true);
    expect(existsSync(path.join(tenantsDir, `${liveAccount.id}.sqlite`))).toBe(true);
  });

  it("evicts idle SQLite handles on scheduler tick and reopens cleanly on next request", async () => {
    const h = create();
    const { cookie } = await openCopy(h.app, "203.0.113.50");
    expect(h.tenants.openCount()).toBe(1);

    h.setNow(new Date(h.getNow().getTime() + 10 * 60 * 1000));
    await h.scheduler.tick();
    expect(h.tenants.openCount()).toBe(0);

    // Subsequent panel request transparently reopens the copy with seeded data intact.
    const res = await h.app.fetch(new Request(`${ORIGIN}/panel/api/bootstrap`, { headers: { cookie } }));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("FIT2004");
    expect(h.tenants.openCount()).toBe(1);
  });

  it("supports demo-seed through schedulerShim in demo mode", async () => {
    const h = create({ memoryOnly: true });
    await openCopy(h.app, "203.0.113.60");
    const account = h.control.list()[0]!;
    const env = h.tenants.env(account.id);
    const stub = env.SCHEDULER.get(env.SCHEDULER.idFromName("demo-seed"));
    const res = await stub.fetch(new Request("https://scheduler/demo-seed?at=2026-12-11T09:00:00.000Z", { method: "POST" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: number; seededAt: string };
    expect(body.items).toBeGreaterThan(0);
    expect(body.seededAt).toBe("2026-12-11T09:00:00.000Z");
  });

  it("serves static Next.js panel assets safely via directoryAssets and injects bootstrap", async () => {
    const webDir = makeTempDir();
    const outsideFile = path.join(tmpdir(), `unicorn-escape-${randomBytes(4).toString("hex")}.txt`);
    writeFileSync(outsideFile, "secret");
    cleanups.push(() => {
      rmSync(webDir, { recursive: true, force: true });
      rmSync(outsideFile, { force: true });
    });

    mkdirSync(path.join(webDir, "_next", "static", "chunks"), { recursive: true });
    mkdirSync(path.join(webDir, "panel"), { recursive: true });
    writeFileSync(path.join(webDir, "_next", "static", "chunks", "app.js"), "console.log('ok');");
    writeFileSync(path.join(webDir, "icon.svg"), "<svg></svg>");
    writeFileSync(path.join(webDir, "panel", "index.html"), "<!doctype html><html><head></head><body><div id='app'></div></body></html>");
    writeFileSync(path.join(webDir, "panel", "index.txt"), "rsc-payload");
    symlinkSync(outsideFile, path.join(webDir, "escape.txt"));

    const assets = directoryAssets(webDir);
    expect(isPublicAsset("/_next/static/chunks/app.js")).toBe(true);
    expect(isPublicAsset("/icon.svg")).toBe(true);
    expect(isPublicAsset("/panel/index.html")).toBe(false);

    const js = await assets.fetch(new Request(`${ORIGIN}/_next/static/chunks/app.js`));
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toContain("application/javascript");
    expect(js.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const etag = js.headers.get("etag")!;
    expect(etag).toBeTruthy();

    const notModified = await assets.fetch(new Request(`${ORIGIN}/_next/static/chunks/app.js`, { headers: { "if-none-match": etag } }));
    expect(notModified.status).toBe(304);

    const icon = await assets.fetch(new Request(`${ORIGIN}/icon.svg`));
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/svg+xml");
    expect(icon.headers.get("cache-control")).toBe("public, max-age=86400");

    const rsc = await assets.fetch(new Request(`${ORIGIN}/panel/index.txt`));
    expect(rsc.status).toBe(200);
    expect(rsc.headers.get("cache-control")).toBe("public, max-age=300");

    // 404 for missing file, directory, traversal, NUL, and escaping symlink.
    for (const badPath of ["/missing.js", "/panel", "/panel/", "/../package.json", "/%2e%2e/package.json", "/icon.svg%00", "/escape.txt"]) {
      const res = await assets.fetch(new Request(`${ORIGIN}${badPath}`));
      expect(res.status, badPath).toBe(404);
    }

    // End-to-end with hosted app in demo mode: public assets need no session; /panel hydrates SPA.
    const h = create({ memoryOnly: true, webDir });
    const pubJs = await h.app.fetch(new Request(`${ORIGIN}/_next/static/chunks/app.js`));
    expect(pubJs.status).toBe(200);

    const { cookie } = await openCopy(h.app);
    const spa = await h.app.fetch(new Request(`${ORIGIN}/panel`, { headers: { cookie } }));
    expect(spa.status).toBe(200);
    const spaHtml = await spa.text();
    expect(spaHtml).toContain('id="__unicorn_boot"');
    expect(spaHtml).toContain("FIT2004");
  });

  it("blocks all outbound fetch requests in demo mode including Web Push relay", async () => {
    const mocked = vi.fn(async () => new Response("ok", { status: 201 }));
    const original = globalThis.fetch;
    globalThis.fetch = mocked as unknown as typeof fetch;
    const restoreGuard = blockOutboundFetch();
    cleanups.push(() => {
      restoreGuard();
      globalThis.fetch = original;
    });

    await expect(fetch("http://169.254.169.254/latest/meta-data/")).rejects.toThrow(/disabled in demo mode/i);
    await expect(fetch("https://example.com/")).rejects.toThrow(/disabled in demo mode/i);
    await expect(fetch("https://fcm.googleapis.com/fcm/send/abc")).rejects.toThrow(/disabled in demo mode/i);
    await expect(fetch("https://web.push.apple.com/Q123")).rejects.toThrow(/disabled in demo mode/i);
    expect(mocked).not.toHaveBeenCalled();
  });

  it("enforces security hardening: logout CSRF, DCR /register limit, panel write limit, SQLite page quota, demo push block, and SQL memory-bomb guard", async () => {
    const h = create({ demoOptions: { registerPerIpPerHour: 2, panelWritesPerMinute: 2 } });
    const { cookie } = await openCopy(h.app, "203.0.113.80");
    const account = h.control.list()[0]!;

    // 1. SQLite tenant DB has hard max_page_count = 4096 (~16 MiB cap) and trusted_schema = OFF
    const env = h.tenants.env(account.id);
    const maxPages = await env.DB.prepare("PRAGMA max_page_count").first<{ max_page_count: number }>();
    expect(maxPages?.max_page_count).toBe(4096);
    const trusted = await env.DB.prepare("PRAGMA trusted_schema").first<{ trusted_schema: number }>();
    expect(trusted?.trusted_schema).toBe(0);

    // 2. POST /logout rejects cross-origin / missing-origin CSRF
    const badLogout = await h.app.fetch(
      new Request(`${ORIGIN}/logout`, { method: "POST", headers: { cookie, origin: "https://evil.example" } }),
    );
    expect(badLogout.status).toBe(403);
    const missingOriginLogout = await h.app.fetch(
      new Request(`${ORIGIN}/logout`, { method: "POST", headers: { cookie } }),
    );
    expect(missingOriginLogout.status).toBe(403);

    // 3. POST /register enforces per-IP hourly rate limit
    const regBody = JSON.stringify({
      client_name: "Bot",
      redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    for (let i = 0; i < 2; i += 1) {
      const ok = await h.app.fetch(
        new Request(`${ORIGIN}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: regBody }),
        "198.51.100.90",
      );
      expect(ok.status).toBe(201);
    }
    const blockedReg = await h.app.fetch(
      new Request(`${ORIGIN}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: regBody }),
      "198.51.100.90",
    );
    expect(blockedReg.status).toBe(429);
    expect(blockedReg.headers.get("retry-after")).toBe("3600");

    // 4. Demo mode blocks outbound notification test / push subscribe AND rate-limits /panel POST writes
    const boot = (await (await h.app.fetch(new Request(`${ORIGIN}/panel/api/bootstrap`, { headers: { cookie } }))).json()) as {
      meta: { csrf: string };
    };
    const pushSub = await h.app.fetch(
      postForm("/panel/notifications/push/subscribe", { csrf: boot.meta.csrf, subscription: "{}" }, { cookie }),
    );
    expect(pushSub.status).toBe(403);

    const testPush = await h.app.fetch(
      postForm("/panel/notifications/channel", { csrf: boot.meta.csrf, channel: "ntfy", action: "test" }, { cookie }),
    );
    expect(testPush.status).toBe(403);

    // 3rd POST write within 1 minute hits 429 (limit was set to 2)
    const throttledWrite = await h.app.fetch(
      postForm("/panel/notifications/prefs", { csrf: boot.meta.csrf }, { cookie }),
    );
    expect(throttledWrite.status).toBe(429);
    expect(throttledWrite.headers.get("retry-after")).toBe("60");

    // 5. Custom SQL guard blocks zeroblob / randomblob memory bombs
    expect(() => validateSql("SELECT zeroblob(1000000000) AS b FROM v_items", [])).toThrow(/not allowed/i);
    expect(() => validateSql("SELECT randomblob(1000000000) AS b FROM v_items", [])).toThrow(/not allowed/i);
  });

  it("prefers CF-Connecting-IP over X-Forwarded-For when trustProxy is enabled", () => {
    const req = {
      headers: {
        "cf-connecting-ip": "198.51.100.42",
        "x-forwarded-for": "172.68.1.2, 10.0.0.1",
      },
      socket: { remoteAddress: "127.0.0.1" },
    } as unknown as IncomingMessage;

    expect(clientIp(req, true)).toBe("198.51.100.42");
    expect(clientIp(req, false)).toBe("127.0.0.1");
  });

  it("defers unlinking a destroyed tenant until its active lease releases, and compacts control.sqlite", async () => {
    const h = create();
    await openCopy(h.app, "203.0.113.70");
    const account = h.control.list()[0]!;
    const dbPath = path.join(h.dir, "tenants", `${account.id}.sqlite`);

    // Hold a lease while removing the copy (simulating concurrent eviction/reap mid-request).
    const { env, release } = h.tenants.acquire(account.id);
    h.demo.remove(account.id, "evicted");
    expect(existsSync(dbPath)).toBe(true); // still leased
    const row = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    expect(row?.ok).toBe(1);

    release();
    expect(existsSync(dbPath)).toBe(false);
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(h.tenants.openCount()).toBe(0);

    // ControlStore runs incremental_vacuum + WAL checkpoint cleanly.
    expect(() => h.control.compact()).not.toThrow();
  });

  it("reuses a daily golden _demo-template.sqlite file across visitors and keeps it intact during sweepOrphans", async () => {
    const h = create();
    const templatePath = path.join(h.dir, "tenants", "_demo-template.sqlite");
    expect(existsSync(templatePath)).toBe(false);

    const first = await openCopy(h.app, "203.0.113.80");
    expect(first.response.status).toBe(303);
    expect(existsSync(templatePath)).toBe(true);
    expect(existsSync(`${templatePath}-wal`)).toBe(false);
    expect(existsSync(`${templatePath}-shm`)).toBe(false);

    // sweepOrphans MUST preserve _demo-template.sqlite even when it is old
    const ancient = new Date(h.getNow().getTime() - 48 * 60 * 60 * 1000);
    utimesSync(templatePath, ancient, ancient);
    expect(h.demo.sweepOrphans()).toBe(0);
    expect(existsSync(templatePath)).toBe(true);

    // Second visitor clones the golden template cleanly and gets an isolated seeded database
    const second = await openCopy(h.app, "203.0.113.81");
    expect(second.response.status).toBe(303);
    const bootRes = await h.app.fetch(new Request(`${ORIGIN}/panel/api/bootstrap`, { headers: { cookie: second.cookie } }));
    expect(bootRes.status).toBe(200);
    const boot = (await bootRes.json()) as { courses: string[]; meta: { demo: boolean } };
    expect(boot.meta.demo).toBe(true);
    expect(boot.courses).toContain("FIT2004");
  });

  it("protects in-flight provisioning demo copies from eviction/reap and cleans up partial state on failure", async () => {
    const h = create({ demoOptions: { maxInstances: 2 } });

    let releaseTemplate!: () => void;
    const templateStarted = new Promise<void>((resolve) => {
      const origBuild = h.tenants.buildDemoTemplateFile.bind(h.tenants);
      vi.spyOn(h.tenants, "buildDemoTemplateFile").mockImplementationOnce(async (filePath, at) => {
        resolve();
        await new Promise<void>((r) => {
          releaseTemplate = r;
        });
        return origBuild(filePath, at);
      });
    });

    // Visitor 1 & Visitor 2 start provisioning concurrently (fills maxInstances=2)
    const p1 = h.demo.open("203.0.113.91");
    await templateStarted;
    const p2 = h.demo.open("203.0.113.92");
    expect(h.control.list()).toHaveLength(2);
    const provisioningIds = h.control.list().map((a) => a.id);

    // Visitor 3 arrives while both slots are actively provisioning -> MUST NOT evict either; fails cleanly with DemoLimitError (429)
    await expect(h.demo.open("203.0.113.93")).rejects.toThrow(/opening at once/i);
    expect(h.control.list().map((a) => a.id)).toEqual(provisioningIds);

    // Even if reap() runs while accounts are still provisioning, they are protected
    expect(h.demo.reap()).toBe(0);
    expect(h.control.list()).toHaveLength(2);

    // Release template build -> both provisioning copies complete cleanly with working DBs
    releaseTemplate();
    const [res1, res2] = await Promise.all([p1, p2]);
    expect(existsSync(path.join(h.dir, "tenants", `${res1.account.id}.sqlite`))).toBe(true);
    expect(existsSync(path.join(h.dir, "tenants", `${res2.account.id}.sqlite`))).toBe(true);

    // If provisioning fails before session creation, account row & partial SQLite files are cleaned up
    const hFail = create({ demoOptions: { maxInstances: 2 } });
    vi.spyOn(hFail.tenants, "database").mockImplementationOnce(() => {
      throw new Error("simulated open failure");
    });
    await expect(hFail.demo.open("203.0.113.99")).rejects.toThrow("simulated open failure");
    expect(hFail.control.count()).toBe(0);
    const remainingTenantFiles = existsSync(path.join(hFail.dir, "tenants"))
      ? (await import("node:fs")).readdirSync(path.join(hFail.dir, "tenants")).filter((f) => f.startsWith("t"))
      : [];
    expect(remainingTenantFiles).toEqual([]);
  });
});
