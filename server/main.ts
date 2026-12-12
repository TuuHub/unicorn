// Entry point of the hosted, multi-tenant unicorn (ADR-0046). Built into dist/server.mjs by
// `npm run server:build` and run with `node dist/server.mjs` (see docs/HOSTED.md, Dockerfile).
//
// Configuration, all through the environment:
//   UNICORN_PUBLIC_URL       required  https://unicorn.example.com — what browsers and MCP clients use
//   UNICORN_SECRET           required  ≥32 random chars; derives every tenant's keys. Never rotate it
//                                      casually: stored source tokens become undecryptable (ADR-0039).
//   UNICORN_DATA_DIR         ./data    control.sqlite + tenants/<id>.sqlite
//   UNICORN_MIGRATIONS       ./migrations
//   UNICORN_WEB_DIR          ./dist/web  Next.js panel bundle; used only if panel/index.html exists
//   PORT                     8787
//   UNICORN_OPERATOR         "the operator of this instance"  — shown on the landing page
//   UNICORN_SIGNUP           open | invite | closed   (default open; forced closed in demo mode)
//   UNICORN_SIGNUP_CODE      invite code when UNICORN_SIGNUP=invite
//   UNICORN_MAX_ACCOUNTS     optional cap on sign-ups
//   UNICORN_MAX_OPEN_TENANTS optional LRU cap on simultaneously open SQLite handles (default 64, 32 in demo)
//   UNICORN_TRUST_PROXY      1 when behind Caddy/Traefik/nginx (use CF-Connecting-IP / X-Forwarded-For)
//   UNICORN_DEMO             1 enables per-visitor isolated demo mode (blocks outbound fetch, auto-GC)
//   UNICORN_DEMO_TOKEN       unicorn-demo   pre-filled demo token
//   UNICORN_DEMO_TTL_HOURS   24             lifetime of each visitor's copy in hours
//   UNICORN_DEMO_MAX         500            maximum concurrent demo copies (oldest evicted when full)
//   UNICORN_DEMO_PER_IP      12             maximum new demo copies per IP per hour
//   UNICORN_DEMO_REGISTER_PER_IP 20         maximum OAuth DCR /register calls per IP per hour
//   UNICORN_DEMO_MCP_PER_MIN 60             maximum /mcp calls per tenant per minute in demo mode
//   UNICORN_DEMO_WRITES_PER_MIN 120         maximum /panel & /settings POST writes per tenant per minute
//   UNICORN_BUILD_ID         optional short SHA / build tag shown on /health and sign-in footer
//   UNICORN_BUILD_TIMESTAMP  optional ISO build timestamp shown on sign-in footer
//   MOODLE_BASE_URL, CANVAS_BASE_URL            defaults for every tenant
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET      enable "Connect Gmail" for every tenant (disabled in demo)

import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { noteBuild } from "../src/build-info";
import { createHostedApp } from "./app";
import { directoryAssets } from "./assets";
import { ControlStore } from "./control";
import { blockOutboundFetch, DEFAULT_DEMO_OPTIONS, DemoInstances } from "./demo";
import { clientIp, PayloadTooLargeError, sendResponse, toRequest } from "./http";
import { HostedScheduler } from "./scheduler";
import { TenantManager } from "./tenants";

const DEMO_MAX_BODY_BYTES = 1024 * 1024; // 1 MiB
const HOSTED_MAX_BODY_BYTES = 4 * 1024 * 1024; // 4 MiB

async function main(): Promise<void> {
  const env = process.env;
  const publicUrl = required("UNICORN_PUBLIC_URL").replace(/\/+$/, "");
  const secret = required("UNICORN_SECRET");
  if (secret.length < 32) fail("UNICORN_SECRET must be at least 32 characters (try: openssl rand -base64 48).");
  const dataDir = resolve(env.UNICORN_DATA_DIR ?? "./data");
  mkdirSync(dataDir, { recursive: true });

  if (env.UNICORN_BUILD_ID) {
    noteBuild({ id: env.UNICORN_BUILD_ID, timestamp: env.UNICORN_BUILD_TIMESTAMP || undefined });
  }

  const demoEnabled = env.UNICORN_DEMO === "1";
  if (demoEnabled) {
    blockOutboundFetch();
  }

  // Quiet node:sqlite's "experimental" warning; everything else still prints.
  process.removeAllListeners("warning");
  process.on("warning", (warning) => {
    if (warning.name === "ExperimentalWarning" && /SQLite/.test(warning.message)) return;
    console.error(warning);
  });
  const { DatabaseSync } = await import("node:sqlite");

  const webDir = resolve(env.UNICORN_WEB_DIR ?? "./dist/web");
  const assets = existsSync(join(webDir, "panel", "index.html")) ? directoryAssets(webDir) : undefined;

  const demoTtlHours = parsePositiveNumber(env.UNICORN_DEMO_TTL_HOURS, 24);
  const demoTtlMs = demoTtlHours * 60 * 60 * 1000;
  const maxOpenTenants = env.UNICORN_MAX_OPEN_TENANTS ? parsePositiveInt(env.UNICORN_MAX_OPEN_TENANTS, demoEnabled ? 32 : 64) : undefined;

  const control = new ControlStore(new DatabaseSync(join(dataDir, "control.sqlite")), secret);
  const tenants = new TenantManager(
    DatabaseSync,
    control,
    {
      dataDir,
      migrationsDir: resolve(env.UNICORN_MIGRATIONS ?? "./migrations"),
      moodleBaseUrl: env.MOODLE_BASE_URL ?? "https://learning.monash.edu",
      canvasBaseUrl: env.CANVAS_BASE_URL,
      googleClientId: demoEnabled ? undefined : env.GOOGLE_CLIENT_ID,
      googleClientSecret: demoEnabled ? undefined : env.GOOGLE_CLIENT_SECRET,
      maxOpenTenants,
      assets,
      demo: demoEnabled,
      demoTtlMs: demoEnabled ? demoTtlMs : undefined,
      publicUrl,
    },
    control.kv(),
  );

  const demo = demoEnabled
    ? new DemoInstances(control, tenants, {
        token: env.UNICORN_DEMO_TOKEN || DEFAULT_DEMO_OPTIONS.token,
        ttlMs: demoTtlMs,
        maxInstances: parsePositiveInt(env.UNICORN_DEMO_MAX, DEFAULT_DEMO_OPTIONS.maxInstances),
        perIpPerHour: parsePositiveInt(env.UNICORN_DEMO_PER_IP, DEFAULT_DEMO_OPTIONS.perIpPerHour),
        registerPerIpPerHour: parsePositiveInt(env.UNICORN_DEMO_REGISTER_PER_IP, DEFAULT_DEMO_OPTIONS.registerPerIpPerHour),
        mcpPerMinute: parsePositiveInt(env.UNICORN_DEMO_MCP_PER_MIN, DEFAULT_DEMO_OPTIONS.mcpPerMinute),
        panelWritesPerMinute: parsePositiveInt(env.UNICORN_DEMO_WRITES_PER_MIN, DEFAULT_DEMO_OPTIONS.panelWritesPerMinute),
      })
    : undefined;

  const signup = demoEnabled ? "closed" : (env.UNICORN_SIGNUP ?? "open");
  const operator = env.UNICORN_OPERATOR ?? "the operator of this instance";

  const trustProxy = env.UNICORN_TRUST_PROXY === "1";

  const app = createHostedApp({
    control,
    tenants,
    config: {
      publicUrl,
      operator,
      repoUrl: env.UNICORN_REPO_URL ?? "https://github.com/TuuHub/unicorn",
      signupOpen: !demoEnabled && signup !== "closed",
      signupCode: !demoEnabled && signup === "invite" ? env.UNICORN_SIGNUP_CODE : undefined,
      maxAccounts: !demoEnabled && env.UNICORN_MAX_ACCOUNTS ? Number(env.UNICORN_MAX_ACCOUNTS) : undefined,
      assets,
      demo,
      trustProxy,
    },
  });
  const maxBodyBytes = demoEnabled ? DEMO_MAX_BODY_BYTES : HOSTED_MAX_BODY_BYTES;

  const server = createServer((req, res) => {
    let request: Request;
    try {
      request = toRequest(req, publicUrl, maxBodyBytes);
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        req.resume();
        res.writeHead(413, { "content-type": "application/json" });
        res.end('{"error":"payload_too_large"}');
        return;
      }
      throw error;
    }
    const acceptEncoding = Array.isArray(req.headers["accept-encoding"])
      ? req.headers["accept-encoding"].join(",")
      : req.headers["accept-encoding"];
    const cacheScope = createHash("sha256")
      .update(`${req.url ?? "/"}\0${req.headers.cookie ?? ""}\0${req.headers.authorization ?? ""}`)
      .digest("base64url");
    app
      .fetch(request, clientIp(req, trustProxy))
      .then((response) => sendResponse(res, response, acceptEncoding, req.method, cacheScope))
      .catch((error) => {
        if (error instanceof PayloadTooLargeError || error?.cause instanceof PayloadTooLargeError) {
          if (!res.headersSent) res.writeHead(413, { "content-type": "application/json" });
          res.end('{"error":"payload_too_large"}');
          return;
        }
        console.error(JSON.stringify({ event: "unhandled", message: error instanceof Error ? error.message : String(error) }));
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
        res.end('{"error":"internal_error"}');
      });
  });

  // Tight HTTP timeouts guard against Slowloris / stalled connections.
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 15_000;
  server.maxRequestsPerSocket = 200;

  const scheduler = new HostedScheduler({ control, tenants, demo });
  const port = Number(env.PORT ?? 8787);
  server.listen(port, () => {
    console.log(
      JSON.stringify({
        event: "listening",
        port,
        publicUrl,
        mode: demoEnabled ? "demo" : "hosted",
        webAssets: Boolean(assets),
        accounts: control.count(),
        signup,
      }),
    );
    scheduler.start();
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    scheduler.stop();
    const forceExit = setTimeout(() => {
      tenants.closeAll();
      control.close();
      process.exit(0);
    }, 5_000);
    forceExit.unref?.();
    server.close(() => {
      clearTimeout(forceExit);
      tenants.closeAll();
      control.close();
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parsePositiveNumber(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) fail(`${name} is required. See docs/HOSTED.md.`);
  return value!;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

void main();
