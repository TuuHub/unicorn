// Versioned file storage attached to kernel items (such as Moodle assignment spec files).
// Each distinct SHA-256 content hash for a file_id creates a new version row and records an
// entry in the kernel's `changes` ledger; an unchanged file costs no write.
import { bumpDataEpoch } from "../db-cache";

export interface PulledFile {
  /** Stable logical id across versions (e.g. "moodle-file:6100105/FIT3171-A2-spec.txt"). */
  fileId: string;
  /** Parent kernel item source (e.g. "campus-moodle") and item_id (e.g. "assessment:400105"). */
  source: string;
  itemId: string;
  name: string;
  url: string | null;
  mimeType: string;
  /** Decoded UTF-8 text when textual; null for binary files. */
  contentText: string | null;
  /** Raw bytes used to compute the content hash and size. */
  bytes: Uint8Array;
}

export interface StoredFileVersion {
  fileId: string;
  version: number;
  source: string;
  itemId: string;
  name: string;
  url: string | null;
  mimeType: string;
  contentHash: string;
  sizeBytes: number;
  contentText: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface StoredFileGroup {
  fileId: string;
  name: string;
  url: string | null;
  mimeType: string;
  latest: StoredFileVersion;
  versions: StoredFileVersion[];
}

export interface IngestFilesResult {
  added: number;
  updated: number;
  unchanged: number;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy));
  let hex = "";
  for (const byte of digest) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

interface LatestVersionRow {
  file_id: string;
  version: number;
  content_hash: string;
}

interface FileRow {
  file_id: string;
  version: number;
  source: string;
  item_id: string;
  name: string;
  url: string | null;
  mime_type: string;
  content_hash: string;
  size_bytes: number;
  content_text: string | null;
  first_seen_at: string;
  last_seen_at: string;
}

function parseFileRow(row: FileRow): StoredFileVersion {
  return {
    fileId: row.file_id,
    version: row.version,
    source: row.source,
    itemId: row.item_id,
    name: row.name,
    url: row.url,
    mimeType: row.mime_type,
    contentHash: row.content_hash,
    sizeBytes: row.size_bytes,
    contentText: row.content_text,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
  };
}

function isMissingItemFiles(error: unknown): boolean {
  return error instanceof Error && /no such table: item_files/i.test(error.message);
}

/**
 * Persists pulled files, creating a new version row and change-ledger entry whenever a file is
 * new or its SHA-256 content hash differs from the latest stored version.
 */
export async function ingestFiles(db: D1Database, files: PulledFile[], at: string): Promise<IngestFilesResult> {
  const result: IngestFilesResult = { added: 0, updated: 0, unchanged: 0 };
  if (files.length === 0) return result;

  // Deduplicate by fileId within one batch (keep the last entry).
  const unique = [...new Map(files.map((file) => [file.fileId, file])).values()];
  const hashes = await Promise.all(unique.map((file) => sha256Hex(file.bytes)));

  const latestById = new Map<string, LatestVersionRow>();
  for (let offset = 0; offset < unique.length; offset += 50) {
    const chunk = unique.slice(offset, offset + 50);
    const placeholders = chunk.map(() => "?").join(", ");
    const rows = await db
      .prepare(
        `SELECT f.file_id, f.version, f.content_hash
         FROM item_files f
         JOIN (
           SELECT file_id, MAX(version) AS max_version
           FROM item_files
           WHERE file_id IN (${placeholders})
           GROUP BY file_id
         ) m ON m.file_id = f.file_id AND m.max_version = f.version`,
      )
      .bind(...chunk.map((file) => file.fileId))
      .all<LatestVersionRow>();
    for (const row of rows.results) {
      latestById.set(row.file_id, row);
    }
  }

  const insertFile = db.prepare(
    `INSERT INTO item_files (
       file_id, version, source, item_id, name, url, mime_type, content_hash, size_bytes, content_text, first_seen_at, last_seen_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertChange = db.prepare(
    `INSERT INTO changes (
       type, source, item_id, kind, title, url, field, before_json, after_json, topic, created_at
     ) VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?, NULL, ?)`,
  );

  const statements: D1PreparedStatement[] = [];
  for (let index = 0; index < unique.length; index += 1) {
    const file = unique[index]!;
    const hash = hashes[index]!;
    const previous = latestById.get(file.fileId);
    if (previous && previous.content_hash === hash) {
      result.unchanged += 1;
      continue;
    }

    const nextVersion = previous ? previous.version + 1 : 1;
    statements.push(
      insertFile.bind(
        file.fileId,
        nextVersion,
        file.source,
        file.itemId,
        file.name,
        file.url,
        file.mimeType,
        hash,
        file.bytes.byteLength,
        file.contentText,
        at,
        at,
      ),
    );
    statements.push(
      insertChange.bind(
        previous ? "content.changed" : "item.added",
        file.source,
        file.itemId,
        file.name,
        file.url,
        file.fileId,
        previous ? JSON.stringify({ fileId: file.fileId, name: file.name, version: previous.version, hash: previous.content_hash }) : null,
        JSON.stringify({ fileId: file.fileId, name: file.name, version: nextVersion, hash }),
        at,
      ),
    );
    if (previous) result.updated += 1;
    else result.added += 1;
  }

  for (let offset = 0; offset < statements.length; offset += 100) {
    await db.batch(statements.slice(offset, offset + 100));
  }
  if (statements.length > 0) bumpDataEpoch(db);
  return result;
}

/** Loads all stored files and their version histories (newest version first) for one parent item. */
export async function loadItemFiles(db: D1Database, source: string, itemId: string): Promise<StoredFileGroup[]> {
  try {
    const rows = await db
      .prepare(
        `SELECT file_id, version, source, item_id, name, url, mime_type, content_hash, size_bytes, content_text, first_seen_at, last_seen_at
         FROM item_files
         WHERE source = ? AND item_id = ?
         ORDER BY name ASC, file_id ASC, version DESC`,
      )
      .bind(source, itemId)
      .all<FileRow>();
    const byId = new Map<string, StoredFileVersion[]>();
    for (const row of rows.results) {
      const parsed = parseFileRow(row);
      const list = byId.get(parsed.fileId) ?? [];
      list.push(parsed);
      byId.set(parsed.fileId, list);
    }
    return [...byId.values()].map((versions) => {
      const latest = versions[0]!;
      return {
        fileId: latest.fileId,
        name: latest.name,
        url: latest.url,
        mimeType: latest.mimeType,
        latest,
        versions,
      };
    });
  } catch (error) {
    if (isMissingItemFiles(error)) return [];
    throw error;
  }
}

export interface FileLookupResult {
  file: StoredFileVersion;
  versions: Array<{ version: number; id: string; contentHash: string; sizeBytes: number; firstSeenAt: string }>;
}

/**
 * Loads one file by logical id (latest version) or versioned id (`<fileId>@<version>`).
 * Returns null when the file or requested version does not exist.
 */
export async function loadFileById(db: D1Database, rawId: string): Promise<FileLookupResult | null> {
  const trimmed = rawId.trim();
  if (!trimmed) return null;
  const versionMatch = /^(.*)@(\d+)$/.exec(trimmed);
  const fileId = versionMatch ? versionMatch[1]! : trimmed;
  const requestedVersion = versionMatch ? Number(versionMatch[2]) : null;
  if (requestedVersion !== null && (!Number.isInteger(requestedVersion) || requestedVersion < 1)) {
    return null;
  }

  try {
    const rows = await db
      .prepare(
        `SELECT file_id, version, source, item_id, name, url, mime_type, content_hash, size_bytes, content_text, first_seen_at, last_seen_at
         FROM item_files
         WHERE file_id = ?
         ORDER BY version DESC`,
      )
      .bind(fileId)
      .all<FileRow>();
    if (rows.results.length === 0) return null;
    const all = rows.results.map(parseFileRow);
    const chosen = requestedVersion === null ? all[0]! : all.find((entry) => entry.version === requestedVersion);
    if (!chosen) return null;
    return {
      file: chosen,
      versions: all.map((entry) => ({
        version: entry.version,
        id: `${entry.fileId}@${entry.version}`,
        contentHash: entry.contentHash,
        sizeBytes: entry.sizeBytes,
        firstSeenAt: entry.firstSeenAt,
      })),
    };
  } catch (error) {
    if (isMissingItemFiles(error)) return null;
    throw error;
  }
}
