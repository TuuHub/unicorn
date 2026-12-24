// One-time links for files (ADR-0070): the agent's own computer uploads what the student hands in
// and downloads what a site holds, over plain HTTPS. The bytes never pass through the model, which
// could not write out a real PDF as base64 anyway.
//
//   upload    act submit names a file -> a link -> `curl -T report.pdf <link>` -> act submit again
//   download  fetch reads a file      -> a link -> `curl -o sheet.pdf <link>`
//
// A link is its own authorization, so it is narrow: 256 random bits, one file, one direction, one
// use, 15 minutes. Only the token's hash is stored, and the agent log never keeps a link.
//
// Claude has an official file transfer for connectors, but only for ones in its directory, whose
// rules ask the developer to own the API behind them. Moodle and Ed are not ours.

export const TRANSFER_PREFIX = "/transfer/";
/** KV's limit for one value. OnTrack and most Moodle assignments take less. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const LINK_MINUTES = 15;
const KEEP_HOURS = 24;
/** How long an upload waits when the student has to approve the action on the panel first. */
const HELD_DAYS = 14;

export interface StoredUpload {
  id: string;
  name: string;
  bytes: number;
  sha256: string;
  /** When it arrived: a file of this name may have changed on the student's computer since. */
  arrivedAt: string;
}

export interface OfferedLink {
  name: string;
  url: string;
  expiresAt: string;
}

/** The read behind a download link: run when the link is opened, with the sign-ins of that moment. */
export interface DownloadCall {
  source: string;
  op: string;
  args: Record<string, unknown>;
}

export interface TransferFile {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface TransfersDeps {
  db: D1Database;
  /** Where uploaded bytes wait. Absent (offline evals), no links are offered. */
  files: KVNamespace;
  origin: string;
  now?: () => Date;
  /** Test hook for the KV read retries. */
  sleep?: (ms: number) => Promise<void>;
}

interface Row {
  id: string;
  direction: "up" | "down";
  path: string;
  name: string;
  call_json: string | null;
  expires_at: string;
  used_at: string | null;
  bytes: number | null;
  sha256: string | null;
}

export class Transfers {
  private readonly now: () => Date;

  constructor(private readonly deps: TransfersDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  offerUpload(path: string, name: string): Promise<OfferedLink> {
    return this.offer("up", path, name, null);
  }

  offerDownload(path: string, name: string, call: DownloadCall): Promise<OfferedLink> {
    return this.offer("down", path, name, call);
  }

  private async offer(direction: "up" | "down", path: string, name: string, call: DownloadCall | null): Promise<OfferedLink> {
    const token = randomToken();
    const now = this.now();
    const expiresAt = new Date(now.getTime() + LINK_MINUTES * 60_000).toISOString();
    await this.deps.db
      .prepare("INSERT INTO transfers (id, token_hash, direction, path, name, call_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), await sha256Hex(token), direction, path, name, call ? JSON.stringify(call) : null, now.toISOString(), expiresAt)
      .run();
    return { name, url: new URL(`${TRANSFER_PREFIX}${token}`, this.deps.origin).toString(), expiresAt };
  }

  /** The newest file of this name that arrived for this path and is still kept. */
  async received(path: string, name: string): Promise<StoredUpload | null> {
    const row = await this.deps.db
      .prepare(
        `SELECT id, name, bytes, sha256, used_at AS arrivedAt FROM transfers
         WHERE direction = 'up' AND path = ? AND name = ? AND sha256 IS NOT NULL AND kept_until > ?
         ORDER BY used_at DESC LIMIT 1`,
      )
      .bind(path, name, this.now().toISOString())
      .first<StoredUpload>();
    return row ?? null;
  }

  /** An upload's bytes, checked against the fingerprint taken when they arrived. */
  async read(upload: StoredUpload): Promise<Uint8Array> {
    // KV can take a moment to show a new value in another region, so a miss is retried briefly.
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    for (const wait of [0, 300, 1000, 2500]) {
      if (wait) await sleep(wait);
      const stored = await this.deps.files.get(fileKey(upload.id), "arrayBuffer");
      if (!stored) continue;
      const bytes = new Uint8Array(stored);
      if ((await sha256Hex(bytes)) !== upload.sha256) throw new Error(`${upload.name} does not match the file that was uploaded. Upload it again.`);
      return bytes;
    }
    throw new Error(`${upload.name} is no longer here. Call act again with fields.reupload: true for a new upload link.`);
  }

  /** Keeps uploads while an action waits for the student on the panel. */
  async hold(uploads: readonly StoredUpload[]): Promise<void> {
    const until = new Date(this.now().getTime() + HELD_DAYS * 86_400_000);
    for (const upload of uploads) {
      const bytes = await this.read(upload);
      await this.deps.files.put(fileKey(upload.id), bytes, { expirationTtl: HELD_DAYS * 86_400 });
      await this.deps.db.prepare("UPDATE transfers SET kept_until = ? WHERE id = ?").bind(until.toISOString(), upload.id).run();
    }
  }

  /** Drops uploads once they were handed in. */
  async discard(uploads: readonly StoredUpload[]): Promise<void> {
    for (const upload of uploads) {
      await this.deps.files.delete(fileKey(upload.id));
      await this.deps.db.prepare("UPDATE transfers SET kept_until = NULL WHERE id = ?").bind(upload.id).run();
    }
  }

  async prune(): Promise<void> {
    const day = new Date(this.now().getTime() - 86_400_000).toISOString();
    await this.deps.db
      .prepare("DELETE FROM transfers WHERE expires_at < ? AND (kept_until IS NULL OR kept_until < ?)")
      .bind(day, this.now().toISOString())
      .run();
  }

  /** Serves one link. `open` runs a download's read and returns the file. */
  async handle(request: Request, open: (call: DownloadCall) => Promise<TransferFile>): Promise<Response> {
    const token = new URL(request.url).pathname.slice(TRANSFER_PREFIX.length);
    const row = /^[A-Za-z0-9_-]{43}$/.test(token)
      ? await this.deps.db
          .prepare("SELECT id, direction, path, name, call_json, expires_at, used_at, bytes, sha256 FROM transfers WHERE token_hash = ?")
          .bind(await sha256Hex(token))
          .first<Row>()
      : null;
    if (!row) return plain(404, "No such link. Ask unicorn for a new one.");
    if (row.used_at) return plain(410, `This link was already used for ${row.name}. Ask unicorn for a new one.`);
    if (row.expires_at <= this.now().toISOString()) return plain(410, `This link for ${row.name} ran out after ${LINK_MINUTES} minutes. Ask unicorn for a new one.`);

    if (row.direction === "up") {
      if (request.method !== "PUT" && request.method !== "POST") {
        return plain(405, `This link takes ${row.name}. Send the file itself: curl -T '${row.name}' '<this link>'`, { allow: "PUT, POST" });
      }
      return this.receive(request, row);
    }
    // A HEAD request, or a link preview, must not use the link up.
    if (request.method === "HEAD") return new Response(null, { status: 200, headers: fileHeaders(row.name, "application/octet-stream") });
    if (request.method !== "GET") return plain(405, `This link is for downloading ${row.name}.`, { allow: "GET, HEAD" });
    return this.send(row, open);
  }

  private async receive(request: Request, row: Row): Promise<Response> {
    const type = request.headers.get("content-type") ?? "";
    if (/^multipart\//i.test(type)) return plain(415, `Send the file's bytes as the body, not as a form: curl -T '${row.name}' '<this link>'`);
    const tooLarge = () => plain(413, `${row.name} is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB, the most a link takes. The student can hand it in on the site itself.`);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES) return tooLarge();
    if (!(await this.claim(row.id))) return plain(410, "This link was already used. Ask unicorn for a new one.");
    try {
      const bytes = await readBounded(request, MAX_UPLOAD_BYTES);
      if (!bytes || !bytes.length) {
        await this.release(row.id);
        return bytes ? plain(400, `Nothing arrived. Send the file itself: curl -T '${row.name}' '<this link>'`) : tooLarge();
      }
      const sha256 = await sha256Hex(bytes);
      await this.deps.files.put(fileKey(row.id), bytes, { expirationTtl: KEEP_HOURS * 3600 });
      const until = new Date(this.now().getTime() + KEEP_HOURS * 3_600_000).toISOString();
      await this.deps.db.prepare("UPDATE transfers SET bytes = ?, sha256 = ?, kept_until = ? WHERE id = ?").bind(bytes.length, sha256, until, row.id).run();
      return Response.json(
        { received: row.name, bytes: bytes.length, sha256, next: `Nothing was handed in yet. Call act submit on ${row.path} again with the same arguments.` },
        { status: 201, headers: { "cache-control": "no-store" } },
      );
    } catch (error) {
      await this.release(row.id);
      throw error;
    }
  }

  private async send(row: Row, open: (call: DownloadCall) => Promise<TransferFile>): Promise<Response> {
    if (!(await this.claim(row.id))) return plain(410, "This link was already used. Ask unicorn for a new one.");
    try {
      const file = await open(JSON.parse(row.call_json ?? "null") as DownloadCall);
      return new Response(file.bytes as BodyInit, { headers: { ...fileHeaders(file.name, file.mimeType), "content-length": String(file.bytes.length) } });
    } catch (error) {
      // Nothing was sent, so the link still works once the site does.
      await this.release(row.id);
      return plain(502, error instanceof Error ? error.message : "The site did not return the file.");
    }
  }

  /** Marks a link used; false when another request got there first. */
  private async claim(id: string): Promise<boolean> {
    const result = await this.deps.db.prepare("UPDATE transfers SET used_at = ? WHERE id = ? AND used_at IS NULL").bind(this.now().toISOString(), id).run();
    return result.meta.changes === 1;
  }

  private async release(id: string): Promise<void> {
    await this.deps.db.prepare("UPDATE transfers SET used_at = NULL WHERE id = ?").bind(id).run();
  }
}

/** Link tokens must not outlive their use in a log. */
export function withoutLinks(text: string): string {
  return text.replace(/(\/transfer\/)[A-Za-z0-9_-]{20,}/g, "$1…");
}

export function plainFileName(name: string): boolean {
  return name.length > 0 && name.length <= 200 && !/[\\/\u0000-\u001f'"]/.test(name) && !/^[-.]+/.test(name);
}

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, "")} MB`;
}

function fileKey(id: string): string {
  return `transfer:${id}`;
}

function plain(status: number, text: string, headers: Record<string, string> = {}): Response {
  return new Response(`${text}\n`, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...headers } });
}

function fileHeaders(name: string, mimeType: string): Record<string, string> {
  return {
    "content-type": mimeType,
    // Always a download: a file from a site must never run as a page on the panel's origin.
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
  };
}

async function readBounded(request: Request, limit: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Hex(value: string | Uint8Array): Promise<string> {
  const data = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
