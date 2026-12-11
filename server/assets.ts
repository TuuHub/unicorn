// Static asset Fetcher backed by a local directory (`dist/web`), implementing the subset of
// Cloudflare Workers Static Assets that `src/panel-api.ts` and `server/app.ts` use.
//
// - Exact paths only (no directory listings, no implicit index.html fallback; callers like
//   `servePanelSpa` request `/panel/index.html` explicitly).
// - Strict path containment inside `root` (blocks `..`, NUL bytes, backslashes, and symlinks
//   resolving outside `root`).
// - Content types by extension and cache headers matching `web/public/_headers`.
// - Conditional GET (`If-None-Match` -> 304) and zero-body `HEAD` support.

import { realpathSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

const PUBLIC_ASSET_FILES = new Set(["/icon.svg", "/apple-icon.png", "/favicon.ico"]);

/** Public static assets served before session checks so the Next.js panel loads cleanly. */
export function isPublicAsset(pathname: string): boolean {
  return pathname.startsWith("/_next/static/") || PUBLIC_ASSET_FILES.has(pathname);
}

function cacheControlFor(pathname: string): string {
  if (pathname.startsWith("/_next/static/")) {
    return "public, max-age=31536000, immutable";
  }
  if (PUBLIC_ASSET_FILES.has(pathname)) {
    return "public, max-age=86400";
  }
  if (pathname.startsWith("/panel/") && pathname.endsWith(".txt")) {
    return "public, max-age=300";
  }
  if (pathname.endsWith(".html")) {
    return "private, no-store";
  }
  return "public, max-age=3600";
}

function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (trimmed === "*") return true;
  const bare = etag.startsWith("W/") ? etag.slice(2) : etag;
  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!token) continue;
    const normalized = token.startsWith("W/") ? token.slice(2) : token;
    if (normalized === bare) return true;
  }
  return false;
}

export function directoryAssets(root: string): Fetcher {
  let canonicalRoot: string;
  try {
    canonicalRoot = realpathSync(resolve(root));
  } catch {
    canonicalRoot = resolve(root);
  }
  const rootPrefix = canonicalRoot.endsWith(sep) ? canonicalRoot : `${canonicalRoot}${sep}`;

  const fetchAsset = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const method = request.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return new Response("Method not allowed.", { status: 405, headers: { allow: "GET, HEAD" } });
    }

    const url = new URL(request.url);
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(url.pathname);
    } catch {
      return new Response("Not found.", { status: 404 });
    }

    if (
      !decodedPath.startsWith("/") ||
      decodedPath.includes("\0") ||
      decodedPath.includes("\\") ||
      decodedPath.endsWith("/")
    ) {
      return new Response("Not found.", { status: 404 });
    }

    const segments = decodedPath.slice(1).split("/");
    if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
      return new Response("Not found.", { status: 404 });
    }

    const candidate = resolve(canonicalRoot, ...segments);
    if (!candidate.startsWith(rootPrefix)) {
      return new Response("Not found.", { status: 404 });
    }

    let resolvedPath: string;
    let info;
    try {
      resolvedPath = await realpath(candidate);
      if (!resolvedPath.startsWith(rootPrefix)) {
        return new Response("Not found.", { status: 404 });
      }
      info = await stat(resolvedPath);
    } catch {
      return new Response("Not found.", { status: 404 });
    }

    if (!info.isFile()) {
      return new Response("Not found.", { status: 404 });
    }

    const contentType = CONTENT_TYPES[extname(resolvedPath).toLowerCase()] ?? "application/octet-stream";
    const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
    const headers: Record<string, string> = {
      "content-type": contentType,
      "cache-control": cacheControlFor(decodedPath),
      etag,
      "x-content-type-options": "nosniff",
    };

    if (etagMatches(request.headers.get("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers });
    }

    if (method === "HEAD") {
      headers["content-length"] = String(info.size);
      return new Response(null, { status: 200, headers });
    }

    const body = await readFile(resolvedPath);
    headers["content-length"] = String(body.byteLength);
    return new Response(body, { status: 200, headers });
  };

  return { fetch: fetchAsset } as unknown as Fetcher;
}
