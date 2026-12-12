// Node's http server speaking the Fetch API the Worker code is written against.

import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable, Transform } from "node:stream";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

const COMPRESS_MIN_BYTES = 1024;
const COMPRESSED_CACHE_LIMIT = 256;
const compressedCache = new Map<string, Buffer>();
const BROTLI_OPTIONS = {
  params: {
    [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
    [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
  },
};

export function compressedCacheSize(): number {
  return compressedCache.size;
}

export function clearCompressedCacheForTest(): void {
  compressedCache.clear();
}

function getCachedCompressed(key: string): Buffer | null {
  const hit = compressedCache.get(key);
  if (!hit) return null;
  compressedCache.delete(key);
  compressedCache.set(key, hit);
  return hit;
}

function setCachedCompressed(key: string, buf: Buffer): void {
  if (compressedCache.has(key)) {
    compressedCache.delete(key);
  } else if (compressedCache.size >= COMPRESSED_CACHE_LIMIT) {
    const oldest = compressedCache.keys().next().value;
    if (oldest !== undefined) compressedCache.delete(oldest);
  }
  compressedCache.set(key, buf);
}

export function pickCompression(acceptEncoding: string | undefined): "br" | "gzip" | null {
  if (!acceptEncoding) return null;
  let brQ = 0;
  let gzipQ = 0;
  for (const rawPart of acceptEncoding.split(",")) {
    const [rawToken, ...params] = rawPart.trim().split(";");
    const token = rawToken?.trim().toLowerCase();
    if (token !== "br" && token !== "gzip") continue;
    let q = 1;
    for (const param of params) {
      const trimmed = param.trim().toLowerCase();
      if (trimmed.startsWith("q=")) {
        const parsed = Number(trimmed.slice(2));
        q = Number.isFinite(parsed) ? parsed : 0;
      }
    }
    if (token === "br" && q > brQ) brQ = q;
    if (token === "gzip" && q > gzipQ) gzipQ = q;
  }
  if (brQ <= 0 && gzipQ <= 0) return null;
  // Prefer brotli on ties (better ratio for HTML/JSON at quality 4 with sub-ms CPU).
  return brQ >= gzipQ ? "br" : "gzip";
}

export function isCompressibleContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const mime = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (!mime || mime === "text/event-stream") return false;
  return (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/javascript" ||
    mime === "application/xml" ||
    mime === "image/svg+xml" ||
    mime.endsWith("+json") ||
    mime.endsWith("+xml")
  );
}

function mergeVary(existing: string | string[] | undefined, value: string): string {
  const current = Array.isArray(existing) ? existing.join(", ") : existing;
  if (!current) return value;
  const tokens = current
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.includes("*") || tokens.includes(value.toLowerCase())) return current;
  return `${current}, ${value}`;
}

export class PayloadTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Request body exceeds ${maxBytes} bytes.`);
    this.name = "PayloadTooLargeError";
  }
}

export function toRequest(req: IncomingMessage, publicUrl: string, maxBodyBytes?: number): Request {
  const url = new URL(req.url ?? "/", publicUrl);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) value.forEach((entry) => headers.append(key, entry));
    else headers.set(key, value);
  }
  const method = req.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  if (hasBody && maxBodyBytes !== undefined) {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > maxBodyBytes) {
      throw new PayloadTooLargeError(maxBodyBytes);
    }
  }
  let bodyStream: ReadableStream | undefined;
  if (hasBody) {
    if (maxBodyBytes !== undefined) {
      let seen = 0;
      const limiter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          seen += chunk.byteLength;
          if (seen > maxBodyBytes) {
            callback(new PayloadTooLargeError(maxBodyBytes));
            return;
          }
          callback(null, chunk);
        },
      });
      req.pipe(limiter);
      bodyStream = Readable.toWeb(limiter) as unknown as ReadableStream;
    } else {
      bodyStream = Readable.toWeb(req) as unknown as ReadableStream;
    }
  }
  return new Request(url, {
    method,
    headers,
    body: bodyStream,
    // Required by Node's fetch implementation whenever the body is a stream.
    ...(hasBody ? { duplex: "half" } : {}),
  } as RequestInit);
}

/**
 * Computes the compression cache scope for a response.
 * Public responses that do not vary on Cookie/Authorization share a single scope across all
 * visitors; private or credential-varying responses stay isolated by cookie/authorization hash.
 */
export function computeCacheScope(
  reqUrl: string,
  reqHeaders: IncomingMessage["headers"],
  response: Response,
): string | undefined {
  if (
    response.headers.has("content-encoding") ||
    response.status < 200 ||
    response.status === 204 ||
    response.status === 304
  ) {
    return undefined;
  }
  const cc = response.headers.get("cache-control") ?? "";
  if (/\bno-store\b/i.test(cc)) {
    return undefined;
  }
  const varyTokens = new Set(
    (response.headers.get("vary") ?? "")
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );
  if (
    /\bpublic\b/i.test(cc) &&
    !/\bprivate\b/i.test(cc) &&
    !varyTokens.has("*") &&
    !varyTokens.has("cookie") &&
    !varyTokens.has("authorization")
  ) {
    return `public:${reqUrl}`;
  }
  return createHash("sha256")
    .update(`${reqUrl}\0${reqHeaders.cookie ?? ""}\0${reqHeaders.authorization ?? ""}`)
    .digest("base64url");
}

export async function sendResponse(
  res: ServerResponse,
  response: Response,
  acceptEncoding?: string,
  method?: string,
  cacheScope?: string,
): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, key) => {
    if (key === "set-cookie") return;
    headers[key] = value;
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) headers["set-cookie"] = cookies;

  const isHead = (method ?? "GET").toUpperCase() === "HEAD";
  const rawContentType = response.headers.get("content-type");
  const hasContentType = isCompressibleContentType(rawContentType);
  // RFC 9110: 304 Not Modified must preserve the same Vary header as the 200 response.
  // Only add Vary: Accept-Encoding when the representation is compressible (or when Content-Type
  // was omitted on a 304 that already declares Vary, such as panel HTML 304 responses).
  if (
    response.status === 304 &&
    (hasContentType || (!rawContentType && headers["vary"] !== undefined))
  ) {
    headers["vary"] = mergeVary(headers["vary"], "Accept-Encoding");
  }

  const canHaveBody = !isHead && response.body !== null && response.status >= 200 && response.status !== 204 && response.status !== 304;
  const compressible =
    !response.headers.has("content-encoding") &&
    hasContentType &&
    response.status >= 200 &&
    response.status !== 204 &&
    response.status !== 304;

  if (isHead) {
    if (compressible) {
      headers["vary"] = mergeVary(headers["vary"], "Accept-Encoding");
    }
    void response.body?.cancel().catch(() => undefined);
    res.writeHead(response.status, headers);
    res.end();
    return;
  }

  const encoding = canHaveBody && compressible ? pickCompression(acceptEncoding) : null;

  if (encoding) {
    headers["vary"] = mergeVary(headers["vary"], "Accept-Encoding");
    const etag = typeof headers["etag"] === "string" ? headers["etag"] : null;
    const noStore = /\bno-store\b/i.test(response.headers.get("cache-control") ?? "");
    const raw = Buffer.from(await response.arrayBuffer());
    if (raw.byteLength > COMPRESS_MIN_BYTES) {
      let compressed: Buffer | null = null;
      let cacheKey: string | null = null;
      if (!noStore) {
        // Cryptographic SHA-256 of the actual response bytes (+ optional route/tenant scope)
        // guarantees zero cross-tenant or non-crypto ETag collisions while still skipping
        // repeated Brotli/Gzip CPU work on identical payloads. Never cache `no-store` responses.
        const bodyHash = createHash("sha256").update(raw).digest("base64url");
        cacheKey = cacheScope ? `${encoding}:${cacheScope}:${bodyHash}` : `${encoding}:${bodyHash}`;
        compressed = getCachedCompressed(cacheKey);
      }
      if (!compressed) {
        compressed = encoding === "br" ? await brotliCompressAsync(raw, BROTLI_OPTIONS) : await gzipAsync(raw, { level: 6 });
        if (cacheKey && compressed.byteLength < raw.byteLength) {
          setCachedCompressed(cacheKey, compressed);
        }
      }
      if (compressed.byteLength < raw.byteLength) {
        headers["content-encoding"] = encoding;
        headers["content-length"] = String(compressed.byteLength);
        if (etag && etag.startsWith('"')) {
          headers["etag"] = `W/${etag}`;
        }
        res.writeHead(response.status, headers);
        res.end(compressed);
        return;
      }
    }
    headers["content-length"] = String(raw.byteLength);
    res.writeHead(response.status, headers);
    res.end(raw);
    return;
  }

  if (compressible) {
    headers["vary"] = mergeVary(headers["vary"], "Accept-Encoding");
  }
  res.writeHead(response.status, headers);
  if (!response.body) {
    res.end();
    return;
  }
  const isClosed = () => Boolean(res.destroyed || res.writableEnded || (res as unknown as { closed?: boolean }).closed);
  if (isClosed()) {
    await response.body.cancel().catch(() => undefined);
    return;
  }
  const reader = response.body.getReader();
  let streamDone = false;
  let clientClosed = false;
  const active: { cleanup: (() => void) | null } = { cleanup: null };
  const onClientClose = () => {
    clientClosed = true;
    void reader.cancel().catch(() => undefined);
  };
  if (typeof (res as unknown as { once?: unknown }).once === "function") {
    res.once("close", onClientClose);
    res.once("error", onClientClose);
  }
  try {
    for (;;) {
      if (clientClosed || isClosed()) break;
      const { done, value } = await reader.read();
      if (done) {
        streamDone = true;
        break;
      }
      if (clientClosed || isClosed()) break;
      if (!res.write(value)) {
        if (isClosed()) break;
        if (typeof (res as unknown as { once?: unknown }).once === "function") {
          const aborted = await new Promise<boolean>((resolve) => {
            let settled = false;
            const finish = (didAbort: boolean) => {
              if (settled) return;
              settled = true;
              cleanup();
              resolve(didAbort);
            };
            const onDrain = () => finish(false);
            const onAbort = () => finish(true);
            const cleanup = () => {
              res.off?.("drain", onDrain);
              res.off?.("close", onAbort);
              res.off?.("error", onAbort);
              if (active.cleanup === cleanup) active.cleanup = null;
            };
            active.cleanup = cleanup;
            res.once("drain", onDrain);
            res.once("close", onAbort);
            res.once("error", onAbort);
            if (isClosed()) {
              finish(true);
            }
          });
          if (aborted || isClosed()) break;
        }
      }
    }
  } finally {
    res.off?.("close", onClientClose);
    res.off?.("error", onClientClose);
    active.cleanup?.();
    if (!streamDone) {
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
    if (!res.writableEnded && !res.destroyed) {
      res.end();
    }
  }
}

/**
 * The client IP for rate limiting when behind a trusted proxy.
 * Prefers `CF-Connecting-IP` (Cloudflare's verified visitor IP; behind Cloudflare, X-Forwarded-For
 * from Caddy/Traefik otherwise lists a Cloudflare edge IP) and falls back to the first hop of
 * `X-Forwarded-For`, then the socket peer address.
 */
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const cf = req.headers["cf-connecting-ip"];
    const cfIp = (Array.isArray(cf) ? cf[0] : cf)?.trim();
    if (cfIp) return cfIp;
    const forwarded = req.headers["x-forwarded-for"];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? "unknown";
}
