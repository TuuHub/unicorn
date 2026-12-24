// The Worker: routes, sign-in and the bindings each part gets. `/mcp` is the campus pass
// (src/pass), `/panel` the student's side of it, `/settings` the panel's JSON for sources and
// preferences.

import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { ACCESS_LOGIN_PATH, ACCESS_SETTINGS_KEY, loadAccessConfig, parseAccessConfig } from "./access";
import { TOKEN_URL } from "./access-setup";
import { handleAccessLogin, handleLogin, handleLogout, requireAdmin } from "./admin-auth";
import { noteBuild } from "./build-info";
import { createBrowserRunLogin } from "./moodle-browser";
import { createOAuthProvider, DOOR_PATH, type DoorProps, handleAuthorize, handleRevokeApp, listConnectedApps } from "./oauth-server";
import { handlePanel, type PanelRuntime } from "./panel";
import { servePanelSpa } from "./panel-api";
import { SERVICE_WORKER_PATH, serviceWorkerResponse } from "./panel-notifications";
import { runHeld } from "./pass/act";
import { actorFromUserAgent } from "./pass/agent-log";
import { readCatalogFile, readData } from "./pass/catalog-tools";
import { workersAiText } from "./pass/file-text";
import { KeptLists } from "./pass/lists";
import { handlePassRequest, passTreeDeps } from "./pass/server";
import { passConfiguredSources } from "./pass/sources";
import { TRANSFER_PREFIX, Transfers } from "./pass/transfers";
import { PASS_SOURCES, Upstream, type PassSource } from "./pass/upstream";
import { EdPlugin } from "./plugins/campus/ed-plugin";
import { HourlySync, runCycle, type CycleResult, type Env } from "./runtime/cycle";
import { type AppSettings, constantTimeEqual, D1SettingsRepository, type LastCycleInfo, parseSettings } from "./settings";
import { handleSettings } from "./settings-api";
import { buildSourcePlugins, D1SourceCredentialStore, itemCountsByPlugin, resolveEdCredentials } from "./sources";
import { versionInfo } from "./version";

type Background = (promise: Promise<unknown>) => void;

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status });
}

function backgroundOf(context: ExecutionContext | undefined): Background | undefined {
  return typeof context?.waitUntil === "function" ? (promise) => context.waitUntil(promise) : undefined;
}

// --- the scheduler ---------------------------------------------------------------------------

/** Requests to it carry this address, which no request from outside can have. */
const SCHEDULER_ORIGIN = "https://scheduler";

function schedulerStub(env: Env): DurableObjectStub {
  return env.SCHEDULER.get(env.SCHEDULER.idFromName("primary"));
}

/** Is the hourly alarm set? A failure reads as "no" rather than throwing. */
async function schedulerRunning(env: Env): Promise<boolean> {
  try {
    const response = await schedulerStub(env).fetch(new Request(`${SCHEDULER_ORIGIN}/status`));
    return ((await response.json()) as { scheduled?: boolean }).scheduled === true;
  } catch {
    return false;
  }
}

async function startScheduler(env: Env): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await schedulerStub(env).fetch(new Request(`${SCHEDULER_ORIGIN}/start`, { method: "POST" }));
    return response.ok ? { ok: true } : { ok: false, error: `scheduler responded ${response.status}` };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "start_failed" };
  }
}

/** The summary runtime/cycle.ts writes after each sync; a missing or unreadable row is "never". */
function parseLastCycle(raw: string | undefined): LastCycleInfo {
  if (!raw) return { at: null, byPlugin: {} };
  try {
    const cycle = JSON.parse(raw) as CycleResult;
    return {
      at: cycle.at ?? null,
      byPlugin: Object.fromEntries((cycle.sources ?? []).map((source) => [source.plugin, { lastSyncAt: source.lastSyncAt, lastError: source.lastError }])),
    };
  } catch {
    return { at: null, byPlugin: {} };
  }
}

/** The settings rows a page needs, in one read. */
async function readSettingRows(db: D1Database, keys: string[]): Promise<Map<string, string>> {
  const rows = await db
    .prepare(`SELECT key, value_json FROM settings WHERE key IN (${keys.map(() => "?").join(", ")})`)
    .bind(...keys)
    .all<{ key: string; value_json: string }>();
  return new Map(rows.results.map((row) => [row.key, row.value_json]));
}

// Bearer routes compare against the secret in constant time so a response-timing
// oracle cannot recover the token byte by byte.
function bearerOk(request: Request, token: string | undefined): boolean {
  const header = request.headers.get("authorization");
  if (!token || !header?.startsWith("Bearer ")) {
    return false;
  }
  return constantTimeEqual(header.slice(7), token);
}

// --- the pass --------------------------------------------------------------------------------

// Matches @modelcontextprotocol/sdk's DEFAULT_MAX_REQUEST_BODY_SIZE (4 MiB).
const MAX_BODY_BYTES = 4 * 1024 * 1024;

async function readBoundedText(
  request: Request,
  maxBytes: number,
): Promise<{ tooLarge: true } | { tooLarge: false; text: string }> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { tooLarge: true };
  }
  if (request.body === null) {
    return { tooLarge: false, text: "" };
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { tooLarge: true };
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  return { tooLarge: false, text: text + decoder.decode() };
}

/** What the pass works with: the sign-ins and settings as they are now, and who is asking. */
async function passDepsFor(env: Env, origin: string, caller: { actor: string | null; via: string | null }) {
  const credentials = new D1SourceCredentialStore(env.DB, env.ADMIN_TOKEN);
  const [settings, configuredSources] = await Promise.all([new D1SettingsRepository(env.DB).get(), passConfiguredSources(env, credentials)]);
  return {
    db: env.DB,
    env,
    credentials,
    origin,
    timeZone: settings.timezone,
    disabledSources: settings.disabledSources,
    configuredSources,
    transfers: new Transfers({ db: env.DB, files: env.OAUTH_KV, origin }),
    lists: new KeptLists(env.DB),
    caller,
  };
}

// /mcp. The OAuthProvider wrapping this Worker has already checked the bearer (the static
// MCP_TOKEN or an OAuth access token, see oauth-server.ts), so this never does it again.
async function handleMcp(request: Request, env: Env, context: ExecutionContext): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
      status: 405,
      headers: { "content-type": "application/json", allow: "POST" },
    });
  }
  const body = await readBoundedText(request, MAX_BODY_BYTES);
  if (body.tooLarge) {
    return json({ jsonrpc: "2.0", error: { code: -32000, message: `Payload Too Large: Request body must not exceed ${MAX_BODY_BYTES} bytes` }, id: null }, 413);
  }
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(body.text);
  } catch {
    // The transport gets the raw text below and answers with its standard JSON-RPC parse error.
  }
  const props = (context as unknown as { props?: Partial<DoorProps> }).props ?? {};
  const deps = await passDepsFor(env, new URL(request.url).origin, {
    // Older grants carry no client name; the User-Agent then says who is calling.
    actor: props.clientName ?? actorFromUserAgent(request.headers.get("user-agent")),
    via: props.via ?? null,
  });
  const forwarded = parsedBody === undefined ? new Request(request.url, { method: request.method, headers: request.headers, body: body.text }) : request;
  return handlePassRequest(forwarded, parsedBody, {
    ...deps,
    shape: env.PASS_SHAPE === "catalog" ? "catalog" : "tree",
    ...(/^unicorn-cli\//.test(request.headers.get("user-agent") ?? "") ? { surface: "terminal" as const } : {}),
    ...(env.AI ? { readText: workersAiText(env.AI) } : {}),
  });
}

/** A one-time file link (transfers.ts). The link is its own authorization, so no sign-in is asked for. */
async function handleTransferLink(request: Request, env: Env, origin: string): Promise<Response> {
  const transfers = new Transfers({ db: env.DB, files: env.OAUTH_KV, origin });
  return transfers.handle(request, async (call) => readCatalogFile(call, new Upstream(await passDepsFor(env, origin, { actor: "A file link", via: null }))));
}

/** Runs an agent action the student approved on the panel, with the sign-ins saved now. */
function passActionRunner(env: Env, origin: string) {
  return async (payload: Record<string, unknown>) => {
    const deps = await passDepsFor(env, origin, { actor: "You, on the panel", via: null });
    const tree = passTreeDeps(deps, new Upstream(deps), async () => ({ content: [], isError: true }));
    return runHeld({ source: payload.source as PassSource, op: String(payload.op ?? ""), args: (payload.args ?? {}) as Record<string, unknown> }, tree);
  };
}

/** Reads a site's lists that are in use again, each from the site itself. */
async function refreshLists(env: Env, source: PassSource): Promise<Response> {
  const { lists, ...deps } = await passDepsFor(env, SCHEDULER_ORIGIN, { actor: null, via: null });
  const upstream = new Upstream(deps);
  return json(await lists.refresh(source, (op, args) => readData(source, op, args, upstream)));
}

// --- the panel -------------------------------------------------------------------------------

/** Everything a panel request can need. Reads run together, and only the ones the path uses. */
export async function buildPanelRuntime(env: Env, oauthHelpers: OAuthHelpers | undefined, origin: string, path: string, method = "GET"): Promise<PanelRuntime> {
  const page = method === "GET" && (path === "/panel/api/bootstrap" || !path.startsWith("/panel/api/"));
  const connect = path === "/panel/api/connect";
  const credentials = new D1SourceCredentialStore(env.DB, env.ADMIN_TOKEN);
  const [rows, plugins, itemCounts, grants, running, ed] = await Promise.all([
    readSettingRows(env.DB, ["app", ...(page ? ["last_cycle", ACCESS_SETTINGS_KEY] : [])]).catch(() => null),
    page ? buildSourcePlugins(env, credentials).catch(() => []) : [],
    page ? itemCountsByPlugin(env.DB).catch((): Record<string, number> => ({})) : {},
    connect && oauthHelpers ? listConnectedApps(oauthHelpers).catch(() => []) : [],
    page ? schedulerRunning(env) : true,
    path.startsWith("/panel/api/ed/") ? credentials.get("ed").then((lookup) => resolveEdCredentials(env, lookup)).catch(() => null) : null,
  ]);
  const settings = settingsFromRow(rows?.get("app"));
  return {
    db: env.DB,
    adminToken: env.ADMIN_TOKEN,
    timezone: settings.timezone,
    gradeScale: settings.gradeScale,
    askClient: settings.askClient ?? null,
    lastCycle: parseLastCycle(rows?.get("last_cycle")),
    itemCounts,
    configuredSources: plugins.length,
    schedulerRunning: running,
    doorUrl: new URL("/mcp", origin).toString(),
    bearerToken: env.MCP_TOKEN || null,
    grants,
    runPassAction: passActionRunner(env, origin),
    ...(ed ? { edThread: (threadId: number) => new EdPlugin(ed).thread(threadId) } : {}),
    deployment: {
      missing: (["MCP_TOKEN", "SCHEDULER", "OAUTH_KV", "BROWSER", "AI"] as const).filter((name) => !env[name]),
      emailSignIn: parseAccessConfig(rows?.get(ACCESS_SETTINGS_KEY))?.email ?? null,
      emailTokenUrl: TOKEN_URL,
    },
  };
}

function settingsFromRow(raw: string | undefined): AppSettings {
  try {
    return parseSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return parseSettings(null);
  }
}

// Addresses the panel had before its pages became static files with a query, and pages that
// moved. Bookmarks and links in old notifications still arrive.
const MOVED: Array<[RegExp, (match: RegExpMatchArray, url: URL) => string]> = [
  [/^\/panel\/units\/([A-Za-z0-9._-]{2,24})$/, (match) => `/panel/units/?code=${encodeURIComponent(match[1]!)}`],
  [/^\/panel\/ed\/(\d{1,12})$/, (match) => `/panel/ed/?id=${match[1]}`],
  [/^\/panel\/(changes|briefs|search|activity)$/, () => "/panel"],
  [/^\/panel\/(memory|notes|plans)$/, () => "/panel/me/"],
  [/^\/panel\/playbooks$/, () => "/panel/connect/"],
];

async function handlePanelRequest(request: Request, env: Env, url: URL, oauthHelpers: OAuthHelpers | undefined): Promise<Response> {
  const path = url.pathname.replace(/\/+$/, "") || "/panel";
  const api = path.startsWith("/panel/api/") || path === "/panel/export" || path === "/panel/due.ics";
  const read = request.method === "GET" || request.method === "HEAD";

  if (read && !api) {
    // Next.js prefetches each page's payload (.txt) and probes pages with HEAD; neither needs D1.
    if (path.endsWith(".txt") && env.ASSETS) {
      const headers = new Headers();
      for (const name of ["if-none-match", "accept-encoding"]) {
        const value = request.headers.get(name);
        if (value) headers.set(name, value);
      }
      return env.ASSETS.fetch(new Request(url, { method: request.method, headers }));
    }
    for (const [pattern, to] of MOVED) {
      const match = path.match(pattern);
      if (match) return Response.redirect(new URL(to(match, url), url).toString(), 302);
    }
    if (request.method === "HEAD") {
      return new Response(null, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" } });
    }
  }

  const runtime = await buildPanelRuntime(env, oauthHelpers, url.origin, path, request.method);
  if (request.method === "GET" && !api) {
    const page = env.ASSETS ? await servePanelSpa(env.ASSETS, runtime, url) : null;
    return page ?? new Response("The panel's files are missing from this deployment. Run `npx @tuuhub/unicorn setup` again, which brings them.", { status: 503 });
  }
  return handlePanel(request, runtime);
}

// --- everything that is not /mcp ---------------------------------------------------------------

// The OAuthProvider (oauth-server.ts) calls this for every request that is not `/mcp`, and
// injects `env.OAUTH_PROVIDER` for the lifetime of the call.
export async function defaultFetch(request: Request, env: Env, context: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const oauthHelpers = (env as unknown as { OAUTH_PROVIDER: OAuthHelpers }).OAUTH_PROVIDER;

  if (request.method === "GET" && url.pathname === "/") {
    return Response.redirect(new URL("/panel", url).toString(), 302);
  }

  if (url.pathname.startsWith(TRANSFER_PREFIX)) return handleTransferLink(request, env, url.origin);

  // Sign-in for the human pages (admin-auth.ts): the ADMIN_TOKEN password, or "Continue with
  // email" through Cloudflare Access once the owner has set it up (access.ts).
  if (url.pathname === "/login") {
    return handleLogin(request, env.ADMIN_TOKEN, await loadAccessConfig(env.DB));
  }
  if (url.pathname === ACCESS_LOGIN_PATH && request.method === "GET") {
    return handleAccessLogin(request, env.ADMIN_TOKEN, await loadAccessConfig(env.DB));
  }
  if (url.pathname === "/logout" && request.method === "POST") {
    return handleLogout(request, await loadAccessConfig(env.DB));
  }

  // The Web Push service worker. Public and static; see panel-notifications.ts.
  if (request.method === "GET" && url.pathname === SERVICE_WORKER_PATH) {
    return serviceWorkerResponse(request);
  }

  if (request.method === "GET" && url.pathname === "/health") {
    // A real readiness check: does D1 answer, and is the hourly sync armed?
    const [database, running] = await Promise.all([
      env.DB.prepare("SELECT 1").first().then(() => true, () => false),
      schedulerRunning(env),
    ]);
    return json(
      {
        status: database ? "ready" : "degraded",
        ...versionInfo(env.CF_VERSION_METADATA),
        database,
        scheduler: running ? "running" : "stopped",
        mcp: { door: "/mcp" },
      },
      database ? 200 : 503,
    );
  }

  if (url.pathname === "/panel" || url.pathname.startsWith("/panel/")) {
    return (await requireAdmin(request, env.ADMIN_TOKEN)) ?? handlePanelRequest(request, env, url, oauthHelpers);
  }

  // The consent page sits behind the same sign-in: for a single-user deployment, approving a
  // connector is entering ADMIN_TOKEN. CSRF on the POST is the OAuthProvider library's job (a
  // single-use, cookie-bound consent handle), see oauth-server.ts.
  if (url.pathname === "/authorize" && (request.method === "GET" || request.method === "POST")) {
    return (await requireAdmin(request, env.ADMIN_TOKEN)) ?? handleAuthorize(request, oauthHelpers);
  }

  if (request.method === "POST" && url.pathname === "/settings/oauth/apps/revoke") {
    const authError = await requireAdmin(request, env.ADMIN_TOKEN);
    if (authError) return authError;
    if (request.headers.get("origin") !== url.origin) {
      return new Response("Invalid request origin.", { status: 403 });
    }
    return handleRevokeApp(request, oauthHelpers);
  }

  if (url.pathname === "/settings" || url.pathname.startsWith("/settings/")) {
    const authError = await requireAdmin(request, env.ADMIN_TOKEN);
    if (authError) return authError;
    if (request.method === "GET" && url.pathname === "/settings") {
      return Response.redirect(new URL("/panel/settings/", url).toString(), 302);
    }
    const [rows, itemCounts, running] = await Promise.all([readSettingRows(env.DB, ["last_cycle"]), itemCountsByPlugin(env.DB), schedulerRunning(env)]);
    return handleSettings(request, {
      adminToken: env.ADMIN_TOKEN,
      repository: new D1SettingsRepository(env.DB),
      sourceEnv: env,
      credentials: new D1SourceCredentialStore(env.DB, env.ADMIN_TOKEN),
      lastCycle: parseLastCycle(rows.get("last_cycle")),
      itemCounts,
      schedulerRunning: running,
      db: env.DB,
      browser: env.BROWSER ? createBrowserRunLogin(env.BROWSER) : undefined,
      fetch: (input, init) => fetch(input, init),
      waitUntil: backgroundOf(context),
      runSync: async () => {
        const cycle = await runCycle(env, true);
        const failed = cycle.sources.find((source) => source.lastError);
        return failed ? { ok: false, error: `${failed.plugin}: ${failed.lastError}` } : { ok: true };
      },
      startScheduler: () => startScheduler(env),
    });
  }

  if (url.pathname === "/schedule") {
    if (!bearerOk(request, env.ADMIN_TOKEN)) return json({ error: "unauthorized" }, 401);
    const path = request.method === "POST" ? "/start" : request.method === "DELETE" ? "/stop" : "/status";
    return schedulerStub(env).fetch(new Request(`${SCHEDULER_ORIGIN}${path}`, { method: request.method }));
  }

  if (request.method === "POST" && url.pathname === "/sync") {
    if (!bearerOk(request, env.ADMIN_TOKEN)) return json({ error: "unauthorized" }, 401);
    const cycle = await runCycle(env, true);
    return json(cycle, cycle.sources.some((source) => source.lastError) ? 207 : 200);
  }

  return json({ error: "not_found" }, 404);
}

/**
 * The object class behind the Worker, with its first name: the hourly sync was all it did. Its
 * object "primary" still does that. The object "campus" answers every request, because a Worker on
 * Cloudflare's free plan gets 10 ms of processor time a request and a page of Moodle takes several
 * times that; over it, Cloudflare stops the answer halfway and the agent gets an empty page. An
 * object gets 30 seconds. It also lives on between requests, so Moodle's session is opened once and
 * not for every page (pass/upstream.ts).
 */
export class Scheduler extends HourlySync {
  /** Each site in a request of its own, which has its own limits on time and on calls out. */
  protected override async afterSync(sources: PassSource[]): Promise<void> {
    const campus = this.env.SCHEDULER.get(this.env.SCHEDULER.idFromName("campus"));
    for (const source of sources) {
      const answer = await campus.fetch(new Request(`${SCHEDULER_ORIGIN}/lists/${source}`, { method: "POST" })).then((response) => response.json(), (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
      console.log(JSON.stringify({ event: "lists_refreshed", source, ...(answer as object) }));
    }
  }

  override async fetch(request: Request): Promise<Response> {
    const { origin, pathname } = new URL(request.url);
    if (origin === SCHEDULER_ORIGIN) {
      const source = PASS_SOURCES.find((id) => pathname === `/lists/${id}`);
      return source ? refreshLists(this.env, source) : super.fetch(request);
    }
    noteBuild(this.env.CF_VERSION_METADATA);
    // The provider writes who is asking on the context, so each request gets its own.
    const context = { props: {}, waitUntil: (promise: Promise<unknown>) => this.state.waitUntil(promise), passThroughOnException: () => undefined } as unknown as ExecutionContext;
    // The provider owns `/mcp` (bearer MCP_TOKEN or an OAuth access token), the token,
    // registration and well-known endpoints, and hands everything else to defaultFetch.
    return createOAuthProvider(this.env, origin, handleMcp, defaultFetch).fetch(request, this.env, context);
  }
}

/** Reads an MCP answer to its end, so one that broke off is an error and never an empty success. */
async function complete(response: Response): Promise<Response> {
  if (!response.body) return response;
  const text = await response.text();
  if (response.status === 200 && !text.trim()) throw new Error("empty_answer");
  return new Response(text || null, response);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const mcp = new URL(request.url).pathname === DOOR_PATH;
    try {
      const response = await env.SCHEDULER.get(env.SCHEDULER.idFromName("campus")).fetch(request);
      return mcp ? await complete(response) : response;
    } catch (error) {
      console.error(JSON.stringify({ event: "request_failed", mcp, message: error instanceof Error ? error.message : String(error) }));
      const message = "Unicorn stopped before it finished.";
      return mcp
        ? json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: `${message} Read again. If this was an action, open its page first to see whether it went through.` } }, 503)
        : new Response(`${message} Reload the page.`, { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
  },
} satisfies ExportedHandler<Env>;
