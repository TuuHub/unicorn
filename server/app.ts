// The hosted, multi-tenant unicorn (ADR-0046) as one fetch handler, so it is testable without a
// socket. It is a thin shell around the unchanged Worker code:
//
//   /mcp                      the door — OAuth access token or personal access token → tenant →
//                             src/index.ts handleDoor with that tenant's Env
//   /authorize                sign in (in the connector's pop-up) → consent → grant for the tenant
//   /panel*, /settings*       signed-in session → src/index.ts defaultFetch with the tenant's Env,
//                             exactly the pages a self-deployed Worker serves behind Basic auth
//   /, /login, /signup, /account, /logout   the hosted-only pages (server/pages.ts)
//   /api/sources/moodle/session   lets `npm run moodle:push -- --hosted` deliver a fresh session
//
// One OAuth authorization server for the whole instance; a grant's user id is the tenant id, so
// a token can only ever reach the tenant that approved it.

import { handleDoor, defaultFetch } from "../src/index";
import { createOAuthProvider, type DoorProps, handleAuthorize, type OAuthServerEnv } from "../src/oauth-server";
import type { Env } from "../src/runtime/cycle";
import { computeCsrfToken } from "../src/settings";
import { D1SourceCredentialStore } from "../src/sources";
import { AccountError, type Account, type ControlStore } from "./control";
import { isPublicAsset } from "./assets";
import { DemoLimitError, type DemoInstances } from "./demo";
import { configureChrome, escapeHtml } from "../src/ui";
import { SERVICE_WORKER_PATH, serviceWorkerResponse } from "../src/panel-notifications";
import { renderAccountPage, renderAuthForm, renderDemoDoor, renderDemoPrivacyPage, renderLanding } from "./pages";
import type { TenantManager } from "./tenants";
import { buildInfo } from "../src/build-info";
import { versionInfo } from "../src/version";

export interface HostedConfig {
  publicUrl: string; // e.g. https://unicorn.example.com — every URL the server emits starts here
  operator: string; // shown on the landing page: who runs this instance
  repoUrl: string;
  signupOpen: boolean;
  signupCode?: string; // when set, sign-up requires it (an invite code)
  maxAccounts?: number;
  assets?: Fetcher; // optional static asset Fetcher serving dist/web
  demo?: DemoInstances; // enables per-visitor demo mode
  trustProxy?: boolean; // true when behind a trusted reverse proxy
}

export interface HostedDeps {
  control: ControlStore;
  tenants: TenantManager;
  config: HostedConfig;
  runCycle?: (env: Env) => Promise<unknown>;
  log?: (event: Record<string, unknown>) => void;
}

interface HostEnv extends OAuthServerEnv {
  OAUTH_PROVIDER?: import("@cloudflare/workers-oauth-provider").OAuthHelpers;
}

const MAX_OAUTH_CLIENTS = 100_000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const LOGIN_ATTEMPTS_MAX_KEYS = 10_000;
const HOSTED_REGISTER_WINDOW_MS = 60 * 60 * 1000;
const HOSTED_REGISTER_MAX_PER_IP = 60;

export function createHostedApp(deps: HostedDeps): { fetch(request: Request, ip?: string): Promise<Response> } {
  const { control, tenants, config } = deps;
  const demo = config.demo;
  const log = deps.log ?? ((event) => console.log(JSON.stringify(event)));
  const origin = new URL(config.publicUrl).origin;
  const secure = origin.startsWith("https://");
  const cookieName = secure ? "__Host-unicorn_session" : "unicorn_session";
  const attempts = new Map<string, { count: number; resetAt: number }>();
  const hostedRegisterHits = new Map<string, { count: number; resetAt: number }>();
  const demoExpiredDescription = `This demo copy has expired. Open ${origin} again and reconnect.`;

  function proxyDemoSessionId(request: Request): string | null {
    if (!config.trustProxy) return null;
    const raw = request.headers.get("x-unicorn-demo-sid")?.trim() ?? "";
    return /^[0-9a-f]{8,16}$/.test(raw) ? raw : null;
  }

  const hostEnv: HostEnv = {
    // The provider only touches OAUTH_KV; DB/ADMIN_TOKEN/MCP_TOKEN belong to tenants, not the host.
    DB: undefined as unknown as D1Database,
    ADMIN_TOKEN: "",
    MCP_TOKEN: "",
    OAUTH_KV: control.kv(),
  };

  // Every page after sign-in is the shared panel; on this server its Setup group ends in Account,
  // not a self-deployed Worker's Deployment page. In demo mode Account is hidden (visitors have
  // ephemeral accounts that vanish automatically after their TTL).
  if (demo) {
    configureChrome({
      setupNav: [{ path: "/settings", label: "Sources", icon: "sources" }],
      brandHref: "/panel",
      instanceLabel: "Demo",
      footNote: "A demo copy just for you, with made-up data. It is deleted after a day.",
    });
  } else {
    configureChrome({
      setupNav: [
        { path: "/settings", label: "Sources", icon: "sources" },
        { path: "/account", label: "Account", icon: "account" },
      ],
      brandHref: "/panel",
      instanceLabel: "Hosted",
      footNote: `Hosted by ${escapeHtml(config.operator)}. Your data sits on their server; source tokens are encrypted.`,
    });
  }

  // Holds a tenant SQLite handle lease for both the request and any waitUntil
  // callbacks scheduled during it, so LRU eviction never closes an active DB.
  async function withLeasedTenant<T>(
    tenantId: string,
    ctx: ExecutionContext,
    fn: (tenantEnv: Env, leasedCtx: ExecutionContext) => Promise<T>,
  ): Promise<T> {
    const { env: tenantEnv, release } = tenants.acquire(tenantId);
    let pendingWaitUntil = 0;
    let requestDone = false;
    const maybeRelease = () => {
      if (requestDone && pendingWaitUntil === 0) {
        release();
      }
    };
    const leasedCtx = {
      ...ctx,
      waitUntil(promise: Promise<unknown>) {
        pendingWaitUntil += 1;
        const tracked = Promise.resolve(promise).finally(() => {
          pendingWaitUntil -= 1;
          maybeRelease();
        });
        ctx.waitUntil(tracked);
      },
      passThroughOnException() {
        ctx.passThroughOnException();
      },
      props: ctx.props,
    } as ExecutionContext;
    try {
      return await fn(tenantEnv, leasedCtx);
    } finally {
      requestDone = true;
      maybeRelease();
    }
  }

  const doorHandler = async (request: Request, _env: HostEnv, ctx: ExecutionContext): Promise<Response> => {
    const props = (ctx as unknown as { props?: DoorProps }).props;
    const account = props?.subject ? control.get(props.subject) : null;
    if (!account) {
      return Response.json(
        { error: "invalid_token", error_description: demo ? demoExpiredDescription : "This unicorn account no longer exists." },
        { status: 401 },
      );
    }
    if (demo && demo.isExpired(account)) {
      demo.remove(account.id, "expired");
      return Response.json({ error: "invalid_token", error_description: demoExpiredDescription }, { status: 401 });
    }
    if (demo && !demo.allowMcpCall(account.id)) {
      return Response.json(
        {
          error: "rate_limited",
          error_description: `Demo rate limit reached (${demo.options.mcpPerMinute} calls per minute). Wait a moment and try again.`,
        },
        { status: 429, headers: { "retry-after": "60" } },
      );
    }
    return withLeasedTenant(account.id, ctx, (tenantEnv, leasedCtx) => handleDoor(request, tenantEnv, leasedCtx));
  };

  const pageHandler = async (request: Request, env: HostEnv, ctx: ExecutionContext): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname;
    if (config.assets && (request.method === "GET" || request.method === "HEAD") && isPublicAsset(path)) {
      return config.assets.fetch(request);
    }
    if ((request.method === "GET" || request.method === "HEAD") && path === "/health") {
      return Response.json(
        { status: "ready", ...versionInfo(buildInfo()), mode: demo ? "demo" : "hosted", accounts: control.count() },
        { headers: { "cache-control": "public, max-age=5" } },
      );
    }
    if ((request.method === "GET" || request.method === "HEAD") && path === SERVICE_WORKER_PATH) {
      return serviceWorkerResponse(request);
    }

    const sessionCookie = readCookie(request, cookieName);
    let account = control.sessionAccount(sessionCookie);
    if (account && demo && demo.isExpired(account)) {
      demo.remove(account.id, "expired");
      account = null;
    }

    if ((request.method === "GET" || request.method === "HEAD") && path === "/") {
      // What unicorn is lives on unicorn.tuuhub.com; this instance's front door is its sign-in.
      if (account) return redirect("/panel");
      if (demo) return redirect("/login?next=%2Fpanel");
      return renderLanding({ ...instanceInfo(), signupOpen: signupAllowed(), needsCode: Boolean(config.signupCode) });
    }
    if ((request.method === "GET" || request.method === "HEAD") && path === "/privacy") {
      const sid = proxyDemoSessionId(request) ?? (account && demo ? control.publicSessionHandle(account.id) : null);
      return renderDemoPrivacyPage({ sessionId: sid, operator: config.operator, repoUrl: config.repoUrl });
    }
    if (path === "/login" || path === "/signup") {
      if (demo) return handleDemoDoor(request, url, path === "/signup", account, Boolean(sessionCookie));
      return handleAuthPage(request, url, path === "/signup" ? "signup" : "login", account, Boolean(sessionCookie));
    }
    if (path === "/logout" && request.method === "POST") {
      if (request.headers.get("origin") !== origin) return new Response("Invalid request origin.", { status: 403 });
      if (sessionCookie) control.deleteSession(sessionCookie);
      return redirect("/", clearCookie(), true);
    }
    if (path === "/authorize") {
      if (!account) {
        if (request.method !== "GET") return new Response("Sign in first.", { status: 401 });
        if (demo) {
          return renderDemoDoor({
            next: path + url.search,
            token: demo.token,
            popup: true,
            sessionId: proxyDemoSessionId(request),
          });
        }
        return renderAuthForm({ mode: "login", next: path + url.search, signupOpen: signupAllowed(), needsCode: Boolean(config.signupCode), popup: true });
      }
      return handleAuthorize(request, env.OAUTH_PROVIDER!, account.id);
    }
    if (path === "/api/sources/moodle/session" && request.method === "POST") {
      if (demo) return Response.json({ error: "not_available" }, { status: 404 });
      return handleMoodlePush(request);
    }
    if (path === "/account" || path.startsWith("/account/")) {
      if (demo) return redirect("/panel");
      if (!account) return redirect(`/login?next=${encodeURIComponent(path)}`);
      return handleAccount(request, url, account);
    }
    if (path === "/panel" || path.startsWith("/panel/") || path === "/settings" || path.startsWith("/settings/")) {
      if (!account) {
        return request.method === "GET" ? redirect(`/login?next=${encodeURIComponent(path + url.search)}`) : new Response("Sign in first.", { status: 401 });
      }
      if (demo && request.method === "POST" && !demo.allowPanelWrite(account.id)) {
        const message = `Demo write rate limit reached (${demo.options.panelWritesPerMinute} writes per minute). Wait a moment and try again.`;
        const wantsJson = request.headers.get("x-unicorn-ajax") === "1" || (request.headers.get("accept") ?? "").includes("application/json");
        return wantsJson
          ? Response.json({ ok: false, error: message }, { status: 429, headers: { "retry-after": "60" } })
          : new Response(message, { status: 429, headers: { "retry-after": "60" } });
      }
      return withLeasedTenant(account.id, ctx, async (baseEnv, leasedCtx) => {
        const proxySid = demo ? proxyDemoSessionId(request) : null;
        const tenantEnv = {
          ...baseEnv,
          OAUTH_PROVIDER: env.OAUTH_PROVIDER,
          ...(proxySid ? { DEMO_SESSION_ID: proxySid } : {}),
        } as Env;
        return defaultFetch(await withBasicAuth(request, tenantEnv.ADMIN_TOKEN), tenantEnv, leasedCtx);
      });
    }
    if (path === "/mcp/admin") {
      return Response.json({ error: "not_available", hint: "The admin MCP is available on self-deployed Workers only." }, { status: 404 });
    }
    return new Response("Not found.", { status: 404 });
  };

  const provider = createOAuthProvider<HostEnv>(hostEnv, origin, doorHandler, pageHandler, {
    maxClients: demo ? demo.options.maxOAuthClients : MAX_OAUTH_CLIENTS,
    clientIdMetadataDocuments: false,
    autoConnect: false,
    ...(demo ? { clientRegistrationTTL: Math.max(60, Math.ceil(demo.ttlMs / 1000)) } : {}),
    resolveBearer: async (token) => {
      const owner = control.resolvePersonalToken(token);
      if (!owner) return null;
      if (demo && demo.isExpired(owner)) {
        demo.remove(owner.id, "expired");
        return null;
      }
      return { subject: owner.id, via: "mcp_token", clientName: undefined };
    },
  });

  function instanceInfo() {
    return { operator: config.operator, accounts: control.count(), repoUrl: config.repoUrl };
  }

  function signupAllowed(): boolean {
    return config.signupOpen && (config.maxAccounts === undefined || control.count() < config.maxAccounts);
  }

  async function handleDemoDoor(request: Request, url: URL, isSignupPath: boolean, account: Account | null, hadSessionCookie: boolean): Promise<Response> {
    const activeDemo = demo!;
    const next = safeNext(url.searchParams.get("next"));
    const popup = next.startsWith("/authorize");
    if (request.method === "GET") {
      if (account) return redirect(next);
      if (isSignupPath) return redirect(next === "/panel" ? "/login" : `/login?next=${encodeURIComponent(next)}`);
      return renderDemoDoor({
        next,
        token: activeDemo.token,
        popup,
        sessionId: proxyDemoSessionId(request),
      });
    }
    if (request.method !== "POST") return new Response("Method not allowed.", { status: 405 });
    if (request.headers.get("origin") !== origin) return new Response("Invalid request origin.", { status: 403 });
    const form = await request.formData();
    const formNext = safeNext(String(form.get("next") ?? ""));
    const formPopup = formNext.startsWith("/authorize");
    if (account) return redirect(formNext === "/" ? "/panel" : formNext);
    const submittedToken = String(form.get("token") ?? "").trim();
    if (!activeDemo.verifyToken(submittedToken)) {
      return renderDemoDoor({
        next: formNext,
        token: activeDemo.token,
        popup: formPopup,
        sessionId: proxyDemoSessionId(request),
        error: "That demo token is not valid. Use the pre-filled token to open a demo copy.",
      });
    }
    const ip = request.headers.get("x-unicorn-client-ip") ?? "unknown";
    try {
      const { account: created } = await activeDemo.open(ip);
      try {
        return startSession(created.id, formNext === "/" ? "/panel" : formNext, activeDemo.ttlMs, hadSessionCookie);
      } catch (error) {
        activeDemo.remove(created.id, "seed_failed");
        throw error;
      }
    } catch (error) {
      if (error instanceof DemoLimitError) {
        return renderDemoDoor({
          next: formNext,
          token: activeDemo.token,
          popup: formPopup,
          sessionId: proxyDemoSessionId(request),
          error: error.message,
          status: 429,
        });
      }
      throw error;
    }
  }

  async function handleAuthPage(request: Request, url: URL, mode: "login" | "signup", account: Account | null, hadSessionCookie: boolean): Promise<Response> {
    const next = safeNext(url.searchParams.get("next"));
    const popup = next.startsWith("/authorize");
    const base = { next, signupOpen: signupAllowed(), needsCode: Boolean(config.signupCode), popup, instance: instanceInfo() };
    if (request.method === "GET") {
      if (account) return redirect(next);
      if (mode === "signup" && !signupAllowed()) return redirect(`/login?next=${encodeURIComponent(next)}`);
      return renderAuthForm({ mode, ...base });
    }
    if (request.method !== "POST") return new Response("Method not allowed.", { status: 405 });
    if (request.headers.get("origin") !== origin) return new Response("Invalid request origin.", { status: 403 });
    const form = await request.formData();
    const email = String(form.get("email") ?? "");
    const password = String(form.get("password") ?? "");
    const formNext = safeNext(String(form.get("next") ?? ""));
    const formBase = { ...base, next: formNext, popup: formNext.startsWith("/authorize"), email };
    if (mode === "signup") {
      if (!signupAllowed()) return renderAuthForm({ mode, ...formBase, error: "Sign-up is closed on this instance." });
      if (config.signupCode && String(form.get("code") ?? "").trim() !== config.signupCode) {
        return renderAuthForm({ mode, ...formBase, error: "That invite code is not valid." });
      }
      try {
        const created = await control.createAccount(email, password);
        tenants.database(created.id); // create and migrate the tenant database now
        log({ event: "account_created", tenant: created.id });
        return startSession(created.id, formNext === "/" ? "/panel" : formNext, undefined, hadSessionCookie);
      } catch (error) {
        if (error instanceof AccountError) return renderAuthForm({ mode, ...formBase, error: error.message });
        throw error;
      }
    }
    const ip = request.headers.get("x-unicorn-client-ip") ?? "unknown";
    if (!allowAttempt(ip)) {
      return renderAuthForm({ mode, ...formBase, error: "Too many sign-in attempts. Wait a few minutes and try again." });
    }
    const verified = await control.verifyLogin(email, password);
    if (!verified) return renderAuthForm({ mode, ...formBase, error: "Email or password is incorrect." });
    return startSession(verified.id, formNext === "/" ? "/panel" : formNext, undefined, hadSessionCookie);
  }

  function allowAttempt(ip: string): boolean {
    const now = Date.now();
    const entry = attempts.get(ip);
    if (!entry || entry.resetAt < now) {
      if (attempts.size >= LOGIN_ATTEMPTS_MAX_KEYS) {
        for (const [k, v] of attempts) {
          if (v.resetAt < now) attempts.delete(k);
        }
        if (attempts.size >= LOGIN_ATTEMPTS_MAX_KEYS) {
          const oldest = attempts.keys().next().value;
          if (oldest !== undefined) attempts.delete(oldest);
        }
      }
      attempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
      return true;
    }
    entry.count += 1;
    return entry.count <= LOGIN_MAX_ATTEMPTS;
  }

  function allowHostedRegister(ip: string): boolean {
    const now = Date.now();
    const entry = hostedRegisterHits.get(ip);
    if (!entry || entry.resetAt < now) {
      if (hostedRegisterHits.size >= LOGIN_ATTEMPTS_MAX_KEYS) {
        for (const [k, v] of hostedRegisterHits) {
          if (v.resetAt < now) hostedRegisterHits.delete(k);
        }
        if (hostedRegisterHits.size >= LOGIN_ATTEMPTS_MAX_KEYS) {
          const oldest = hostedRegisterHits.keys().next().value;
          if (oldest !== undefined) hostedRegisterHits.delete(oldest);
        }
      }
      hostedRegisterHits.set(ip, { count: 1, resetAt: now + HOSTED_REGISTER_WINDOW_MS });
      return true;
    }
    entry.count += 1;
    return entry.count <= HOSTED_REGISTER_MAX_PER_IP;
  }

  function startSession(accountId: string, next: string, ttlMs?: number, clearCache = false): Response {
    const { token, expiresAt } = control.createSession(accountId, ttlMs);
    const cookie = `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Expires=${expiresAt.toUTCString()}${secure ? "; Secure" : ""}`;
    return redirect(next, cookie, clearCache);
  }

  function clearCookie(): string {
    return `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
  }

  async function handleAccount(request: Request, url: URL, account: Account): Promise<Response> {
    const adminToken = control.tenantAdminToken(account.id);
    const csrf = await computeCsrfToken(adminToken);
    if (request.method === "GET" && url.pathname === "/account") {
      const notice = url.searchParams.get("rotated") ? "Token rotated. Update any client that used the old one." : undefined;
      return renderAccountPage({ email: account.email, createdAt: account.createdAt, csrf, notice });
    }
    if (request.method !== "POST") return new Response("Method not allowed.", { status: 405 });
    if (request.headers.get("origin") !== origin) return new Response("Invalid request origin.", { status: 403 });
    const form = await request.formData();
    if (String(form.get("csrf") ?? "") !== csrf) return new Response("Invalid form token.", { status: 403 });
    if (url.pathname === "/account/rotate-token") {
      control.rotateToken(account.id);
      return redirect("/account?rotated=1");
    }
    if (url.pathname === "/account/delete") {
      if (String(form.get("confirm") ?? "").trim().toLowerCase() !== account.email) {
        return renderAccountPage({ email: account.email, createdAt: account.createdAt, csrf, error: "The email you typed does not match this account." });
      }
      control.deleteAccount(account.id);
      tenants.destroy(account.id);
      log({ event: "account_deleted", tenant: account.id });
      return redirect("/", clearCookie(), true);
    }
    return new Response("Not found.", { status: 404 });
  }

  // `npm run moodle:push -- --hosted <url> --token <personal token>` posts a MoodleSession cookie
  // here after a local Okta login, the hosted counterpart of `wrangler secret put MOODLE_SESSION`.
  async function handleMoodlePush(request: Request): Promise<Response> {
    const header = request.headers.get("authorization") ?? "";
    const owner = header.startsWith("Bearer ") ? control.resolvePersonalToken(header.slice(7)) : null;
    if (!owner) return Response.json({ error: "unauthorized" }, { status: 401 });
    let body: { session?: unknown; baseUrl?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return Response.json({ error: "invalid_json" }, { status: 400 });
    }
    const session = typeof body.session === "string" ? body.session.trim() : "";
    if (!session || session.length > 4096) return Response.json({ error: "invalid_session" }, { status: 400 });
    return tenants.withEnv(owner.id, async (env) => {
      const store = new D1SourceCredentialStore(env.DB, env.ADMIN_TOKEN);
      const existing = await store.get("moodle");
      const savedUrl = existing.status === "ok" ? existing.fields.baseUrl : undefined;
      const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim() : savedUrl || env.MOODLE_BASE_URL;
      if (!baseUrl || !URL.canParse(baseUrl) || new URL(baseUrl).protocol !== "https:") {
        return Response.json({ error: "invalid_base_url" }, { status: 400 });
      }
      await store.save("moodle", { ...(existing.status === "ok" ? existing.fields : {}), baseUrl, session });
      log({ event: "moodle_session_pushed", tenant: owner.id });
      return Response.json({ ok: true, baseUrl });
    });
  }

  return {
    async fetch(request: Request, ip?: string): Promise<Response> {
      let tagged = request;
      if (ip || request.headers.has("x-unicorn-client-ip")) {
        const headers = new Headers(request.headers);
        headers.delete("x-unicorn-client-ip");
        if (ip) headers.set("x-unicorn-client-ip", ip);
        tagged = new Request(request, { headers });
      }
      const ctx = executionContext(log);
      const pathname = new URL(request.url).pathname;
      if (request.method === "POST" && pathname === "/register") {
        const callerIp = tagged.headers.get("x-unicorn-client-ip") ?? "unknown";
        const allowed = demo ? demo.allowRegister(callerIp) : allowHostedRegister(callerIp);
        if (!allowed) {
          return Response.json(
            {
              error: "rate_limited",
              error_description: "Too many OAuth client registrations from this network. Wait a bit and try again.",
            },
            { status: 429, headers: { "retry-after": "3600" } },
          );
        }
      }
      try {
        const response = await provider.fetch(tagged, hostEnv, ctx);
        // When a demo copy expires its grants and tokens are deleted, so the OAuth provider
        // rejects the bearer with 401 invalid_token before reaching doorHandler. Reword the
        // error_description so the agent can tell the visitor how to reconnect, while keeping
        // the standard WWW-Authenticate discovery header intact.
        if (
          demo &&
          response.status === 401 &&
          pathname === "/mcp" &&
          /^Bearer\s+/i.test(request.headers.get("authorization") ?? "")
        ) {
          const headers = new Headers(response.headers);
          headers.set("content-type", "application/json");
          headers.delete("content-length");
          return new Response(
            JSON.stringify({ error: "invalid_token", error_description: demoExpiredDescription }),
            { status: 401, headers },
          );
        }
        return response;
      } catch (error) {
        log({ event: "request_failed", path: pathname, message: error instanceof Error ? error.message : String(error) });
        return Response.json({ error: "internal_error" }, { status: 500 });
      }
    },
  };
}

function executionContext(log: (event: Record<string, unknown>) => void): ExecutionContext {
  return {
    waitUntil(promise: Promise<unknown>) {
      promise.catch((error) => log({ event: "background_failed", message: error instanceof Error ? error.message : String(error) }));
    },
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext;
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=") || null;
  }
  return null;
}

function redirect(location: string, cookie?: string, clearCache = false): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  if (cookie) {
    headers.append("set-cookie", cookie);
  }
  if (clearCache) {
    // Evict HTTP caches & speculation-rules prefetches on logout, account delete, or account switch.
    headers.set("clear-site-data", '"cache"');
  }
  return new Response(null, { status: 303, headers });
}

function safeNext(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\") || /[\u0000-\u001f\u007f]/.test(value)) return "/panel";
  return value;
}

// The tenant's pages are the Worker's own, which authenticate with Basic auth against ADMIN_TOKEN.
// The session already proved who this is; hand the Worker code the credential it expects.
async function withBasicAuth(request: Request, adminToken: string): Promise<Request> {
  const headers = new Headers(request.headers);
  headers.set("authorization", `Basic ${btoa(`unicorn:${adminToken}`)}`);
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  return new Request(request.url, { method: request.method, headers, body: hasBody ? await request.arrayBuffer() : undefined, redirect: "manual" });
}
