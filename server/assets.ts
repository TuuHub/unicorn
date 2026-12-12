// Static asset Fetcher backed by a local directory (`dist/web`), implementing the subset of
// Cloudflare Workers Static Assets that `src/panel-api.ts` and `server/app.ts` use.
//
// - Exact paths only (no directory listings, no implicit index.html fallback; callers like
//   `servePanelSpa` request `/panel/index.html` explicitly).
// - Strict path containment inside `root` (blocks `..`, NUL bytes, backslashes, and symlinks
//   resolving outside `root`).
// - Content types by extension and cache headers matching `web/public/_headers`.
// - In-memory entry- & byte-bounded asset cache with lazy per-encoding Brotli (quality 5) &
//   Gzip (level 6) compression on negotiated GETs (zero compression overhead on cold HEAD,
//   identity clients, 304s, or internal SPA template reads), conditional GET (`If-None-Match` ->
//   304 without disk reads), and header-consistent zero-body `HEAD` support.

import { realpathSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { isCompressibleContentType, pickCompression } from "./http";

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

const ASSET_CACHE_LIMIT = 512;
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const PRECOMPRESS_MIN_BYTES = 1024;

export interface DirectoryAssetsOptions {
  maxEntries?: number;
  maxBytes?: number;
}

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

interface CachedAsset {
  resolvedPath: string;
  contentType: string;
  cacheControl: string;
  immutable: boolean;
  etag: string;
  size: number;
  mtimeMs: number;
  compressible: boolean;
  raw: Buffer;
  // undefined = not yet compressed; null = attempted and skipped (not smaller or failed); Buffer = cached
  br: Buffer | null | undefined;
  gzip: Buffer | null | undefined;
  brInFlight?: Promise<Buffer | null>;
  gzipInFlight?: Promise<Buffer | null>;
}

function entryBytes(entry: CachedAsset): number {
  return entry.raw.byteLength + (entry.br?.byteLength ?? 0) + (entry.gzip?.byteLength ?? 0);
}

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

export function directoryAssets(root: string, options: DirectoryAssetsOptions = {}): Fetcher {
  let canonicalRoot: string;
  try {
    canonicalRoot = realpathSync(resolve(root));
  } catch {
    canonicalRoot = resolve(root);
  }
  const rootPrefix = canonicalRoot.endsWith(sep) ? canonicalRoot : `${canonicalRoot}${sep}`;
  const maxEntries = Math.max(1, options.maxEntries ?? ASSET_CACHE_LIMIT);
  const maxBytes = Math.max(1, options.maxBytes ?? MAX_CACHE_BYTES);

  const cache = new Map<string, CachedAsset>();
  const inFlight = new Map<string, Promise<CachedAsset | null>>();
  let totalBytes = 0;

  function deleteCached(key: string): void {
    const existing = cache.get(key);
    if (!existing) return;
    totalBytes -= entryBytes(existing);
    cache.delete(key);
  }

  function evictToBudget(reserveBytes = 0, protectKey?: string): void {
    while (cache.size > 0 && (cache.size > maxEntries || totalBytes + reserveBytes > maxBytes)) {
      let evicted = false;
      for (const key of cache.keys()) {
        if (key === protectKey) continue;
        deleteCached(key);
        evicted = true;
        break;
      }
      if (!evicted) break;
    }
  }

  function getCached(key: string): CachedAsset | undefined {
    const hit = cache.get(key);
    if (!hit) return undefined;
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }

  function setCached(key: string, entry: CachedAsset): void {
    deleteCached(key);
    const size = entryBytes(entry);
    if (size > maxBytes) {
      // Asset larger than the entire byte budget: serve directly without evicting everything.
      return;
    }
    while (cache.size > 0 && (cache.size >= maxEntries || totalBytes + size > maxBytes)) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      deleteCached(oldest);
    }
    cache.set(key, entry);
    totalBytes += size;
  }

  function attachCompressed(key: string, entry: CachedAsset, kind: "br" | "gzip", buf: Buffer | null): void {
    if (entry[kind] !== undefined) return;
    if (!buf || buf.byteLength >= entry.raw.byteLength) {
      entry[kind] = null;
      return;
    }
    const stillCached = cache.get(key) === entry;
    if (!stillCached) {
      entry[kind] = buf;
      return;
    }
    if (entryBytes(entry) + buf.byteLength > maxBytes) {
      // Don't retain the variant in cache if the single entry alone would blow the byte budget.
      return;
    }
    entry[kind] = buf;
    totalBytes += buf.byteLength;
    evictToBudget(0, key);
  }

  async function ensureCompressed(key: string, entry: CachedAsset, kind: "br" | "gzip"): Promise<Buffer | null> {
    const existing = entry[kind];
    if (existing !== undefined) return existing;
    const inflightKey = kind === "br" ? "brInFlight" : "gzipInFlight";
    let task = entry[inflightKey];
    if (!task) {
      task = (
        kind === "br"
          ? brotliCompressAsync(entry.raw, {
              params: {
                [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
                [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
                [zlibConstants.BROTLI_PARAM_SIZE_HINT]: entry.raw.byteLength,
              },
            })
          : gzipAsync(entry.raw, { level: 6 })
      )
        .then((buf) => (buf.byteLength < entry.raw.byteLength ? buf : null))
        .catch(() => null)
        .then((buf) => {
          attachCompressed(key, entry, kind, buf);
          return buf;
        })
        .finally(() => {
          if (entry[inflightKey] === task) {
            entry[inflightKey] = undefined;
          }
        });
      entry[inflightKey] = task;
    }
    return task;
  }

  async function loadAsset(decodedPath: string, candidate: string): Promise<CachedAsset | null> {
    let resolvedPath: string;
    let info;
    try {
      resolvedPath = await realpath(candidate);
      if (!resolvedPath.startsWith(rootPrefix)) {
        return null;
      }
      info = await stat(resolvedPath);
    } catch {
      return null;
    }

    if (!info.isFile()) {
      return null;
    }

    const raw = await readFile(resolvedPath);
    const contentType = CONTENT_TYPES[extname(resolvedPath).toLowerCase()] ?? "application/octet-stream";
    const cacheControl = cacheControlFor(decodedPath);
    const immutable = decodedPath.startsWith("/_next/static/");
    const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
    const compressible = isCompressibleContentType(contentType);

    const entry: CachedAsset = {
      resolvedPath,
      contentType,
      cacheControl,
      immutable,
      etag,
      size: info.size,
      mtimeMs: info.mtimeMs,
      compressible,
      raw,
      br: undefined,
      gzip: undefined,
    };
    setCached(decodedPath, entry);
    return entry;
  }

  async function resolveAsset(decodedPath: string, candidate: string): Promise<CachedAsset | null> {
    const cached = getCached(decodedPath);
    if (cached) {
      if (cached.immutable) {
        return cached;
      }
      try {
        const info = await stat(cached.resolvedPath);
        if (info.isFile() && info.size === cached.size && info.mtimeMs === cached.mtimeMs) {
          return cached;
        }
      } catch {
        deleteCached(decodedPath);
        return null;
      }
      deleteCached(decodedPath);
    }

    const pending = inFlight.get(decodedPath);
    if (pending) return pending;

    const task = loadAsset(decodedPath, candidate).finally(() => {
      if (inFlight.get(decodedPath) === task) {
        inFlight.delete(decodedPath);
      }
    });
    inFlight.set(decodedPath, task);
    return task;
  }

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

    const entry = await resolveAsset(decodedPath, candidate);
    if (!entry) {
      return new Response("Not found.", { status: 404 });
    }

    const mayCompress = entry.compressible && entry.raw.byteLength > PRECOMPRESS_MIN_BYTES;
    const headers: Record<string, string> = {
      "content-type": entry.contentType,
      "cache-control": entry.cacheControl,
      etag: entry.etag,
      "x-content-type-options": "nosniff",
    };
    if (mayCompress) {
      headers["vary"] = "Accept-Encoding";
    }

    if (etagMatches(request.headers.get("if-none-match"), entry.etag)) {
      return new Response(null, { status: 304, headers });
    }

    const preferred = mayCompress ? pickCompression(request.headers.get("accept-encoding") ?? undefined) : null;
    let body = entry.raw;
    let encoding: "br" | "gzip" | null = null;
    if (method === "HEAD") {
      // Never block HEAD on compression; reuse only the negotiated cached variant when present.
      if (preferred === "br" && entry.br) {
        body = entry.br;
        encoding = "br";
      } else if (preferred === "gzip" && entry.gzip) {
        body = entry.gzip;
        encoding = "gzip";
      }
    } else if (preferred === "br") {
      const compressed = await ensureCompressed(decodedPath, entry, "br");
      if (compressed) {
        body = compressed;
        encoding = "br";
      }
    } else if (preferred === "gzip") {
      const compressed = await ensureCompressed(decodedPath, entry, "gzip");
      if (compressed) {
        body = compressed;
        encoding = "gzip";
      }
    }

    if (encoding) {
      headers["content-encoding"] = encoding;
    }
    headers["content-length"] = String(body.byteLength);

    if (method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }

    return new Response(body, { status: 200, headers });
  };

  return { fetch: fetchAsset } as unknown as Fetcher;
}
