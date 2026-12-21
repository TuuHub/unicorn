import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { withJudgeKey } from "./perception/judge-key";
import { perceptionMode } from "./perception/perceive";
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { D1BriefStore } from "./briefs";
import { canCacheAcrossRequests, getBootstrapEpoch, getCachedPanelPage, getDataEpoch, getTenantCache, setCachedPanelPage } from "./db-cache";
import { D1MemoryStore } from "./memory";
import { D1McpRepository } from "./mcp/d1-repository";
import { createDoorMcpServer, handleDoorStatelessRequest, type DoorDeps } from "./mcp/door";
import { D1DoorRepository } from "./mcp/door-repository";
import { createAdminMcpServer } from "./mcp/server";
import { handlePassRequest, passTreeDeps } from "./pass/server";
import { runHeld } from "./pass/tree";
import { readCatalogFile } from "./pass/catalog-tools";
import { TRANSFER_PREFIX, Transfers } from "./pass/transfers";
import { workersAiText } from "./pass/file-text";
import { Upstream, type PassSource } from "./pass/upstream";
import { passConfiguredSources } from "./pass/sources";
import { MoodleProbeError, probeMoodle } from "./moodle-probe";
import { D1OAuthTokenStore, handleCallback, OAuthError, startAuthorization, type OAuthEnv } from "./oauth";
import { createOAuthProvider, DOOR_USER_ID, type DoorProps, handleAuthorize, handleRevokeApp, listConnectedApps } from "./oauth-server";
import { actorFromUserAgent, D1ActivityLog } from "./activity";
import { ACCESS_LOGIN_PATH, ACCESS_SETTINGS_KEY, loadAccessConfig, type AccessConfig } from "./access";
import { handleAccessLogin, handleLogin, handleLogout, requireAdmin } from "./admin-auth";
import { handlePanel, type PanelRuntime } from "./panel";
import { matchPanelUnitApiCode, servePanelSpa, tryCachedBootstrapResponse, tryCachedUnitApiResponse, tryServePanelSpaCached } from "./panel-api";
import { parseBoard, type BoardSlot } from "./panel-board";
import { SERVICE_WORKER_PATH, serviceWorkerResponse } from "./panel-notifications";
import { D1ManifestStore } from "./plugins/declarative/store";
import gmailPreset from "./plugins/presets/gmail.json";
import { noteBuild } from "./build-info";
import { demoEdThread } from "./demo/ed-thread";
import { DEMO_SOURCES } from "./demo/seed";
import { runCycle, Scheduler, type CycleResult, type Env } from "./runtime/cycle";
import { createBrowserRunLogin } from "./moodle-browser";
import { constantTimeEqual, DEFAULT_SETTINGS, D1SettingsRepository, handleSettings, isValidTimeZone, parseSettings, type LastCycleInfo } from "./settings";
import { builtinSections, SettingsRegistry } from "./agent-settings";
import { NotificationStore } from "./notify/store";
import { notifyNow } from "./notify/run";
import { agentNoteMessage } from "./notebook";
import { EdPlugin } from "./plugins/campus/ed-plugin";
import { buildSourcePlugins, D1SourceCredentialStore, itemCountsByPlugin, PLUGIN_ID, resolveEdCredentials, SOURCE_PRESETS } from "./sources";
import { etagMatches } from "./ui";
import { versionInfo } from "./version";

export { Scheduler };

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status });
}

// Live operational state shared by /health and /settings: is the hourly
// scheduler alarm set? Best-effort — a failure reports as degraded rather
// than throwing.
async function operationalStatus(env: Env): Promise<{ schedulerRunning: boolean }> {
  try {
    const id = env.SCHEDULER.idFromName("primary");
    const response = await env.SCHEDULER.get(id).fetch(new Request("https://scheduler/status"));
    const body = (await response.json()) as { scheduled?: boolean };
    return { schedulerRunning: body.scheduled === true };
  } catch {
    return { schedulerRunning: false };
  }
}

// Reads the compact cycle summary runtime/cycle.ts's recordCycle() writes, for
// /settings' Deployment health card and per-source last sync/error. Best-effort:
// a missing or unparseable row (first run, or a shape from before this feature)
// just means "never run" rather than a 500.
async function loadLastCycle(db: D1Database): Promise<LastCycleInfo> {
  try {
    const row = await db.prepare("SELECT value_json FROM settings WHERE key = 'last_cycle'").first<{ value_json: string }>();
    if (!row) {
      return { at: null, byPlugin: {} };
    }
    const cycle = JSON.parse(row.value_json) as CycleResult;
    const byPlugin = Object.fromEntries(
      (cycle.sources ?? []).map((source) => [source.plugin, { lastSyncAt: source.lastSyncAt, lastError: source.lastError }]),
    );
    return { at: cycle.at ?? null, byPlugin };
  } catch {
    return { at: null, byPlugin: {} };
  }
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

// Matches @modelcontextprotocol/sdk's DEFAULT_MAX_REQUEST_BODY_SIZE (4 MiB).
const MAX_DOOR_BODY_BYTES = 4 * 1024 * 1024;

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

// ADR-0060: the settings an agent reads and changes through the door, one registry over the same
// stores /settings and the panel write.
function agentSettings(env: Env, origin: string): DoorDeps["agentSettings"] {
  const settings = new D1SettingsRepository(env.DB);
  const sections = builtinSections({
    db: env.DB,
    settings,
    isValidTimeZone,
    notifications: new NotificationStore(env.DB, env.ADMIN_TOKEN),
    judge: async () => {
      const withKey = await withJudgeKey(env).catch(() => env);
      return { keySet: Boolean(withKey.GEMINI_API_KEY), mode: perceptionMode(withKey) };
    },
    sourceStates: async () => {
      const [plugins, gmailConnected, status] = await Promise.all([
        buildSourcePlugins(env, new D1SourceCredentialStore(env.DB, env.ADMIN_TOKEN)),
        new D1OAuthTokenStore(env.DB).has("gmail"),
        new D1DoorRepository(env.DB).sourceStatus(),
      ]);
      const configured = new Set(plugins.map((plugin) => plugin.id));
      // The demo has no credentials, but its seeded Moodle and Ed data stands in for a synced
      // source (the demo cycle stamps both), so status must not call them "not configured".
      if (env.UNICORN_DEMO === "1") for (const id of DEMO_SOURCES) configured.add(id);
      return SOURCE_PRESETS.map((preset) => {
        const pluginId = PLUGIN_ID[preset.id];
        const synced = status.sources.find((source) => source.id === pluginId);
        return {
          id: preset.id,
          label: preset.label,
          connected: preset.id === "gmail" ? gmailConnected : configured.has(pluginId),
          lastSyncAt: synced?.lastSyncAt ?? null,
          lastError: synced?.lastError ?? null,
        };
      });
    },
  });
  return { registry: new SettingsRegistry(sections), panelUrl: origin };
}

// The door (ADR-0030/0034/0035): a memory-layer tool set for a client agent. Reachable with
// either the static MCP_TOKEN bearer or an OAuth access token /authorize issued — both are
// authenticated by the OAuthProvider wrapping this Worker (see oauth-server.ts) before this
// function ever runs, so it never re-checks a bearer itself. Extracted to a named function
// (rather than inlined where /mcp used to be routed) so the door agent's own edits to this
// handler's body stay isolated from the OAuth wiring around it.
export async function handleDoor(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
      status: 405,
      headers: { "content-type": "application/json", allow: "POST" },
    });
  }
  const body = await readBoundedText(request, MAX_DOOR_BODY_BYTES);
  if (body.tooLarge) {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32000, message: `Payload Too Large: Request body must not exceed ${MAX_DOOR_BODY_BYTES} bytes` },
        id: null,
      }),
      { status: 413, headers: { "content-type": "application/json" } },
    );
  }
  const rawBody = body.text;
  let parsedBody: unknown;
  let hasParsedBody = false;
  let rpcMethod: string | undefined;
  let rpcToolName: string | undefined;
  try {
    parsedBody = JSON.parse(rawBody);
    hasParsedBody = true;
    if (parsedBody && typeof parsedBody === "object" && !Array.isArray(parsedBody)) {
      const rpc = parsedBody as { method?: unknown; params?: { name?: unknown } };
      if (typeof rpc.method === "string") rpcMethod = rpc.method;
      if (typeof rpc.params?.name === "string") rpcToolName = rpc.params.name;
    }
  } catch {
    // Pass the raw text back to the MCP transport below so it emits its standard JSON-RPC parse error.
  }

  // ADR-0069: /mcp is the campus pass. UNICORN_DOOR=legacy brings back the door it replaced, whose
  // code and tables are kept until the student decides about memory.
  if (env.UNICORN_DOOR !== "legacy") {
    return handlePass(request, env, ctx, hasParsedBody ? parsedBody : undefined, rawBody);
  }

  const deps: DoorDeps = {
    briefs: new D1BriefStore(env.DB),
    memory: new D1MemoryStore(env.DB),
    repo: new D1DoorRepository(env.DB),
    settings: new D1SettingsRepository(env.DB),
    schedulerStatus: async () => ({ running: (await operationalStatus(env)).schedulerRunning }),
    sourcePresets: async () => {
      const [plugins, gmailConnected] = await Promise.all([
        buildSourcePlugins(env, new D1SourceCredentialStore(env.DB, env.ADMIN_TOKEN)),
        new D1OAuthTokenStore(env.DB).has("gmail"),
      ]);
      const configured = new Set(plugins.map((plugin) => plugin.id));
      // The demo has no credentials, but its seeded Moodle and Ed data stands in for a synced
      // source (the demo cycle stamps both), so status must not call them "not configured".
      if (env.UNICORN_DEMO === "1") for (const id of DEMO_SOURCES) configured.add(id);
      return SOURCE_PRESETS.map((preset) => {
        const id = PLUGIN_ID[preset.id];
        return { id, label: preset.label, configured: preset.id === "gmail" ? gmailConnected : configured.has(id) };
      });
    },
    db: env.DB,
    // ADR-0048: who is calling, for the activity log. The provider puts the grant's props on
    // ctx.props; older grants (before clientName was recorded) fall back to the User-Agent.
    activity: new D1ActivityLog(env.DB),
    caller: callerOf(request, ctx),
    rpcMethod,
    rpcToolName,
    agentSettings: agentSettings(env, new URL(request.url).origin),
    onNoteWritten: async (event) => {
      const message = agentNoteMessage(event);
      if (!message) return;
      const { timezone } = await new D1SettingsRepository(env.DB).get();
      await notifyNow({ db: env.DB, adminToken: env.ADMIN_TOKEN, timeZone: timezone, now: new Date(), key: message.key, message });
    },
    waitUntil: typeof ctx?.waitUntil === "function" ? (promise) => ctx.waitUntil(promise) : undefined,
  };

  if (hasParsedBody) {
    const fast = await handleDoorStatelessRequest(request, parsedBody, deps);
    if (fast) return fast;
  }

  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    sessionIdGenerator: undefined,
  });
  const server = await createDoorMcpServer(deps);
  await server.connect(transport);
  if (hasParsedBody) {
    return transport.handleRequest(request, { parsedBody });
  }
  return transport.handleRequest(new Request(request.url, { method: request.method, headers: request.headers, body: rawBody }));
}

async function handlePass(request: Request, env: Env, ctx: ExecutionContext, parsedBody: unknown, rawBody: string): Promise<Response> {
  const credentials = new D1SourceCredentialStore(env.DB, env.ADMIN_TOKEN);
  const [settings, configuredSources] = await Promise.all([new D1SettingsRepository(env.DB).get(), passConfiguredSources(env, credentials)]);
  const caller = callerOf(request, ctx);
  const activity = new D1ActivityLog(env.DB);
  const forwarded = parsedBody === undefined ? new Request(request.url, { method: request.method, headers: request.headers, body: rawBody }) : request;
  return handlePassRequest(forwarded, parsedBody, {
    db: env.DB,
    env,
    credentials,
    origin: new URL(request.url).origin,
    timeZone: settings.timezone || "Australia/Melbourne",
    disabledSources: settings.disabledSources,
    configuredSources,
    shape: env.PASS_SHAPE === "catalog" ? "catalog" : "tree",
    transfers: new Transfers({ db: env.DB, files: env.OAUTH_KV, origin: new URL(request.url).origin }),
    ...(env.AI ? { readText: workersAiText(env.AI) } : {}),
    caller: { actor: caller.actor, via: caller.via },
    recordActivity: (input) => activity.record(input),
  });
}

/** What the pass needs outside an MCP request: the sign-ins and settings as they are now. */
async function passDepsFor(env: Env, origin: string, actor: string) {
  const credentials = new D1SourceCredentialStore(env.DB, env.ADMIN_TOKEN);
  const [settings, configuredSources] = await Promise.all([new D1SettingsRepository(env.DB).get(), passConfiguredSources(env, credentials)]);
  return {
    db: env.DB,
    env,
    credentials,
    origin,
    timeZone: settings.timezone || "Australia/Melbourne",
    disabledSources: settings.disabledSources,
    configuredSources,
    transfers: new Transfers({ db: env.DB, files: env.OAUTH_KV, origin }),
    caller: { actor, via: null },
  };
}

/** A one-time file link (transfers.ts). The link is its own authorization, so no sign-in is asked for. */
async function handleTransferLink(request: Request, env: Env, origin: string): Promise<Response> {
  const transfers = new Transfers({ db: env.DB, files: env.OAUTH_KV, origin });
  return transfers.handle(request, async (call) => readCatalogFile(call, new Upstream(await passDepsFor(env, origin, "A file link"))));
}

/** Runs an agent action the student approved on the panel, with the sign-ins saved now. */
function passActionRunner(env: Env, origin: string) {
  return async (payload: Record<string, unknown>) => {
    const deps = await passDepsFor(env, origin, "You, on the panel");
    const tree = passTreeDeps(deps, new Upstream(deps), async () => ({ content: [], isError: true }));
    return runHeld({ source: payload.source as PassSource, op: String(payload.op ?? ""), args: (payload.args ?? {}) as Record<string, unknown> }, tree);
  };
}

function callerOf(request: Request, ctx: ExecutionContext) {
  const props = (ctx as unknown as { props?: Partial<DoorProps> }).props ?? {};
  const userAgent = request.headers.get("user-agent");
  return {
    actor: props.clientName ?? actorFromUserAgent(userAgent),
    via: props.via ?? null,
    userAgent: userAgent?.slice(0, 80) ?? null,
  };
}

function doorUserId(env: Env): string {
  return env.DOOR_USER_ID ?? DOOR_USER_ID;
}

function parseLastCycleJson(raw: string | undefined): LastCycleInfo {
  if (!raw) return { at: null, byPlugin: {} };
  try {
    const cycle = JSON.parse(raw) as CycleResult;
    const byPlugin = Object.fromEntries(
      (cycle.sources ?? []).map((source) => [source.plugin, { lastSyncAt: source.lastSyncAt, lastError: source.lastError }]),
    );
    return { at: cycle.at ?? null, byPlugin };
  } catch {
    return { at: null, byPlugin: {} };
  }
}

function parseAccessJson(raw: string | undefined): AccessConfig | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AccessConfig>;
    if (typeof parsed.teamDomain === "string" && typeof parsed.aud === "string" && typeof parsed.email === "string") {
      return parsed as AccessConfig;
    }
    return null;
  } catch {
    return null;
  }
}

export async function buildPanelRuntime(
  env: Env,
  oauthHelpers: OAuthHelpers | undefined,
  origin: string,
  pathname?: string,
  options?: {
    method?: string;
    waitUntil?: (promise: Promise<unknown>) => void;
    startBootstrapEpoch?: string;
    startDataEpoch?: number;
  },
): Promise<PanelRuntime> {
  const path = pathname ? pathname.replace(/\/+$/, "") || "/panel" : null;
  const demo = env.UNICORN_DEMO === "1";
  const cacheableDb = canCacheAcrossRequests(env.DB);
  const startBootstrapEpoch = cacheableDb ? (options?.startBootstrapEpoch ?? getBootstrapEpoch(env.DB)) : undefined;
  const startDataEpoch = cacheableDb ? (options?.startDataEpoch ?? getDataEpoch(env.DB)) : undefined;

  // Fast path for panel POST mutations: none of the POST handlers need settings, grants,
  // scheduler status, or item counts — skipping them saves a full remote D1/KV/DO roundtrip.
  if (options?.method === "POST") {
    return {
      db: env.DB,
      ...(env.UNICORN_DOOR === "legacy" || env.HOSTED || demo ? {} : { pass: true, runPassAction: passActionRunner(env, origin) }),
      adminToken: env.ADMIN_TOKEN,
      memory: new D1MemoryStore(env.DB),
      activity: new D1ActivityLog(env.DB),
      briefs: new D1BriefStore(env.DB),
      repo: new D1DoorRepository(env.DB),
      timezone: DEFAULT_SETTINGS.timezone,
      gradeScale: DEFAULT_SETTINGS.gradeScale,
      lastCycle: { at: null, byPlugin: {} },
      itemCounts: {},
      configuredSources: 0,
      schedulerRunning: true,
      doorUrl: new URL("/mcp", origin).toString(),
      bearerToken: env.MCP_TOKEN || null,
      bearerLabel: env.HOSTED ? "personal access token" : "MCP_TOKEN",
      grants: [],
      hosted: Boolean(env.HOSTED),
      demo,
      demoExpiresAt: env.DEMO_EXPIRES_AT ?? null,
      demoSessionId: env.DEMO_SESSION_ID ?? null,
      waitUntil: options.waitUntil,
      deployment: env.HOSTED
        ? undefined
        : {
            origin,
            database: true,
            bindings: {},
            retentionDays: DEFAULT_SETTINGS.retentionDays,
            syncEnabled: DEFAULT_SETTINGS.syncEnabled,
            emailSignIn: null,
          },
    };
  }

  const loadAll = path === null;
  const isPreload = path === "/panel/api/preload" || path === "/panel/api/bootstrap";
  const needSources = loadAll || (!demo && (path === "/panel" || isPreload));
  const needGrants = loadAll || path === "/panel/connect" || path === "/panel/api/connect" || (!demo && (path === "/panel" || path === "/panel/api/preload"));
  const needCycle = loadAll || path === "/panel/deployment" || isPreload;
  const needCounts = loadAll || (!demo && path === "/panel") || path === "/panel/deployment" || isPreload;
  const needScheduler = loadAll || path === "/panel" || path === "/panel/deployment" || isPreload;
  const needEd = loadAll || (path !== null && (path.startsWith("/panel/ed/") || path.startsWith("/panel/api/ed/")));
  const needDeployment = !env.HOSTED && (loadAll || (!demo && path === "/panel") || path === "/panel/deployment" || isPreload);
  const needBoard = loadAll || path === "/panel" || isPreload;

  // Batch all simple D1 lookups (settings keys + item counts + gmail token check) into a single roundtrip.
  const settingKeys = ["app"];
  if (needCycle) settingKeys.push("last_cycle");
  if (needDeployment) settingKeys.push(ACCESS_SETTINGS_KEY);
  if (needBoard) settingKeys.push("overview_board");

  const credentials = needSources || needEd ? new D1SourceCredentialStore(env.DB, env.ADMIN_TOKEN) : null;

  const d1BatchPromise = (async () => {
    const placeholders = settingKeys.map(() => "?").join(", ");
    const stmts: D1PreparedStatement[] = [
      env.DB.prepare(`SELECT key, value_json FROM settings WHERE key IN (${placeholders})`).bind(...settingKeys),
    ];
    const countsIdx = needCounts ? stmts.push(env.DB.prepare("SELECT source, COUNT(*) AS n FROM items WHERE archived_at IS NULL GROUP BY source")) - 1 : -1;
    const gmailIdx = needSources ? stmts.push(env.DB.prepare("SELECT 1 AS ok FROM oauth_tokens WHERE plugin_id = 'gmail' LIMIT 1")) - 1 : -1;

    try {
      const results = typeof env.DB.batch === "function" ? await env.DB.batch(stmts) : await Promise.all(stmts.map((s) => s.all()));
      const settingsRows = (results[0]?.results ?? []) as Array<{ key: string; value_json: string }>;
      const byKey = new Map(settingsRows.map((row) => [row.key, row.value_json]));
      const countsRows = countsIdx >= 0 ? ((results[countsIdx]?.results ?? []) as Array<{ source: string; n: number }>) : [];
      const counts = Object.fromEntries(countsRows.map((row) => [row.source, Number(row.n)]));
      const gmailConnected = gmailIdx >= 0 ? (results[gmailIdx]?.results ?? []).length > 0 : false;
      return { dbOk: true, byKey, counts, gmailConnected };
    } catch {
      return { dbOk: false, byKey: new Map<string, string>(), counts: {} as Record<string, number>, gmailConnected: false };
    }
  })();

  const [d1, plugins, grants, status, ed] = await Promise.all([
    d1BatchPromise,
    needSources && credentials ? buildSourcePlugins(env, credentials).catch(() => []) : Promise.resolve([]),
    needGrants && oauthHelpers ? listConnectedApps(oauthHelpers, doorUserId(env)).catch(() => []) : Promise.resolve([]),
    needScheduler ? operationalStatus(env) : Promise.resolve({ schedulerRunning: true }),
    needEd && credentials
      ? credentials
          .get("ed")
          .then((lookup) => resolveEdCredentials(env, lookup))
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  const rawApp = d1.byKey.get("app");
  let settings = { ...DEFAULT_SETTINGS };
  if (rawApp) {
    try {
      settings = parseSettings(JSON.parse(rawApp));
    } catch {
      settings = { ...DEFAULT_SETTINGS };
    }
  }
  const lastCycle = needCycle ? parseLastCycleJson(d1.byKey.get("last_cycle")) : { at: null, byPlugin: {} };
  const accessConfig = needDeployment ? parseAccessJson(d1.byKey.get(ACCESS_SETTINGS_KEY)) : null;
  let preloadedBoard: BoardSlot[] | undefined;
  if (needBoard) {
    const rawBoard = d1.byKey.get("overview_board");
    if (rawBoard) {
      try {
        preloadedBoard = parseBoard(JSON.parse(rawBoard));
      } catch {
        preloadedBoard = undefined;
      }
    }
  }

  return {
    db: env.DB,
    pass: env.UNICORN_DOOR !== "legacy" && !env.HOSTED && !demo,
    // The demo has no Ed: its threads' conversations come with the seeded data.
    ...(ed ? { edThread: (threadId: number) => new EdPlugin(ed).thread(threadId) } : demo ? { edThread: (threadId: number) => demoEdThread(env.DB, threadId) } : {}),
    adminToken: env.ADMIN_TOKEN,
    memory: new D1MemoryStore(env.DB),
    activity: new D1ActivityLog(env.DB),
    briefs: new D1BriefStore(env.DB),
    repo: new D1DoorRepository(env.DB),
    timezone: settings.timezone,
    gradeScale: settings.gradeScale,
    askClient: settings.askClient ?? null,
    lastCycle,
    itemCounts: d1.counts,
    configuredSources: plugins.length + (d1.gmailConnected ? 1 : 0),
    schedulerRunning: status.schedulerRunning,
    doorUrl: new URL("/mcp", origin).toString(),
    bearerToken: env.MCP_TOKEN || null,
    bearerLabel: env.HOSTED ? "personal access token" : "MCP_TOKEN",
    grants,
    hosted: Boolean(env.HOSTED),
    demo,
    demoExpiresAt: env.DEMO_EXPIRES_AT ?? null,
    demoSessionId: env.DEMO_SESSION_ID ?? null,
    preloadedBoard,
    waitUntil: options?.waitUntil,
    startBootstrapEpoch,
    startDataEpoch,
    deployment: env.HOSTED
      ? undefined
      : {
          origin,
          database: d1.dbOk,
          bindings: {
            ADMIN_TOKEN: Boolean(env.ADMIN_TOKEN),
            MCP_TOKEN: Boolean(env.MCP_TOKEN),
            DB: Boolean(env.DB),
            SCHEDULER: Boolean(env.SCHEDULER),
            OAUTH_KV: Boolean(env.OAUTH_KV),
            ED_API_TOKEN: Boolean(env.ED_API_TOKEN),
            MOODLE_SESSION: Boolean(env.MOODLE_SESSION),
            PLUGIN_SECRET_CANVAS_TOKEN: Boolean(env.PLUGIN_SECRET_CANVAS_TOKEN),
            PLUGIN_SECRET_GOOGLE_CLIENT_ID: Boolean(env.PLUGIN_SECRET_GOOGLE_CLIENT_ID && env.PLUGIN_SECRET_GOOGLE_CLIENT_SECRET),
            BROWSER: Boolean(env.BROWSER),
            AI: Boolean(env.AI),
          },
          retentionDays: settings.retentionDays,
          syncEnabled: settings.syncEnabled,
          emailSignIn: accessConfig?.email ?? null,
        },
  };
}

const CACHEABLE_PANEL_PATHS = new Set([
  "/panel/changes",
  "/panel/due",
  "/panel/units",
  "/panel/grades",
  "/panel/briefs",
  "/panel/plans",
  "/panel/search",
  "/panel/activity",
  "/panel/memory",
  "/panel/playbooks",
]);
const UNIT_PATH_RE = /^\/panel\/units\/[A-Za-z0-9._-]{2,24}$/;
const PANEL_FLASH_PARAMS = ["saved", "synced", "schedulerStarted", "signedIn", "disconnected", "removed", "revoked", "marked", "unread", "moved", "error"];

function isCacheablePanelRoute(path: string, url: URL): boolean {
  if (!CACHEABLE_PANEL_PATHS.has(path) && !UNIT_PATH_RE.test(path)) {
    return false;
  }
  for (const param of PANEL_FLASH_PARAMS) {
    if (url.searchParams.has(param)) return false;
  }
  return true;
}

const utf8Encoder = new TextEncoder();

// Everything that is not the door's API route. The OAuthProvider (oauth-server.ts) calls this
// for every request that isn't `/mcp`, including the endpoints it implements no special
// handling for (`/settings`, `/mcp/admin`, `/health`, …) and the ones ADR-0035 adds
// (`/authorize`, the "Connected apps" revoke action). `env.OAUTH_PROVIDER` is injected by the
// provider for the lifetime of this call. Crucially, `/mcp/admin` is never the door's API route,
// so an OAuth access token is never checked against it — it stays bearer-ADMIN_TOKEN-only by
// construction, not by a check here that could be forgotten.
export async function defaultFetch(request: Request, env: Env, context: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const oauthHelpers = (env as unknown as { OAUTH_PROVIDER: OAuthHelpers }).OAUTH_PROVIDER;

  if (request.method === "GET" && url.pathname === "/") {
    // A fresh deployer opening the bare workers.dev URL should land somewhere
    // useful, not on a JSON 404. The panel (ADR-0048) is the human surface.
    return Response.redirect(new URL("/panel", url).toString(), 302);
  }

  if (url.pathname.startsWith(TRANSFER_PREFIX)) return handleTransferLink(request, env, url.origin);

  // Sign-in for the human pages below (admin-auth.ts): the ADMIN_TOKEN password, or "Continue
  // with email" through Cloudflare Access once the owner has set it up (access.ts).
  if (url.pathname === "/login") {
    return handleLogin(request, env.ADMIN_TOKEN, await loadAccessConfig(env.DB));
  }
  if (url.pathname === ACCESS_LOGIN_PATH && request.method === "GET") {
    return handleAccessLogin(request, env.ADMIN_TOKEN, await loadAccessConfig(env.DB));
  }
  if (url.pathname === "/logout" && request.method === "POST") {
    return handleLogout(request, await loadAccessConfig(env.DB));
  }

  // ADR-0055: the Web Push service worker. Public and static; see panel-notifications.ts.
  if (request.method === "GET" && url.pathname === SERVICE_WORKER_PATH) {
    return serviceWorkerResponse(request);
  }

  // The panel (ADR-0048): overview, activity log, memory, connect.
  if (url.pathname === "/panel" || url.pathname.startsWith("/panel/")) {
    const authError = await requireAdmin(request, env.ADMIN_TOKEN);
    if (authError) return authError;
    const normalizedPath = url.pathname.replace(/\/+$/, "") || "/panel";
    const waitUntil = typeof context?.waitUntil === "function" ? (promise: Promise<unknown>) => context.waitUntil(promise) : undefined;
    const isFragment = request.headers.get("x-unicorn-fragment") === "1";

    // Fast-path Next.js static-exported RSC segment payloads (.txt) straight from static assets
    // with zero D1 query so client-side App Router prefetching and tab switching stay instant.
    if ((request.method === "GET" || request.method === "HEAD") && env.ASSETS && normalizedPath.endsWith(".txt")) {
      const assetHeaders = new Headers();
      const inm = request.headers.get("if-none-match");
      if (inm) assetHeaders.set("if-none-match", inm);
      const ae = request.headers.get("accept-encoding");
      if (ae) assetHeaders.set("accept-encoding", ae);
      return env.ASSETS.fetch(new Request(url, { method: request.method, headers: assetHeaders }));
    }

    // Answer HEAD probes (used by Next.js App Router <Link> static-route prefetching) in 0ms
    // without touching D1 so prefetching completes cleanly with zero 405 console errors.
    if (request.method === "HEAD" && env.ASSETS && !normalizedPath.startsWith("/panel/api/")) {
      return new Response(null, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "private, no-store",
        },
      });
    }

    // When the Next.js + StyleX SPA asset bundle is attached (env.ASSETS), serve the hydrated
    // Linear-grade React app for every human panel route (while keeping JSON APIs, exports,
    // ICS feeds, POST endpoints, and ?ssr=1 fallback on the Worker handlers).
    if (
      request.method === "GET" &&
      env.ASSETS &&
      !isFragment &&
      url.searchParams.get("ssr") !== "1" &&
      !normalizedPath.startsWith("/panel/api/") &&
      normalizedPath !== "/panel/export" &&
      normalizedPath !== "/panel/due.ics"
    ) {
      // Short-circuit legacy dynamic path redirects before buildPanelRuntime() so no DB/DO work is wasted.
      const unitMatch = normalizedPath.match(/^\/panel\/units\/([A-Za-z0-9._-]{2,24})$/);
      if (unitMatch) {
        const dest = new URL("/panel/units/", url);
        dest.searchParams.set("code", decodeURIComponent(unitMatch[1]));
        return Response.redirect(dest.toString(), 302);
      }
      const edMatch = normalizedPath.match(/^\/panel\/ed\/(\d{1,12})$/);
      if (edMatch) {
        const dest = new URL("/panel/ed/", url);
        dest.searchParams.set("id", edMatch[1]);
        return Response.redirect(dest.toString(), 302);
      }
      // Zero-DB fast path when bootstrap is already warm in the tenant epoch cache.
      if (env.HOSTED || !env.SCHEDULER) {
        const cachedSpa = await tryServePanelSpaCached(env.ASSETS, env.DB, url, {
          hosted: Boolean(env.HOSTED),
          demo: env.UNICORN_DEMO === "1",
          demoExpiresAt: env.DEMO_EXPIRES_AT ?? null,
          demoSessionId: env.DEMO_SESSION_ID ?? null,
          adminToken: env.ADMIN_TOKEN,
        });
        if (cachedSpa) return cachedSpa;
      }
      const startBootstrapEpoch = canCacheAcrossRequests(env.DB) ? getBootstrapEpoch(env.DB) : undefined;
      const startDataEpoch = canCacheAcrossRequests(env.DB) ? getDataEpoch(env.DB) : undefined;
      const runtime = await buildPanelRuntime(env, oauthHelpers, url.origin, "/panel/api/bootstrap", {
        method: "GET",
        waitUntil,
        startBootstrapEpoch,
        startDataEpoch,
      });
      const spa = await servePanelSpa(env.ASSETS, runtime, url, request);
      if (spa) return spa;
    }

    // Zero-DB fast path for warm /panel/api/bootstrap and /panel/api/unit/:code (skips buildPanelRuntime completely).
    if (request.method === "GET" && canCacheAcrossRequests(env.DB)) {
      if (normalizedPath === "/panel/api/bootstrap" && (env.HOSTED || !env.SCHEDULER)) {
        const cachedBoot = tryCachedBootstrapResponse(env.DB, request, url, {
          hosted: Boolean(env.HOSTED),
          demo: env.UNICORN_DEMO === "1",
          demoExpiresAt: env.DEMO_EXPIRES_AT ?? null,
          demoSessionId: env.DEMO_SESSION_ID ?? null,
          adminToken: env.ADMIN_TOKEN,
        });
        if (cachedBoot) return cachedBoot;
      }
      const unitCode = matchPanelUnitApiCode(normalizedPath);
      if (unitCode) {
        const cachedUnit = tryCachedUnitApiResponse(env.DB, request, unitCode);
        if (cachedUnit) return cachedUnit;
      }
    }
    if (request.method === "GET" && canCacheAcrossRequests(env.DB) && isCacheablePanelRoute(normalizedPath, url)) {
      const tenantCache = getTenantCache(env.DB);
      const panelEpoch = () =>
        normalizedPath === "/panel/activity"
          ? String(tenantCache.activityEpoch)
          : normalizedPath === "/panel/memory"
            ? `${tenantCache.dataEpoch}:${tenantCache.memoryEpoch}`
            : String(tenantCache.dataEpoch);
      const startEpoch = panelEpoch();
      const minute = Math.floor(Date.now() / 60_000);
      const cacheKey = `${url.origin}|${env.HOSTED ? 1 : 0}|${isFragment ? "f" : "p"}|${normalizedPath}${url.search}`;
      const hit = getCachedPanelPage(env.DB, cacheKey, startEpoch, minute);
      if (hit) {
        const headers: Record<string, string> = {
          "content-security-policy": hit.csp,
          "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
          "x-frame-options": "DENY",
          "referrer-policy": "same-origin",
          "x-content-type-options": "nosniff",
          "strict-transport-security": "max-age=63072000; includeSubDomains",
          "cache-control": "private, no-cache",
          etag: hit.etag,
          vary: "Cookie, Authorization, X-Unicorn-Fragment",
          ...(hit.sessionScope ? { "x-unicorn-session-scope": hit.sessionScope } : {}),
        };
        if (etagMatches(request.headers.get("if-none-match"), hit.etag)) {
          return new Response(null, { status: 304, headers });
        }
        headers["content-type"] = isFragment ? "application/json; charset=utf-8" : "text/html; charset=utf-8";
        headers["content-length"] = String(hit.bytes.byteLength);
        return new Response(hit.bytes, { status: 200, headers });
      }
      const response = await handlePanel(request, await buildPanelRuntime(env, oauthHelpers, url.origin, url.pathname, { method: request.method, waitUntil }));
      const ct = response.headers.get("content-type") ?? "";
      if (
        response.status === 200 &&
        (ct.startsWith("text/html") || (isFragment && ct.startsWith("application/json"))) &&
        !/\bno-store\b/i.test(response.headers.get("cache-control") ?? "")
      ) {
        const etag = response.headers.get("etag");
        const csp = response.headers.get("content-security-policy") ?? "";
        const sessionScope = response.headers.get("x-unicorn-session-scope") ?? undefined;
        if (etag) {
          const text = await response.text();
          const bytes = utf8Encoder.encode(text);
          if (panelEpoch() === startEpoch) {
            setCachedPanelPage(env.DB, cacheKey, { epoch: startEpoch, minute, bytes, etag, csp, sessionScope });
          }
          const headers = new Headers(response.headers);
          headers.set("content-length", String(bytes.byteLength));
          return new Response(bytes, { status: 200, headers });
        }
      }
      return response;
    }
    const startBootstrapEpoch = canCacheAcrossRequests(env.DB) ? getBootstrapEpoch(env.DB) : undefined;
    const startDataEpoch = canCacheAcrossRequests(env.DB) ? getDataEpoch(env.DB) : undefined;
    return handlePanel(
      request,
      await buildPanelRuntime(env, oauthHelpers, url.origin, url.pathname, {
        method: request.method,
        waitUntil,
        startBootstrapEpoch,
        startDataEpoch,
      }),
    );
  }

  if (request.method === "GET" && url.pathname === "/health") {
    // A real readiness check: verify D1 answers and report whether the hourly
    // scheduler is armed, so the post-deploy curl actually proves something.
    let database = true;
    try {
      await env.DB.prepare("SELECT 1").first();
    } catch {
      database = false;
    }
    const status = await operationalStatus(env);
    return json(
      {
        status: database ? "ready" : "degraded",
        ...versionInfo(env.CF_VERSION_METADATA),
        database,
        scheduler: status.schedulerRunning ? "running" : "stopped",
        mcp: { door: "/mcp", admin: "/mcp/admin" },
        settings: "/settings",
      },
      database ? 200 : 503,
    );
  }

  // --- Gmail/Google OAuth (ADR-0033): begin ---
  // GET /settings/oauth/:pluginId/start redirects to Google's consent screen;
  // GET /settings/oauth/callback exchanges the code and stores the refresh token.
  // Both are gated behind the same sign-in as /settings itself.
  if (request.method === "GET" && url.pathname.startsWith("/settings/oauth/") && url.pathname.endsWith("/start")) {
    const authError = await requireAdmin(request, env.ADMIN_TOKEN);
    if (authError) return authError;
    const pluginId = url.pathname.split("/")[3];
    if (!pluginId) {
      return json({ error: "oauth_invalid_request" }, 400);
    }
    try {
      const redirectUrl = await startAuthorization(pluginId, "google", env as unknown as OAuthEnv, url);
      return Response.redirect(redirectUrl, 302);
    } catch (error) {
      const code = error instanceof OAuthError ? error.code : "oauth_start_failed";
      console.error(JSON.stringify({ event: "oauth_start_failed", pluginId, code }));
      return json({ error: code }, 400);
    }
  }

  if (request.method === "GET" && url.pathname === "/settings/oauth/callback") {
    const authError = await requireAdmin(request, env.ADMIN_TOKEN);
    if (authError) return authError;
    try {
      const { pluginId } = await handleCallback(url, env as unknown as OAuthEnv);
      // The Gmail preset manifest installs itself the first time its OAuth
      // connection succeeds, so "Connect Gmail" is genuinely one click.
      if (pluginId === "gmail") {
        await new D1ManifestStore(env.DB).upsert(gmailPreset);
      }
      return Response.redirect(new URL(`/settings?connected=${encodeURIComponent(pluginId)}`, url).toString(), 302);
    } catch (error) {
      const code = error instanceof OAuthError ? error.code : "oauth_callback_failed";
      console.error(JSON.stringify({ event: "oauth_callback_failed", code }));
      return json({ error: code }, 400);
    }
  }
  // --- Gmail/Google OAuth (ADR-0033): end ---

  // --- Door OAuth connectors (ADR-0035): begin ---
  // The consent page sits behind the same sign-in as /settings: for a single-user
  // deployment, approving a connector is entering ADMIN_TOKEN. CSRF on the POST is the
  // OAuthProvider library's job (a single-use, cookie-bound consent handle) — see
  // oauth-server.ts's module comment.
  if (url.pathname === "/authorize" && (request.method === "GET" || request.method === "POST")) {
    const authError = await requireAdmin(request, env.ADMIN_TOKEN);
    if (authError) return authError;
    return handleAuthorize(request, oauthHelpers, doorUserId(env));
  }

  if (request.method === "POST" && url.pathname === "/settings/oauth/apps/revoke") {
    const authError = await requireAdmin(request, env.ADMIN_TOKEN);
    if (authError) return authError;
    if (request.headers.get("origin") !== url.origin) {
      return new Response("Invalid request origin.", { status: 403 });
    }
    return handleRevokeApp(request, oauthHelpers, doorUserId(env));
  }
  // --- Door OAuth connectors (ADR-0035): end ---

  if (url.pathname === "/settings" || url.pathname.startsWith("/settings/")) {
    const authError = await requireAdmin(request, env.ADMIN_TOKEN);
    if (authError) return authError;
    if (
      request.method === "GET" &&
      env.ASSETS &&
      url.searchParams.get("ssr") !== "1" &&
      (url.pathname === "/settings" || url.pathname === "/settings/sources/add")
    ) {
      const dest = new URL("/panel/settings/", url);
      dest.search = url.search;
      if (url.pathname === "/settings/sources/add") dest.searchParams.set("add", "1");
      return Response.redirect(dest.toString(), 302);
    }
    const isActionOnlyPost =
      request.method === "POST" &&
      (url.pathname === "/settings/sync-now" ||
        url.pathname === "/settings/start-scheduler" ||
        url.pathname.endsWith("/enabled") ||
        url.pathname.endsWith("/add") ||
        url.pathname.endsWith("/disconnect"));
    const [lastCycle, itemCounts, gmailConnected, status, grants] = isActionOnlyPost
      ? [{ at: null, byPlugin: {} }, {}, false, { schedulerRunning: true }, []]
      : await Promise.all([
          loadLastCycle(env.DB),
          itemCountsByPlugin(env.DB),
          new D1OAuthTokenStore(env.DB).has("gmail"),
          operationalStatus(env),
          listConnectedApps(oauthHelpers, doorUserId(env)),
        ]);
    return handleSettings(request, {
      adminToken: env.ADMIN_TOKEN,
      repository: new D1SettingsRepository(env.DB),
      sourceEnv: env,
      credentials: new D1SourceCredentialStore(env.DB, env.ADMIN_TOKEN),
      lastCycle,
      itemCounts,
      mcpToken: env.MCP_TOKEN,
      connections: {
        mcp: Boolean(env.MCP_TOKEN),
        google: Boolean((env as unknown as OAuthEnv).PLUGIN_SECRET_GOOGLE_CLIENT_ID && (env as unknown as OAuthEnv).PLUGIN_SECRET_GOOGLE_CLIENT_SECRET),
        gmailConnected,
      },
      status,
      oauth: { grants },
      db: env.DB,
      browser: env.BROWSER ? createBrowserRunLogin(env.BROWSER) : undefined,
      fetch: (input, init) => fetch(input, init),
      waitUntil: typeof context?.waitUntil === "function" ? (promise) => context.waitUntil(promise) : undefined,
      runSync: async () => {
        const cycle = await runCycle(env, true);
        const failed = cycle.sources.find((source) => source.lastError);
        return failed ? { ok: false, error: `${failed.plugin}: ${failed.lastError}` } : { ok: true };
      },
      startScheduler: async () => {
        try {
          const id = env.SCHEDULER.idFromName("primary");
          const response = await env.SCHEDULER.get(id).fetch(new Request("https://scheduler/start", { method: "POST" }));
          return response.ok ? { ok: true } : { ok: false, error: `scheduler responded ${response.status}` };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : "start_failed" };
        }
      },
    });
  }

  if (url.pathname === "/schedule") {
    if (!bearerOk(request, env.ADMIN_TOKEN)) {
      return json({ error: "unauthorized" }, 401);
    }
    const path = request.method === "POST" ? "/start" : request.method === "DELETE" ? "/stop" : "/status";
    const id = env.SCHEDULER.idFromName("primary");
    return env.SCHEDULER.get(id).fetch(new Request(`https://scheduler${path}`, { method: request.method }));
  }

  if (url.pathname === "/mcp/admin") {
    // The operator surface (ADR-0030): the kernel-shaped tools, bearer
    // ADMIN_TOKEN. Client agents never mount this, and — unlike /mcp — the
    // default export routes this path here directly, bypassing the OAuth
    // provider entirely, so an OAuth access token cannot authenticate here
    // even if presented as a bearer.
    if (!bearerOk(request, env.ADMIN_TOKEN)) {
      return json({ error: "unauthorized" }, 401);
    }
    if (request.method !== "POST") {
      return new Response(JSON.stringify({ error: "method_not_allowed" }), {
        status: 405,
        headers: { "content-type": "application/json", allow: "POST" },
      });
    }
    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
      sessionIdGenerator: undefined,
    });
    const server = createAdminMcpServer(new D1McpRepository(env.DB), { db: env.DB });
    await server.connect(transport);
    return transport.handleRequest(request);
  }

  if (request.method === "POST" && url.pathname === "/probe") {
    if (!bearerOk(request, env.ADMIN_TOKEN)) {
      return json({ error: "unauthorized" }, 401);
    }

    try {
      return json(
        await probeMoodle({
          MOODLE_BASE_URL: env.MOODLE_BASE_URL,
          MOODLE_SESSION: env.MOODLE_SESSION ?? "",
        }),
      );
    } catch (error) {
      const code = error instanceof MoodleProbeError ? error.code : "probe_failed";
      console.error(JSON.stringify({ event: "moodle_probe_failed", code }));
      return json({ error: code }, 502);
    }
  }

  if (request.method === "POST" && url.pathname === "/sync") {
    if (!bearerOk(request, env.ADMIN_TOKEN)) {
      return json({ error: "unauthorized" }, 401);
    }
    const cycle = await runCycle(env, true);
    return json(cycle, cycle.sources.some((source) => source.lastError) ? 207 : 200);
  }

  return json({ error: "not_found" }, 404);
}

export default {
  async fetch(request: Request, env: Env, context: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    noteBuild(env.CF_VERSION_METADATA);

    // The OAuthProvider's apiRoute matching treats any sub-path of "/mcp" as the door's own
    // resource, by design (it's meant for REST-style resource hierarchies) — that would swallow
    // "/mcp/admin" too, routing an OAuth- or MCP_TOKEN-authenticated request straight to the door
    // handler instead of the admin one, and rejecting a plain ADMIN_TOKEN bearer as an invalid
    // OAuth token before defaultFetch ever runs. So this one path skips the provider entirely and
    // goes straight to defaultFetch, which gates it with its own bearer-ADMIN_TOKEN check — the
    // only way to structurally guarantee an OAuth access token can never reach it.
    if (url.pathname === "/mcp/admin") {
      return defaultFetch(request, env, context);
    }

    // Wraps everything else (ADR-0035): the provider owns `/mcp` itself (bearer MCP_TOKEN or an
    // OAuth access token — see oauth-server.ts's resolveExternalToken), the token/registration/
    // well-known endpoints, and hands the rest to defaultFetch above.
    const provider = createOAuthProvider(env, url.origin, handleDoor, defaultFetch);
    return provider.fetch(request, env, context);
  },
} satisfies ExportedHandler<Env>;
