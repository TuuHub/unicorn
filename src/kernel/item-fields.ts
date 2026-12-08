import { canCacheAcrossRequests, getTenantCache } from "../db-cache";
import { normalizeCourseCode } from "./courses";
import { isStaffAuthored } from "./staff-roles";
import type { CapabilityBinding, Facet, ItemInput, JsonValue } from "./types";

export interface MaterializedItemFields {
  dueAt: string | null;
  state: string | number | null;
  isStaff: number;
  snippet: string | null;
  contentHash: string;
  cjkText: string;
  mentionCodes: string | null;
  multiTemporal: number;
}

export const MAX_CJK_BIGRAMS = 2000;
// Minimum UTF-16 string length when MAX_CJK_BIGRAMS entries are joined with spaces
// (every entry is >=1 char + space separator -> >= 2 * MAX_CJK_BIGRAMS - 1 = 3999).
// Search queries merge LIKE hits over `cjk_text IS NULL OR length(cjk_text) >= CJK_OVERFLOW_MIN_LEN`
// (indexed by idx_items_cjk_overflow) so matches past the bigram cap are never lost.
export const CJK_OVERFLOW_MIN_LEN = MAX_CJK_BIGRAMS * 2 - 1;

export function isCjkCharCode(code: number): boolean {
  return (
    (code >= 0x3040 && code <= 0x30ff) || // Hiragana & Katakana
    (code >= 0x3400 && code <= 0x4dbf) || // CJK Extension A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK Unified Ideographs
    (code >= 0xac00 && code <= 0xd7af) || // Hangul Syllables
    (code >= 0xf900 && code <= 0xfaff) // CJK Compatibility Ideographs
  );
}

export function hasCjkChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (isCjkCharCode(text.charCodeAt(i))) {
      return true;
    }
  }
  return false;
}

/**
 * Extracts ordered space-separated CJK character bigrams from one or more strings
 * for FTS5 inverted-index search (e.g. "期中考试复习" -> "期中 中考 考试 试复 复习").
 * Fast-exits with null on pure ASCII/Latin inputs with zero regex allocation.
 */
export function extractCjkBigrams(...parts: Array<string | null | undefined>): string | null {
  let out: string[] | null = null;
  let count = 0;
  for (const text of parts) {
    if (!text) continue;
    const len = text.length;
    let i = 0;
    while (i < len && count < MAX_CJK_BIGRAMS) {
      if (!isCjkCharCode(text.charCodeAt(i))) {
        i += 1;
        continue;
      }
      const start = i;
      i += 1;
      while (i < len && isCjkCharCode(text.charCodeAt(i))) {
        i += 1;
      }
      const runLen = i - start;
      if (runLen >= 2) {
        out ??= [];
        for (let j = start; j + 1 < i && count < MAX_CJK_BIGRAMS; j += 1) {
          out.push(text.slice(j, j + 2));
          count += 1;
        }
      } else if (runLen === 1 && count < MAX_CJK_BIGRAMS) {
        out ??= [];
        out.push(text.charAt(start));
        count += 1;
      }
    }
  }
  return out && out.length > 0 ? out.join(" ") : null;
}

export function snippetOf(body: string | null | undefined): string | null {
  if (!body) {
    return null;
  }
  const collapsed = body.replace(/\s+/g, " ").trim();
  if (!collapsed) {
    return null;
  }
  return collapsed.length > 240 ? `${collapsed.slice(0, 239)}…` : collapsed;
}

const OFFSETLESS_ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const OFFSETLESS_ISO_DATETIME = /^(\d{4}-\d{2}-\d{2})[Tt ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;

export function normalizeIsoTimestamp(value: string): string {
  const trimmed = value.trim();
  let candidate = trimmed;
  if (OFFSETLESS_ISO_DATE.test(trimmed)) {
    candidate = `${trimmed}T00:00:00.000Z`;
  } else {
    const dt = OFFSETLESS_ISO_DATETIME.exec(trimmed);
    if (dt) {
      // Match SQLite julianday()/strftime() which interpret offset-less ISO timestamps as UTC
      // regardless of the host process TZ (whereas JS Date.parse treats them as local time).
      candidate = `${dt[1]}T${dt[2]}Z`;
    }
  }
  const ms = Date.parse(candidate);
  return Number.isNaN(ms) ? value : new Date(ms).toISOString();
}

export function capabilitySortKey(binding: CapabilityBinding): string {
  return `${binding.name}:${binding.primitive}:${binding.field}`;
}

function compareAscii(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function sortFacets(facets: Facet[]): Facet[] {
  if (facets.length === 0) {
    return facets;
  }
  const out = new Array<Facet>(facets.length);
  for (let i = 0; i < facets.length; i++) {
    const facet = facets[i]!;
    out[i] = {
      type: facet.type,
      data: facet.data,
      capabilities:
        facet.capabilities.length <= 1
          ? facet.capabilities
          : [...facet.capabilities].sort((left, right) =>
              compareAscii(capabilitySortKey(left), capabilitySortKey(right)),
            ),
    };
  }
  if (out.length > 1) {
    out.sort((left, right) => compareAscii(left.type, right.type));
  }
  return out;
}

// Streaming 128-bit non-cryptographic hasher (4 independent 32-bit avalanche
// lanes). Hashes canonical item content directly without intermediate string
// arrays or JSON.stringify calls.
export class Hash128 {
  private h1 = 0x811c9dc5 | 0;
  private h2 = 0x9e3779b9 | 0;
  private h3 = 0x85ebca6b | 0;
  private h4 = 0xc2b2ae35 | 0;
  private pos = 0;

  writeByte(c: number): void {
    const i = this.pos++;
    this.h1 = Math.imul(this.h1 ^ c, 0x01000193);
    this.h2 = Math.imul(this.h2 ^ ((c + i) & 0xffff), 0x85ebca6b);
    this.h3 = Math.imul(this.h3 ^ (c ^ (this.h1 >>> 16)), 0xc2b2ae35);
    this.h4 = Math.imul(this.h4 ^ ((c << 5) ^ this.h2), 0x27d4eb2f);
  }

  writeString(s: string): void {
    this.writeByte(0x22);
    const len = s.length;
    for (let i = 0; i < len; i++) {
      this.writeByte(s.charCodeAt(i));
    }
    this.writeByte(0x00);
  }

  writeValue(value: unknown): void {
    if (value === null || value === undefined) {
      this.writeByte(0x4e); // 'N'
      return;
    }
    const kind = typeof value;
    if (kind === "string") {
      this.writeByte(0x53); // 'S'
      this.writeString(value as string);
      return;
    }
    if (kind === "number") {
      this.writeByte(0x44); // 'D'
      this.writeString(String(value));
      return;
    }
    if (kind === "boolean") {
      this.writeByte(value ? 0x54 : 0x46); // 'T' / 'F'
      return;
    }
    if (Array.isArray(value)) {
      this.writeByte(0x5b); // '['
      for (let i = 0; i < value.length; i++) {
        this.writeValue(value[i]);
        this.writeByte(0x2c);
      }
      this.writeByte(0x5d); // ']'
      return;
    }
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length > 1) {
      keys.sort();
    }
    this.writeByte(0x7b); // '{'
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const child = obj[key];
      if (child === undefined) {
        continue;
      }
      this.writeString(key);
      this.writeByte(0x3a);
      this.writeValue(child);
      this.writeByte(0x2c);
    }
    this.writeByte(0x7d); // '}'
  }

  digestHex(): string {
    let { h1, h2, h3, h4 } = this;
    h1 ^= h3 >>> 16;
    h1 = Math.imul(h1, 0x85ebca6b);
    h2 ^= h4 >>> 16;
    h2 = Math.imul(h2, 0xc2b2ae35);
    h3 ^= h1 >>> 15;
    h3 = Math.imul(h3, 0x27d4eb2f);
    h4 ^= h2 >>> 15;
    h4 = Math.imul(h4, 0x165667b1);
    return (
      (h1 >>> 0).toString(16).padStart(8, "0") +
      (h2 >>> 0).toString(16).padStart(8, "0") +
      (h3 >>> 0).toString(16).padStart(8, "0") +
      (h4 >>> 0).toString(16).padStart(8, "0")
    );
  }
}

// Streams canonical JSON directly into a compact array of chunks without
// constructing sorted intermediate objects via Object.fromEntries.
function pushCanonicalJson(value: unknown, out: string[]): void {
  if (value === null || value === undefined) {
    out.push("null");
    return;
  }
  const kind = typeof value;
  if (kind === "string" || kind === "number" || kind === "boolean") {
    out.push(JSON.stringify(value));
    return;
  }
  if (Array.isArray(value)) {
    out.push("[");
    for (let i = 0; i < value.length; i++) {
      if (i > 0) out.push(",");
      pushCanonicalJson(value[i], out);
    }
    out.push("]");
    return;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length > 1) {
    keys.sort();
  }
  out.push("{");
  let written = 0;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const child = obj[key];
    if (child === undefined) {
      continue;
    }
    if (written > 0) out.push(",");
    out.push(JSON.stringify(key), ":");
    pushCanonicalJson(child, out);
    written += 1;
  }
  out.push("}");
}

export function canonicalJson(value: unknown): string {
  const chunks: string[] = [];
  pushCanonicalJson(value, chunks);
  return chunks.join("");
}

export function computeContentHash(item: ItemInput, sortedFacets?: Facet[]): string {
  const facets = sortedFacets ?? sortFacets(item.facets);
  const hasher = new Hash128();
  hasher.writeString(item.source);
  hasher.writeString(item.id);
  hasher.writeString(item.kind);
  hasher.writeString(item.title);
  hasher.writeString(item.timestamp);
  hasher.writeValue(item.url || null);
  hasher.writeValue(item.body || null);
  hasher.writeValue(item.raw ?? null);
  hasher.writeByte(0x5b);
  for (let i = 0; i < facets.length; i++) {
    const f = facets[i]!;
    hasher.writeString(f.type);
    hasher.writeValue(f.data);
    hasher.writeByte(0x5b);
    for (let j = 0; j < f.capabilities.length; j++) {
      const cap = f.capabilities[j]!;
      hasher.writeString(cap.name);
      hasher.writeString(cap.primitive);
      hasher.writeString(cap.field);
    }
    hasher.writeByte(0x5d);
  }
  hasher.writeByte(0x5d);
  return hasher.digestHex();
}

export function extractMaterializedFields(
  item: ItemInput & { topic?: string | null },
  precomputedHash?: string,
  facetsAlreadySorted = false,
  topic?: string | null,
): MaterializedItemFields {
  const facets = facetsAlreadySorted ? item.facets : sortFacets(item.facets);
  let dueAt: string | null = null;
  let dueAtFromDeadline = false;
  let temporalCount = 0;
  let state: string | number | null = null;
  let pinned = false;
  let mentionSet: Set<string> | null = null;

  for (const facet of facets) {
    if (facet.type === "discussion-state" && facet.data.pinStatus === "pinned") {
      pinned = true;
    }
    if (facet.type === "course-mention" && Array.isArray(facet.data.codes)) {
      for (const rawCode of facet.data.codes) {
        if (typeof rawCode === "string") {
          const code = normalizeCourseCode(rawCode) ?? rawCode.trim().toUpperCase();
          if (code) {
            mentionSet ??= new Set();
            mentionSet.add(code);
          }
        }
      }
    }
    for (const binding of facet.capabilities) {
      if (binding.primitive === "temporal") {
        const value = facet.data[binding.field];
        if (typeof value === "string" && value.length > 0) {
          temporalCount += 1;
          const normalized = normalizeIsoTimestamp(value);
          const isDeadline =
            facet.type === "deadline" ||
            /deadline|due/i.test(binding.name) ||
            /due/i.test(binding.field);
          if (dueAt === null || (isDeadline && !dueAtFromDeadline)) {
            dueAt = normalized;
            dueAtFromDeadline = isDeadline;
          }
        }
      } else if (state === null && binding.primitive === "state") {
        const value: JsonValue | undefined = facet.data[binding.field];
        if (value !== null && value !== undefined) {
          if (typeof value === "string" || typeof value === "number") {
            state = value;
          } else if (typeof value === "boolean") {
            state = value ? 1 : 0;
          } else {
            state = JSON.stringify(value);
          }
        }
      }
    }
  }

  const isAnnouncement =
    item.raw !== null &&
    typeof item.raw === "object" &&
    !Array.isArray(item.raw) &&
    item.raw.type === "announcement";
  // Bit 0 (1): author facet has teaching-staff role (original 0013 v_items.staff).
  // Bit 1 (2): announcement or pinned thread (DoorRepository summary staff flag).
  const isStaff = (isStaffAuthored(facets) ? 1 : 0) | (isAnnouncement || pinned ? 2 : 0);
  const mentionCodes = mentionSet && mentionSet.size > 0 ? `|${[...mentionSet].sort().join("|")}|` : null;

  return {
    dueAt,
    state,
    isStaff,
    snippet: snippetOf(item.body),
    contentHash: precomputedHash ?? computeContentHash(item, facets),
    cjkText: extractCjkBigrams(item.title, item.body, topic ?? item.topic) ?? "",
    mentionCodes,
    multiTemporal: temporalCount > 1 ? 1 : 0,
  };
}

const cjkFullyBackfilled = new WeakSet<D1Database>();
const cjkInflight = new WeakMap<D1Database, Promise<void>>();
const CJK_BACKFILL_BATCH_SIZE = 200;
const CJK_BACKFILL_MAX_BATCHES_PER_CALL = 5;

/**
 * Bounded lazy backfill for pre-existing rows migrated from 0018 -> 0019 where
 * `cjk_text IS NULL`. Uses `idx_items_cjk_pending` and a conditional compare-and-swap
 * UPDATE on `(rowid, cjk_text IS NULL, title, body, topic)` so concurrent ingests are
 * never clobbered. Only marks the DB fully backfilled once zero pending rows remain.
 */
export async function ensureCjkBackfilled(db: D1Database): Promise<void> {
  if (cjkFullyBackfilled.has(db)) {
    return;
  }
  const inflight = cjkInflight.get(db);
  if (inflight) {
    return inflight;
  }
  const run = (async () => {
    try {
      const selectStmt = db.prepare(
        `SELECT rowid, title, body, topic FROM items WHERE cjk_text IS NULL LIMIT ${CJK_BACKFILL_BATCH_SIZE}`,
      );
      const updateStmt = db.prepare(
        `UPDATE items
         SET cjk_text = ?
         WHERE rowid = ?
           AND cjk_text IS NULL
           AND title = ?
           AND COALESCE(body, '') = ?
           AND COALESCE(topic, '') = ?`,
      );
      let completed = false;
      for (let batchIdx = 0; batchIdx < CJK_BACKFILL_MAX_BATCHES_PER_CALL; batchIdx += 1) {
        const rows = await selectStmt.all<{
          rowid: number;
          title: string | null;
          body: string | null;
          topic: string | null;
        }>();
        if (!rows.results || rows.results.length === 0) {
          completed = true;
          break;
        }
        if (rows.results.some((row) => typeof row.rowid !== "number")) {
          // Minimal mock D1 without rowid support — do not mark completed.
          break;
        }
        await db.batch(
          rows.results.map((row) =>
            updateStmt.bind(
              extractCjkBigrams(row.title, row.body, row.topic) ?? "",
              row.rowid,
              row.title ?? "",
              row.body ?? "",
              row.topic ?? "",
            ),
          ),
        );
        if (rows.results.length < CJK_BACKFILL_BATCH_SIZE) {
          const remaining = await db
            .prepare("SELECT 1 AS pending FROM items WHERE cjk_text IS NULL LIMIT 1")
            .first<{ pending?: number }>();
          if (!remaining) {
            completed = true;
          }
          break;
        }
      }
      if (completed) {
        cjkFullyBackfilled.add(db);
      }
    } catch {
      // Tolerate minimal mock D1 handles or pre-0019 DBs; LIKE fallback still works.
    } finally {
      cjkInflight.delete(db);
    }
  })();
  cjkInflight.set(db, run);
  return run;
}

/**
 * O(1) indexed check (via `idx_items_cjk_overflow`, epoch-cached on local SQLite)
 * whether any active item has unbackfilled or bigram-capped `cjk_text`.
 */
export async function hasCjkOverflowRows(db: D1Database): Promise<boolean> {
  const cache = canCacheAcrossRequests(db) ? getTenantCache(db) : null;
  if (cache?.cjkOverflow && cache.cjkOverflow.epoch === cache.dataEpoch) {
    return cache.cjkOverflow.hasOverflow;
  }
  const startEpoch = cache ? cache.dataEpoch : 0;
  try {
    const row = await db
      .prepare(
        `SELECT 1 AS hit FROM items
         WHERE archived_at IS NULL AND (cjk_text IS NULL OR length(cjk_text) >= ${CJK_OVERFLOW_MIN_LEN})
         LIMIT 1`,
      )
      .first<{ hit?: number }>();
    const hasOverflow = Boolean(row);
    if (cache && cache.dataEpoch === startEpoch) {
      cache.cjkOverflow = { epoch: startEpoch, hasOverflow };
    }
    return hasOverflow;
  } catch {
    return false;
  }
}
