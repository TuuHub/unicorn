// Memory v5 (ADR-0057, amended): atomic, bi-temporal, evidence-grounded entries with multilingual lexical search.
//
// Every fact unicorn's agents keep about the user is one row in `memory_items`, with a stable id
// ("m_3f9a1c2b"), store (user / notes / term / corrections), unit code, a pinned flag only the user sets, optional
// expiry, optional bilingual tags, N:M synced-item evidence references, and bi-temporal validity
// (`valid_from`, `valid_to`, `superseded_by`).
//
// Key invariants:
//   - Ids are stable across edits and whole-store rewrites (TERM, remember).
//   - Nothing is lost: deletes are soft, supersession records `valid_to` + `superseded_by`, and
//     every write appends `memory_history`.
//   - Relevance-first bilingual retrieval: word-bounded English (stopword-filtered + light stem) +
//     CJK bigram/trigram tokenization with query-side smoothed IDF, relevance-dominant weighting
//     (0.72 relevance + 0.14 recency + 0.14 use, where a pinned entry counts as fully used) and strict lexical gating when a query is
//     given. The calling agent can pass several phrasings at once (`queries`): it is a far better
//     translator than any table unicorn could ship, and unicorn runs no model (ADR-0034).
//   - Evidence-driven staleness checks `content_verified_at` (never wiped by metadata-only edits)
//     and ignores archive+restore flaps.

import {
  conceptSpecificity,
  extractConcepts,
  hasLatinWords,
  hasNonLatinScript,
} from "./cross-lingual";

import { bumpMemoryEpoch } from "./db-cache";

export interface MemoryNote {
  domain: string;
  content: string;
  updatedAt: string;
}

export type MemoryStoreName = "user" | "notes" | "term" | "corrections";
export const MEMORY_STORES: MemoryStoreName[] = ["user", "notes", "term", "corrections"];

export type MemoryAuthor = "user" | "agent" | "unicorn";

export interface MemoryItem {
  id: string;
  store: MemoryStoreName;
  content: string;
  course: string | null;
  /** Set by the user in the panel (or by unicorn for moved rules); agents cannot pin (ADR-0057 amendment). */
  pinned: boolean;
  expiresAt: string | null;
  /** Primary "source:item_id" of the synced item this entry rests on (mirrors evidences[0]). */
  evidence: string | null;
  /** All "source:item_id" evidence references linked to this entry (N:M). */
  evidences?: string[];
  /** Optional bilingual/synonym search tags for semantic bridging without an LLM. */
  tags?: string[];
  /** Set when an evidence item changed after content was last verified: the entry may no longer hold. */
  stale: { type: string; title: string; at: string } | null;
  position: number;
  author: MemoryAuthor;
  actor: string | null;
  createdAt: string;
  updatedAt: string;
  contentVerifiedAt?: string;
  validFrom?: string | null;
  validTo?: string | null;
  supersededBy?: string | null;
  lastUsedAt: string | null;
  useCount: number;
}

/** What a writer wants an entry to be. With an id it is that entry (kept, edited or restored). */
export interface MemoryDraft {
  id?: string;
  content: string;
  course?: string | null;
  pinned?: boolean;
  expiresAt?: string | null;
  evidence?: string | null;
  evidences?: string[] | null;
  tags?: string[] | null;
  /** Mark a stale entry as checked: advances content_verified_at without changing content. */
  confirm?: boolean;
  /** Ids of older entries that this draft supersedes/merges (recorded as valid_to + superseded_by). */
  supersedes?: string[];
}

export interface MemoryWriter {
  author: MemoryAuthor;
  actor?: string | null;
  via?: string | null;
  reason?: string | null;
}

export interface MemoryChange {
  op: "add" | "edit" | "delete" | "restore" | "supersede";
  id: string;
  before: MemoryItem | null;
  after: MemoryItem | null;
  supersededBy?: string | null;
}

export interface MemoryHistoryEntry {
  seq: number;
  itemId: string;
  store: MemoryStoreName;
  op: MemoryChange["op"];
  before: Partial<MemoryItem> | null;
  after: Partial<MemoryItem> | null;
  author: MemoryAuthor;
  actor: string | null;
  via: string | null;
  reason: string | null;
  at: string;
}

export interface MemorySearchOptions {
  store?: MemoryStoreName;
  course?: string | null;
  /** When true, only entries about `course` are returned; otherwise `course` boosts matched entries. */
  courseFilter?: boolean;
  limit?: number;
  /** Include entries whose expiry has passed (off by default: a lapsed follow-up is not a fact). */
  includeExpired?: boolean;
  /** The user's time zone, so a date-only expiry ends with their day rather than UTC's. */
  timeZone?: string | null;
  /**
   * More phrasings of the same question, e.g. the English for a Chinese query. Each is scored on
   * its own and an entry keeps its best score, so adding a phrasing never pushes a hit down.
   */
  queries?: string[];
}

export interface ScoredMemory {
  item: MemoryItem;
  score: number;
  relevance: number;
  recency: number;
  /** How often agents used it (log-scaled to 1 at 8 uses); 1 when the user pinned it. */
  use: number;
}

export interface MemoryHealth {
  total: number;
  byStore: Record<MemoryStoreName, number>;
  staleCount: number;
  expiredCount: number;
  unusedOldCount: number;
  withEvidenceCount: number;
  withTagsCount: number;
  supersededCount: number;
}

// ADR-0024's cap on what one reasoning call reads in full.
export const MEMORY_TOKEN_CAP = 4_000;

// Recency halves every two weeks: a follow-up nobody touched for a month weighs a quarter.
export const RECENCY_HALF_LIFE_DAYS = 14;

// Relevance-dominant search weights (sum to 1.0 so score stays in [0, 1]).
export const SEARCH_WEIGHT_RELEVANCE = 0.72;
export const SEARCH_WEIGHT_RECENCY = 0.14;
export const SEARCH_WEIGHT_USE = 0.14;
// Uses at which the use signal saturates: a note surfaced eight times is as established as it gets.
const USE_SATURATION = 8;

// Rough token estimate without a tokenizer dependency. Latin text averages ~4 chars
// per token, but CJK and other wide scripts run closer to ~1.5 chars per token.
export function estimateTokens(text: string): number {
  let narrow = 0;
  let wide = 0;
  for (const char of text) {
    if (isWide(char.codePointAt(0)!)) {
      wide += 1;
    } else {
      narrow += 1;
    }
  }
  return Math.ceil(narrow / 4 + wide / 1.5);
}

// CJK, Hangul, kana, and fullwidth ranges.
function isWide(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x11ff) ||
    (codePoint >= 0x2e80 && codePoint <= 0x9fff) ||
    (codePoint >= 0xa960 && codePoint <= 0xa97f) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7ff) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xff00 && codePoint <= 0xffef) ||
    (codePoint >= 0x20000 && codePoint <= 0x3ffff)
  );
}

export class MemoryCapExceededError extends Error {
  constructor(readonly tokens: number, scope: "note" | "total" = "note") {
    super(
      scope === "note"
        ? `Memory note is ${tokens} tokens, over the ${MEMORY_TOKEN_CAP} cap. Consolidate: merge duplicate judgments, drop rules about ended courses, keep one line per rule.`
        : `All memory notes together would be ${tokens} tokens, over the ${MEMORY_TOKEN_CAP} total cap. Consolidate or delete entries.`,
    );
    this.name = "MemoryCapExceededError";
  }
}

export class MemoryConflictError extends Error {
  constructor(readonly currentUpdatedAt: string) {
    super(`Memory changed since it was read (now ${currentUpdatedAt}). Re-read with get_memory, merge, and retry.`);
    this.name = "MemoryConflictError";
  }
}

/** The whole-note view: what term refresh, remember and the admin surface read and write. */
export interface MemoryStore {
  get(domain: string): Promise<MemoryNote>;
  list(): Promise<MemoryNote[]>;
  save(domain: string, content: string, expectedUpdatedAt?: string): Promise<MemoryNote>;
}

/** The entry-level store: what the door, the panel and retrieval use. */
export interface MemoryItemStore extends MemoryStore {
  items(store?: MemoryStoreName): Promise<MemoryItem[]>;
  item(id: string): Promise<(MemoryItem & { deletedAt: string | null }) | null>;
  version(store: MemoryStoreName): Promise<string | null>;
  versions?(): Promise<Map<MemoryStoreName, string>>;
  commit(
    store: MemoryStoreName,
    next: MemoryDraft[],
    options: { writer: MemoryWriter; expectedVersion?: string | null },
  ): Promise<{ items: MemoryItem[]; changes: MemoryChange[] }>;
  search(query: string, options?: MemorySearchOptions): Promise<ScoredMemory[]>;
  touch(ids: string[]): Promise<void>;
  history(id: string): Promise<MemoryHistoryEntry[]>;
  health?(now?: Date): Promise<MemoryHealth>;
  validateEvidences?(refs: string[], courseHint?: string | null): Promise<{ invalid: string[]; suggestions: string[] }>;
}

const EPOCH = "1970-01-01T00:00:00.000Z";

// Not JSON on purpose: commit()'s guard statement passes it to json() to abort a stale batch.
const VERSION_GUARD = "memory store changed since it was read";

function isVersionGuardError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /malformed JSON/i.test(message);
}

export function storeSplit(store: MemoryStoreName): "section" | "line" {
  return store === "user" || store === "notes" ? "section" : "line";
}

export function splitNote(content: string, split: "section" | "line"): string[] {
  const trimmed = content.trim();
  if (!trimmed) return [];
  if (split === "line") {
    return trimmed
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  }
  return trimmed
    .split(/\n?^§$\n?/m)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function joinNote(entries: string[], split: "section" | "line"): string {
  return entries.join(split === "line" ? "\n" : "\n§\n");
}

// Supports Monash/AU (FIT3171, COMP1511, MAT1830), dual-listed units (FIT1008/FIT2085),
// and international codes (CS101, CS106A, MATH201), while excluding non-course prefixes.
const COURSE_CODE = /\b([A-Z]{2,4}\d{3,4}[A-Z]?)\b/g;
const DUAL_COURSE_CODE = /\b([A-Z]{2,4}\d{3,4}[A-Z]?)\/([A-Z]{2,4}\d{3,4}[A-Z]?)\b/g;
const NON_COURSE_PREFIX = /^(PDF|UTF|ISO|UTC|GMT|HTTP|SHA|AES|RFC|ERR|SQL|API|URL|CSS|HTML|JSON|XML|CSV|PNG|JPG|SVG|MP|DOC|PPT|XLS|ZIP|TAR|VER|REV|JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|MON|TUE|WED|THU|FRI|SAT|SUN|WEEK|WK|LAB|TUT|LEC|SEM|TERM|YEAR|YR|ROOM|BLDG|NO|ID|V|PORT|HTTPS|IPV|COVID|WIN|MAC|IOS|ES|PY|GPT|ARM|AMD|RTX|GTX)$/i;

function isValidCourseCode(code: string): boolean {
  const prefix = code.match(/^[A-Z]+/)?.[0] ?? "";
  if (NON_COURSE_PREFIX.test(prefix)) return false;
  const digits = code.match(/\d+/)?.[0] ?? "";
  if (prefix.length === 2 && Number(digits) >= 2020 && Number(digits) <= 2039) return false;
  return true;
}

/** Every unit code mentioned in an entry, normalised uppercase. */
export function detectCourses(content: string): string[] {
  const codes = new Set<string>();
  for (const match of content.toUpperCase().matchAll(COURSE_CODE)) {
    const code = match[1]!;
    if (!isValidCourseCode(code)) continue;
    codes.add(code);
  }
  return [...codes];
}

/** The unit an entry is about, when it names one unit (or one dual-listed pair like FIT1008/FIT2085). */
export function detectCourse(content: string): string | null {
  const codes = detectCourses(content);
  if (codes.length === 1) return codes[0]!;
  if (codes.length === 2) {
    const upper = content.toUpperCase();
    for (const match of upper.matchAll(DUAL_COURSE_CODE)) {
      const a = match[1]!;
      const b = match[2]!;
      if (isValidCourseCode(a) && isValidCourseCode(b) && codes.includes(a) && codes.includes(b)) {
        return `${a}/${b}`;
      }
    }
  }
  return null;
}

/** Splits a single or dual-listed course code (e.g. "FIT1008/FIT2085") into normalized parts. */
export function courseParts(course: string | null | undefined): string[] {
  if (!course) return [];
  return course
    .toUpperCase()
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
}

/** True when `item` belongs to or mentions `courseUpper` (handling dual-listed slash codes). */
export function matchesCourse(item: Pick<MemoryItem, "course" | "content">, courseUpper: string): boolean {
  const targetParts = courseParts(courseUpper);
  if (targetParts.length === 0) return false;
  const itemParts = courseParts(item.course);
  if (itemParts.some((p) => targetParts.includes(p))) return true;
  const upper = item.content.toUpperCase();
  return targetParts.some((p) => upper.includes(p));
}

interface ItemRow {
  id: string;
  store: MemoryStoreName;
  content: string;
  course: string | null;
  pinned: number;
  expires_at: string | null;
  evidence: string | null;
  evidences_json: string | null;
  tags_json: string | null;
  stale_change: string | null;
  position: number;
  author: MemoryAuthor;
  actor: string | null;
  created_at: string;
  updated_at: string;
  content_verified_at: string | null;
  valid_from: string | null;
  valid_to: string | null;
  superseded_by: string | null;
  last_used_at: string | null;
  use_count: number;
  deleted_at: string | null;
}

// The newest real change to any linked evidence item since the entry's content was last verified.
// Ignores `item.archived` when a later `item.restored` exists (flapping retention/source pulls).
const STALE_TYPES = "'deadline.changed', 'grade.changed', 'content.changed', 'state.changed', 'item.archived'";
const SELECT = `SELECT m.id, m.store, m.content, m.course, m.pinned, m.expires_at, m.evidence, m.tags_json,
  m.position, m.author, m.actor, m.created_at, m.updated_at, m.content_verified_at,
  m.valid_from, m.valid_to, m.superseded_by, m.last_used_at, m.use_count, m.deleted_at,
  (SELECT json_group_array(me.source || ':' || me.item_id) FROM memory_evidence me WHERE me.memory_id = m.id) AS evidences_json,
  CASE WHEN m.evidence IS NULL AND NOT EXISTS (SELECT 1 FROM memory_evidence me WHERE me.memory_id = m.id) THEN NULL ELSE (
    SELECT json_object('type', c.type, 'title', c.title, 'at', c.created_at) FROM changes c
    WHERE (
        (m.evidence IS NOT NULL AND c.source = substr(m.evidence, 1, instr(m.evidence, ':') - 1) AND c.item_id = substr(m.evidence, instr(m.evidence, ':') + 1))
        OR EXISTS (SELECT 1 FROM memory_evidence me WHERE me.memory_id = m.id AND me.source = c.source AND me.item_id = c.item_id)
      )
      AND c.created_at > COALESCE(m.content_verified_at, m.updated_at)
      AND c.type IN (${STALE_TYPES})
      AND NOT (c.type = 'item.archived' AND EXISTS (
        SELECT 1 FROM changes r WHERE r.source = c.source AND r.item_id = c.item_id
          AND r.type = 'item.restored' AND r.created_at >= c.created_at
      ))
    ORDER BY c.seq DESC LIMIT 1) END AS stale_change
  FROM memory_items m`;

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((v): v is string => typeof v === "string" && v.trim().length > 0))];
  } catch {
    return [];
  }
}

function toItem(row: ItemRow): MemoryItem {
  const linked = parseStringArray(row.evidences_json);
  const evidences = linked.length > 0 ? linked : row.evidence ? [row.evidence] : [];
  const tags = parseStringArray(row.tags_json);
  return {
    id: row.id,
    store: row.store,
    content: row.content,
    course: row.course,
    pinned: Number(row.pinned) === 1,
    expiresAt: row.expires_at,
    evidence: row.evidence ?? evidences[0] ?? null,
    evidences,
    tags,
    stale: row.stale_change ? JSON.parse(row.stale_change) : null,
    position: Number(row.position),
    author: row.author,
    actor: row.actor,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    contentVerifiedAt: row.content_verified_at ?? row.updated_at,
    validFrom: row.valid_from ?? row.created_at,
    validTo: row.valid_to,
    supersededBy: row.superseded_by,
    lastUsedAt: row.last_used_at,
    useCount: Number(row.use_count),
  };
}

function snapshotOf(item: MemoryItem): Partial<MemoryItem> {
  return {
    content: item.content,
    course: item.course,
    pinned: item.pinned,
    expiresAt: item.expiresAt,
    evidence: item.evidence,
    ...(item.evidences && item.evidences.length > 1 ? { evidences: item.evidences } : {}),
    ...(item.tags && item.tags.length > 0 ? { tags: item.tags } : {}),
  };
}

function splitEvidenceRef(ref: string): [string, string] | null {
  const idx = ref.indexOf(":");
  if (idx <= 0 || idx === ref.length - 1) return null;
  return [ref.slice(0, idx), ref.slice(idx + 1)];
}

function normalizeEvidences(draft: MemoryDraft, existing?: MemoryItem): string[] {
  if (draft.evidences !== undefined) {
    return [...new Set((draft.evidences ?? []).map((e) => e.trim().replace(/^\[|\]$/g, "")).filter(Boolean))];
  }
  if (draft.evidence !== undefined) {
    const clean = draft.evidence?.trim().replace(/^\[|\]$/g, "") ?? "";
    return clean ? [clean] : [];
  }
  if (existing) {
    return existing.evidences && existing.evidences.length > 0 ? existing.evidences : existing.evidence ? [existing.evidence] : [];
  }
  return [];
}

function normalizeTags(draft: MemoryDraft, existing?: MemoryItem): string[] {
  if (draft.tags === undefined) return existing?.tags ?? [];
  if (draft.tags === null) return [];
  return [...new Set(draft.tags.map((t) => t.trim()).filter(Boolean))].slice(0, 12);
}

function sameStringList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function newMemoryId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return `m_${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * How established an entry is, from what happened to it rather than a score an agent picked:
 * agent-rated importance drifted upward and did not agree across sessions or models, so it was
 * dropped (ADR-0057 amendment). A pin is the user's own word and counts in full.
 */
export function useOf(item: Pick<MemoryItem, "pinned" | "useCount">): number {
  if (item.pinned) return 1;
  return Math.min(1, Math.log2(1 + Math.max(0, item.useCount)) / Math.log2(1 + USE_SATURATION));
}

const DEFAULT_AUTHOR: Record<MemoryStoreName, MemoryAuthor> = { user: "agent", notes: "agent", term: "unicorn", corrections: "user" };

export class D1MemoryStore implements MemoryItemStore {
  constructor(
    private readonly db: D1Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // --- entries ---------------------------------------------------------------------------

  async items(store?: MemoryStoreName): Promise<MemoryItem[]> {
    const rows = store
      ? await this.db.prepare(`${SELECT} WHERE m.store = ? AND m.deleted_at IS NULL ORDER BY m.position, m.created_at`).bind(store).all<ItemRow>()
      : await this.db.prepare(`${SELECT} WHERE m.deleted_at IS NULL ORDER BY m.store, m.position, m.created_at`).all<ItemRow>();
    return rows.results.map(toItem);
  }

  async item(id: string): Promise<(MemoryItem & { deletedAt: string | null }) | null> {
    const row = await this.db.prepare(`${SELECT} WHERE m.id = ?`).bind(id).first<ItemRow>();
    return row ? { ...toItem(row), deletedAt: row.deleted_at } : null;
  }

  async version(store: MemoryStoreName): Promise<string | null> {
    const row = await this.db.prepare("SELECT updated_at FROM memory_stores WHERE store = ?").bind(store).first<{ updated_at: string }>();
    return row?.updated_at ?? null;
  }

  async versions(): Promise<Map<MemoryStoreName, string>> {
    const rows = await this.db.prepare("SELECT store, updated_at FROM memory_stores").all<{ store: MemoryStoreName; updated_at: string }>();
    return new Map(rows.results.map((row) => [row.store, row.updated_at]));
  }

  /** Validates evidence refs against synced `items` or `changes` when the database has synced data. */
  async validateEvidences(refs: string[], courseHint?: string | null): Promise<{ invalid: string[]; suggestions: string[] }> {
    const unique = [...new Set(refs.filter(Boolean))];
    if (unique.length === 0) return { invalid: [], suggestions: [] };
    const hasSynced = await this.db
      .prepare("SELECT 1 AS ok FROM items UNION ALL SELECT 1 AS ok FROM changes LIMIT 1")
      .first<{ ok: number }>()
      .catch(() => null);
    if (!hasSynced) return { invalid: [], suggestions: [] };

    const invalid: string[] = [];
    for (const ref of unique) {
      const parts = splitEvidenceRef(ref);
      if (!parts) {
        invalid.push(ref);
        continue;
      }
      const found = await this.db
        .prepare(
          `SELECT 1 AS ok FROM items WHERE source = ? AND item_id = ?
           UNION ALL
           SELECT 1 AS ok FROM changes WHERE source = ? AND item_id = ?
           LIMIT 1`,
        )
        .bind(parts[0], parts[1], parts[0], parts[1])
        .first<{ ok: number }>();
      if (!found) invalid.push(ref);
    }
    if (invalid.length === 0) return { invalid: [], suggestions: [] };

    const suggestions: string[] = [];
    const primaryHint = courseParts(courseHint)[0] ?? null;
    const rows = primaryHint
      ? await this.db
          .prepare("SELECT source, item_id, title FROM items WHERE course = ? AND archived_at IS NULL ORDER BY updated_at DESC LIMIT 3")
          .bind(primaryHint)
          .all<{ source: string; item_id: string; title: string }>()
      : await this.db
          .prepare("SELECT source, item_id, title FROM items WHERE archived_at IS NULL ORDER BY updated_at DESC LIMIT 3")
          .all<{ source: string; item_id: string; title: string }>();
    for (const row of rows.results) {
      suggestions.push(`[${row.source}:${row.item_id}] ${row.title}`);
    }
    return { invalid, suggestions };
  }

  /**
   * Makes `store` hold exactly `next`, in that order, as one atomic batch. A draft with the id of
   * a live entry keeps it; with the id of a deleted entry restores it; without an id adds a new
   * entry. Live entries missing from `next` are soft-deleted (or marked `superseded` when another
   * draft lists their id in `supersedes`).
   */
  async commit(
    store: MemoryStoreName,
    next: MemoryDraft[],
    options: { writer: MemoryWriter; expectedVersion?: string | null },
  ): Promise<{ items: MemoryItem[]; changes: MemoryChange[] }> {
    const [current, version] = await Promise.all([this.items(store), this.version(store)]);
    if (options.expectedVersion !== undefined && (options.expectedVersion ?? null) !== version) {
      throw new MemoryConflictError(version ?? EPOCH);
    }
    const at = this.stamp(version);
    const writer = options.writer;
    // The check above and the batch below are separate round trips. This first statement repeats
    // the check inside the batch's transaction: if another writer committed in between, it raises
    // (json() on a non-JSON string) and the whole batch rolls back.
    const guard = this.db
      .prepare("SELECT CASE WHEN (SELECT updated_at FROM memory_stores WHERE store = ?) IS NOT ? THEN json(?) END")
      .bind(store, version, VERSION_GUARD);
    const byId = new Map(current.map((item) => [item.id, item]));
    const kept = new Set<string>();
    const supersededByMap = new Map<string, string>();
    const changes: MemoryChange[] = [];
    const statements: D1PreparedStatement[] = [];
    const result: MemoryItem[] = [];

    const syncEvidenceStmts = (memoryId: string, evidences: string[]) => {
      statements.push(this.db.prepare("DELETE FROM memory_evidence WHERE memory_id = ?").bind(memoryId));
      for (const ref of evidences) {
        const parts = splitEvidenceRef(ref);
        if (parts) {
          statements.push(
            this.db
              .prepare("INSERT OR IGNORE INTO memory_evidence (memory_id, source, item_id) VALUES (?, ?, ?)")
              .bind(memoryId, parts[0], parts[1]),
          );
        }
      }
    };

    for (const [index, draft] of next.entries()) {
      const content = draft.content.trim();
      if (!content) continue;
      const existing = draft.id ? byId.get(draft.id) : undefined;
      const course = draft.course === undefined ? existing?.course ?? detectCourse(content) : draft.course ? draft.course.toUpperCase() : null;
      const pinned = draft.pinned ?? existing?.pinned ?? false;
      const expiresAt = draft.expiresAt === undefined ? existing?.expiresAt ?? null : draft.expiresAt;
      const evidences = normalizeEvidences(draft, existing);
      const evidence = evidences[0] ?? null;
      const tags = normalizeTags(draft, existing);
      const tagsJson = JSON.stringify(tags);

      if (existing) {
        kept.add(existing.id);
        for (const oldId of draft.supersedes ?? []) {
          if (oldId !== existing.id) supersededByMap.set(oldId, existing.id);
        }
        const existingEvidences = existing.evidences ?? (existing.evidence ? [existing.evidence] : []);
        const existingTags = existing.tags ?? [];
        const evidencesChanged = !sameStringList(existingEvidences, evidences);
        const tagsChanged = !sameStringList(existingTags, tags);
        const contentOrEvidenceChanged =
          existing.content !== content ||
          existing.evidence !== evidence ||
          evidencesChanged ||
          (existing.stale !== null && draft.confirm === true);
        const metaChanged =
          existing.course !== course ||
          existing.pinned !== pinned ||
          existing.expiresAt !== expiresAt ||
          tagsChanged;

        const after: MemoryItem = {
          ...existing,
          content,
          course,
          pinned,
          expiresAt,
          evidence,
          evidences,
          tags,
          position: index,
        };

        if (contentOrEvidenceChanged || metaChanged) {
          after.updatedAt = at;
          // Only advance content_verified_at (and clear MAY BE STALE) when content/evidence changed or confirmed.
          const nextVerifiedAt = contentOrEvidenceChanged ? at : existing.contentVerifiedAt ?? existing.updatedAt;
          after.contentVerifiedAt = nextVerifiedAt;
          if (contentOrEvidenceChanged) after.stale = null;
          statements.push(
            this.db
              .prepare(
                "UPDATE memory_items SET content = ?, course = ?, pinned = ?, expires_at = ?, evidence = ?, tags_json = ?, position = ?, updated_at = ?, content_verified_at = ? WHERE id = ?",
              )
              .bind(content, course, pinned ? 1 : 0, expiresAt, evidence, tagsJson, index, at, nextVerifiedAt, existing.id),
          );
          if (evidencesChanged) syncEvidenceStmts(existing.id, evidences);
          changes.push({ op: "edit", id: existing.id, before: existing, after });
        } else if (existing.position !== index) {
          statements.push(this.db.prepare("UPDATE memory_items SET position = ? WHERE id = ?").bind(index, existing.id));
        }
        result.push(after);
        continue;
      }

      const restored = draft.id ? await this.item(draft.id) : null;
      if (restored && restored.store === store && restored.deletedAt) {
        for (const oldId of draft.supersedes ?? []) {
          if (oldId !== restored.id) supersededByMap.set(oldId, restored.id);
        }
        const after: MemoryItem = {
          ...restored,
          content,
          course,
          pinned,
          expiresAt,
          evidence,
          evidences,
          tags,
          stale: null,
          position: index,
          updatedAt: at,
          contentVerifiedAt: at,
          validTo: null,
          supersededBy: null,
        };
        delete (after as Partial<typeof restored>).deletedAt;
        statements.push(
          this.db
            .prepare(
              "UPDATE memory_items SET content = ?, course = ?, pinned = ?, expires_at = ?, evidence = ?, tags_json = ?, position = ?, updated_at = ?, content_verified_at = ?, valid_to = NULL, superseded_by = NULL, deleted_at = NULL WHERE id = ?",
            )
            .bind(content, course, pinned ? 1 : 0, expiresAt, evidence, tagsJson, index, at, at, restored.id),
        );
        syncEvidenceStmts(restored.id, evidences);
        changes.push({ op: "restore", id: restored.id, before: null, after });
        result.push(after);
        continue;
      }

      const item: MemoryItem = {
        id: newMemoryId(),
        store,
        content,
        course,
        pinned,
        expiresAt,
        evidence,
        evidences,
        tags,
        stale: null,
        position: index,
        author: writer.author,
        actor: writer.actor ?? null,
        createdAt: at,
        updatedAt: at,
        contentVerifiedAt: at,
        validFrom: at,
        validTo: null,
        supersededBy: null,
        lastUsedAt: null,
        useCount: 0,
      };
      for (const oldId of draft.supersedes ?? []) {
        supersededByMap.set(oldId, item.id);
      }
      statements.push(
        this.db
          .prepare(
            `INSERT INTO memory_items (id, store, content, course, pinned, expires_at, evidence, tags_json, position, author, actor, created_at, updated_at, content_verified_at, valid_from)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(item.id, store, content, course, pinned ? 1 : 0, expiresAt, evidence, tagsJson, index, item.author, item.actor, at, at, at, at),
      );
      if (evidences.length > 0) syncEvidenceStmts(item.id, evidences);
      changes.push({ op: "add", id: item.id, before: null, after: item });
      result.push(item);
    }

    for (const item of current) {
      if (kept.has(item.id)) continue;
      const replacementId = supersededByMap.get(item.id) ?? null;
      statements.push(
        this.db
          .prepare("UPDATE memory_items SET deleted_at = ?, valid_to = ?, superseded_by = ? WHERE id = ?")
          .bind(at, at, replacementId, item.id),
      );
      changes.push({
        op: replacementId ? "supersede" : "delete",
        id: item.id,
        before: item,
        after: null,
        supersededBy: replacementId,
      });
    }

    if (changes.length === 0 && statements.length === 0) {
      return { items: result, changes };
    }
    for (const change of changes) {
      const reason =
        change.op === "supersede" && change.supersededBy
          ? writer.reason
            ? `${writer.reason} (superseded by ${change.supersededBy})`
            : `Superseded by ${change.supersededBy}`
          : (writer.reason ?? null);
      statements.push(
        this.db
          .prepare("INSERT INTO memory_history (item_id, store, op, before_json, after_json, author, actor, via, reason, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(
            change.id,
            store,
            change.op,
            change.before ? JSON.stringify(snapshotOf(change.before)) : null,
            change.after ? JSON.stringify(snapshotOf(change.after)) : null,
            writer.author,
            writer.actor ?? null,
            writer.via ?? null,
            reason,
            at,
          ),
      );
    }
    statements.push(
      this.db
        .prepare("INSERT INTO memory_stores (store, updated_at) VALUES (?, ?) ON CONFLICT (store) DO UPDATE SET updated_at = excluded.updated_at")
        .bind(store, at),
    );
    try {
      await this.db.batch([guard, ...statements]);
    } catch (error) {
      if (isVersionGuardError(error)) {
        throw new MemoryConflictError((await this.version(store)) ?? EPOCH);
      }
      throw error;
    }
    bumpMemoryEpoch(this.db);
    return { items: result, changes };
  }

  async search(query: string, options: MemorySearchOptions = {}): Promise<ScoredMemory[]> {
    const now = this.now();
    const course = options.course ? options.course.toUpperCase() : null;
    const pool = (await this.items(options.store)).filter((item) => options.includeExpired || !isExpired(item, now, options.timeZone));
    if (pool.length === 0) return [];
    return searchPool(pool, query, now, { course, courseFilter: options.courseFilter, queries: options.queries }).slice(0, options.limit ?? 10);
  }

  /** Marks entries as used: retrieval reinforces recency, like rehearsal does for people. */
  async touch(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const at = this.now().toISOString();
    await this.db.batch(ids.map((id) => this.db.prepare("UPDATE memory_items SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?").bind(at, id)));
    bumpMemoryEpoch(this.db);
  }

  async history(id: string): Promise<MemoryHistoryEntry[]> {
    const rows = await this.db
      .prepare("SELECT seq, item_id, store, op, before_json, after_json, author, actor, via, reason, at FROM memory_history WHERE item_id = ? ORDER BY seq")
      .bind(id)
      .all<{
        seq: number;
        item_id: string;
        store: MemoryStoreName;
        op: MemoryChange["op"];
        before_json: string | null;
        after_json: string | null;
        author: MemoryAuthor;
        actor: string | null;
        via: string | null;
        reason: string | null;
        at: string;
      }>();
    return rows.results.map((row) => ({
      seq: row.seq,
      itemId: row.item_id,
      store: row.store,
      op: row.op,
      before: row.before_json ? JSON.parse(row.before_json) : null,
      after: row.after_json ? JSON.parse(row.after_json) : null,
      author: row.author,
      actor: row.actor,
      via: row.via,
      reason: row.reason,
      at: row.at,
    }));
  }

  async health(now: Date = this.now()): Promise<MemoryHealth> {
    const [live, superseded] = await Promise.all([
      this.items(),
      this.db.prepare("SELECT COUNT(*) AS n FROM memory_items WHERE superseded_by IS NOT NULL").first<{ n: number }>(),
    ]);
    const byStore: Record<MemoryStoreName, number> = { user: 0, notes: 0, term: 0, corrections: 0 };
    const thirtyDaysAgo = now.getTime() - 30 * 86_400_000;
    let staleCount = 0;
    let expiredCount = 0;
    let unusedOldCount = 0;
    let withEvidenceCount = 0;
    let withTagsCount = 0;
    for (const item of live) {
      byStore[item.store] += 1;
      if (item.stale) staleCount += 1;
      if (isExpired(item, now)) expiredCount += 1;
      if (item.evidence || (item.evidences?.length ?? 0) > 0) withEvidenceCount += 1;
      if ((item.tags?.length ?? 0) > 0) withTagsCount += 1;
      const last = Date.parse(item.lastUsedAt && item.lastUsedAt > item.updatedAt ? item.lastUsedAt : item.updatedAt);
      if (item.store === "notes" && item.useCount === 0 && !item.pinned && last < thirtyDaysAgo) {
        unusedOldCount += 1;
      }
    }
    return {
      total: live.length,
      byStore,
      staleCount,
      expiredCount,
      unusedOldCount,
      withEvidenceCount,
      withTagsCount,
      supersededCount: Number(superseded?.n ?? 0),
    };
  }

  // --- the whole-note view ---------------------------------------------------------------

  async get(domain: string): Promise<MemoryNote> {
    const store = toStoreName(domain);
    const [items, version] = await Promise.all([this.items(store), this.version(store)]);
    return noteOf(store, items, version);
  }

  async list(): Promise<MemoryNote[]> {
    const [items, versions] = await Promise.all([this.items(), this.versions()]);
    return MEMORY_STORES.map((store) =>
      noteOf(
        store,
        items.filter((item) => item.store === store),
        versions.get(store) ?? null,
      ),
    ).filter((note) => note.content !== "");
  }

  /**
   * Rewrites one store from note text. Entries are matched to live rows by content, then the
   * leftovers pair up in order as edits, so unchanged and edited-in-place entries keep their ids.
   */
  async save(domain: string, content: string, expectedUpdatedAt?: string): Promise<MemoryNote> {
    const store = toStoreName(domain);
    const tokens = estimateTokens(content);
    if (tokens > MEMORY_TOKEN_CAP) {
      throw new MemoryCapExceededError(tokens);
    }
    const [current, version] = await Promise.all([this.items(store), this.version(store)]);
    if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== (version ?? EPOCH) && expectedUpdatedAt !== noteOf(store, current, version).updatedAt) {
      throw new MemoryConflictError(version ?? EPOCH);
    }
    const drafts = matchDrafts(current, splitNote(content, storeSplit(store)));
    // Guarded by the version read above: a write that lands in between raises a conflict rather
    // than having its new entries deleted as "not in the rewritten note".
    const { items } = await this.commit(store, drafts, { writer: { author: DEFAULT_AUTHOR[store], via: store === "term" ? "sync" : null }, expectedVersion: version });
    return noteOf(store, items, (await this.version(store)) ?? this.now().toISOString());
  }

  // Timestamps are versions, so two writes in the same millisecond must still differ.
  private stamp(previous: string | null): string {
    const now = this.now();
    if (previous && now.toISOString() <= previous) {
      return new Date(Date.parse(previous) + 1).toISOString();
    }
    return now.toISOString();
  }
}

// --- Multilingual Precision Lexical + Cross-Lingual Concept Engine (Zero-LLM, O(N)) ----------

const EN_STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "but", "for", "with", "that", "this", "these", "those",
  "are", "was", "were", "is", "am", "be", "been", "being", "has", "have", "had", "do", "does", "did",
  "not", "no", "they", "their", "them", "we", "our", "us", "you", "your", "i", "me", "my", "he", "she", "it", "its",
  "from", "about", "into", "on", "in", "at", "to", "of", "by", "as", "up", "out", "over",
  "what", "when", "where", "which", "who", "whom", "why", "how", "can", "could", "should", "would", "will",
  "all", "any", "some", "there", "here", "just", "very", "also", "then", "than", "so", "if",
]);

const CJK_OR_KANA_OR_HANGUL = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const BARE_UNIT_CODE = /^[a-z]{2,4}\d{3,4}[a-z]?$/;
const JA_HIRAGANA_STOP = new Set(["の", "は", "が", "を", "に", "で", "と", "も", "か", "へ", "や", "ね", "よ", "わ", "です", "ます", "する", "いる", "ある", "こと", "もの", "それ", "これ"]);
const KO_PARTICLE_SUFFIX = /(?:에서|으로|부터|까지|처럼|보다|이고|이다|라고|한테|은|는|이|가|을|를|의|에|로|와|과|도|만|께)$/;

/** Multilingual tokenizer: diacritic-normalized Latin + CJK bigrams/trigrams + Japanese Kana + Korean Hangul. */
export function tokenizeMemory(text: string): string[] {
  const tokens: string[] = [];
  // Strip Latin combining diacritics while preserving Hangul syllables and Japanese voiced kana via NFC.
  const normalized = text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").toLowerCase();
  for (const match of normalized.matchAll(/[a-z0-9][a-z0-9_-]*/g)) {
    const word = match[0]!;
    if (word.length === 1 && !/\d/.test(word)) continue;
    if (EN_STOPWORDS.has(word)) continue;
    tokens.push(word);
    if (word.length > 4 && word.endsWith("ies")) tokens.push(`${word.slice(0, -3)}y`);
    else if (word.length > 4 && word.endsWith("ing")) tokens.push(word.slice(0, -3));
    else if (word.length > 4 && word.endsWith("ed")) tokens.push(word.slice(0, -2));
    else if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) tokens.push(word.slice(0, -1));
  }
  // CJK Han characters (Chinese & Japanese Kanji): bigrams + trigrams.
  for (const match of normalized.matchAll(/[\u3400-\u9fff\uf900-\ufaff]+/g)) {
    const chars = [...match[0]!];
    if (chars.length === 1) {
      tokens.push(chars[0]!);
    } else {
      for (let i = 0; i + 2 <= chars.length; i += 1) tokens.push(chars.slice(i, i + 2).join(""));
      for (let i = 0; i + 3 <= chars.length; i += 1) tokens.push(chars.slice(i, i + 3).join(""));
    }
  }
  // Japanese Katakana words (e.g. フォーマット, パートナー, テスト).
  for (const match of normalized.matchAll(/[\u30a0-\u30ffー]+/g)) {
    const word = match[0]!;
    if (word.length >= 2) tokens.push(word);
  }
  // Japanese Hiragana content runs (skipping 1-char particles / common auxiliaries).
  for (const match of normalized.matchAll(/[\u3040-\u309f]+/g)) {
    const word = match[0]!;
    if (word.length >= 2 && !JA_HIRAGANA_STOP.has(word)) tokens.push(word);
  }
  // Korean Hangul words + particle-stripped stems + compound bigrams.
  for (const match of normalized.matchAll(/[\uac00-\ud7af]+/g)) {
    const word = match[0]!;
    if (word.length < 2) continue;
    tokens.push(word);
    if (word.length >= 3) {
      const stem = word.replace(KO_PARTICLE_SUFFIX, "");
      if (stem.length >= 2 && stem !== word) tokens.push(stem);
      const chars = [...stem];
      if (chars.length >= 3) {
        for (let i = 0; i + 2 <= chars.length; i += 1) tokens.push(chars.slice(i, i + 2).join(""));
      }
    }
  }
  return [...new Set(tokens)];
}

/**
 * Scores `pool` for a query and any extra phrasings of it. An entry keeps the best score any
 * phrasing gives it, so a phrasing in the entry's own language rescues a cross-lingual miss and
 * an unhelpful phrasing costs nothing.
 */
export function searchPool(
  pool: MemoryItem[],
  query: string,
  now: Date,
  options: { course?: string | null; courseFilter?: boolean; queries?: string[] } = {},
): ScoredMemory[] {
  const given = [...new Set([query, ...(options.queries ?? [])].map((text) => text.trim()).filter(Boolean))].slice(0, 5);
  // No words at all means "list by course / recency / use", which the empty query does.
  const phrasings = given.length > 0 ? given : [""];
  const best = new Map<string, ScoredMemory>();
  for (const phrasing of phrasings) {
    for (const hit of scoreLexicalPool(pool, phrasing, now, options)) {
      const seen = best.get(hit.item.id);
      if (!seen || hit.score > seen.score) best.set(hit.item.id, hit);
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score || b.relevance - a.relevance || b.item.updatedAt.localeCompare(a.item.updatedAt));
}

export function scoreLexicalPool(
  pool: MemoryItem[],
  query: string,
  now: Date,
  options: { course?: string | null; courseFilter?: boolean } = {},
): ScoredMemory[] {
  const course = options.course ? options.course.toUpperCase() : null;
  const qTokens = tokenizeMemory(query);
  const qConcepts = extractConcepts(query);
  const queryHasText = query.trim().length > 0;
  const queryNonLatin = hasNonLatinScript(query);
  const queryLatin = hasLatinWords(query);
  const queryDetectedCourses = detectCourses(query);
  const implicitCourse = !course && queryDetectedCourses.length === 1 ? queryDetectedCourses[0]! : null;
  const effectiveCourse = course ?? implicitCourse;

  // Build corpus DF over pool for both lexical tokens and canonical cross-lingual concepts.
  const docTokens = new Map<string, Set<string>>();
  const docConcepts = new Map<string, Set<string>>();
  const df = new Map<string, number>();
  const cdf = new Map<string, number>();
  for (const item of pool) {
    const text = [item.content, item.course ?? "", ...(item.tags ?? [])].join(" ");
    const set = new Set(tokenizeMemory(text));
    docTokens.set(item.id, set);
    for (const tok of set) df.set(tok, (df.get(tok) ?? 0) + 1);
    const cSet = new Set(extractConcepts(text));
    docConcepts.set(item.id, cSet);
    for (const concept of cSet) cdf.set(concept, (cdf.get(concept) ?? 0) + 1);
  }
  const N = Math.max(1, pool.length);
  const idf = (tok: string) => Math.log(1 + (N - (df.get(tok) ?? 0) + 0.5) / ((df.get(tok) ?? 0) + 0.5));
  const cIdf = (concept: string) =>
    conceptSpecificity(concept) * Math.log(1 + (N - (cdf.get(concept) ?? 0) + 0.5) / ((cdf.get(concept) ?? 0) + 0.5));

  const qMaxIdf = qTokens.reduce((sum, tok) => sum + idf(tok), 0);
  const qMaxConceptIdf = qConcepts.reduce((sum, c) => sum + cIdf(c), 0);

  const scored: ScoredMemory[] = [];
  for (const item of pool) {
    const isExplicitCourseHit = Boolean(course && matchesCourse(item, course));
    const isEffectiveCourseHit = Boolean(effectiveCourse && matchesCourse(item, effectiveCourse));
    if (options.courseFilter && course && !isExplicitCourseHit) continue;

    let relevance = 0;
    if (queryHasText) {
      if (qTokens.length === 0 && qConcepts.length === 0) {
        if (!item.content.toLowerCase().includes(query.trim().toLowerCase())) continue;
        relevance = 0.5;
      } else {
        const dSet = docTokens.get(item.id)!;
        let matchedIdf = 0;
        let matchedNonCourseLex = false;
        for (const tok of qTokens) {
          const isUnitTok = BARE_UNIT_CODE.test(tok);
          if (dSet.has(tok)) {
            matchedIdf += idf(tok);
            if (!isUnitTok) matchedNonCourseLex = true;
          } else if (!CJK_OR_KANA_OR_HANGUL.test(tok) && tok.length >= 4) {
            for (const dTok of dSet) {
              const shorter = Math.min(tok.length, dTok.length);
              const longer = Math.max(tok.length, dTok.length);
              if (shorter >= 4 && shorter / longer >= 0.7 && (dTok.startsWith(tok) || tok.startsWith(dTok))) {
                matchedIdf += idf(tok) * 0.7;
                if (!isUnitTok) matchedNonCourseLex = true;
                break;
              }
            }
          }
        }
        const lexRel = qMaxIdf > 0 ? matchedIdf / qMaxIdf : 0;

        // Cross-lingual & academic-synonym concept score.
        // Ranking invariant: exact same-script lexical hits always outrank concept-only hits;
        // same-script paraphrases ("study buddy" -> "tutorial partner") rank slightly ahead of
        // cross-script concept hits ("study buddy" -> "小组队友"), while cross-script hits still
        // dominate zero-concept same-course distractors (e.g. "FIT2004 闭卷考试" -> "FIT2004 final exam").
        let effConcept = 0;
        if (qConcepts.length > 0 && qMaxConceptIdf > 0) {
          const dCSet = docConcepts.get(item.id)!;
          let matchedCIdf = 0;
          let matchedCount = 0;
          for (const concept of qConcepts) {
            if (dCSet.has(concept)) {
              matchedCIdf += cIdf(concept);
              matchedCount += 1;
            }
          }
          if (matchedCount > 0) {
            const conceptRel = matchedCIdf / qMaxConceptIdf;
            const docNonLatin = hasNonLatinScript(item.content);
            const docLatin = hasLatinWords(item.content);
            const isCrossScript = (queryNonLatin && !docNonLatin && docLatin) || (!queryNonLatin && queryLatin && docNonLatin && !docLatin);
            const conceptScale = isCrossScript ? 0.58 : 0.62;
            const nonCourseQTokens = qTokens.filter((t) => !BARE_UNIT_CODE.test(t)).length;
            if (isCrossScript || matchedNonCourseLex || conceptRel >= 0.5 || matchedCount >= 2 || nonCourseQTokens <= 3) {
              effConcept = conceptRel * conceptScale;
            }
          }
        }

        // Strict lexical/concept gate: course boost never resurrects zero-relevance entries when a query was given.
        if (lexRel === 0 && effConcept === 0) continue;

        let baseRel =
          matchedNonCourseLex && effConcept > 0
            ? Math.min(1, Math.max(lexRel, effConcept) + 0.14 * Math.min(lexRel, effConcept))
            : lexRel > 0 && effConcept > 0
              ? Math.min(1, Math.max(lexRel, effConcept) + 0.1 * Math.min(lexRel, effConcept))
              : Math.max(lexRel, effConcept);

        // If query explicitly names a single course (e.g. "FIT2004 闭卷考试"), softly demote notes
        // explicitly pinned to a different unit (e.g. FIT3171) so cross-course overlap never wins.
        if (effectiveCourse && item.course && !isEffectiveCourseHit) {
          baseRel *= 0.45;
        }

        relevance = Math.min(1, baseRel + (isEffectiveCourseHit ? 0.15 : 0));
      }
    } else if (course) {
      if (!isExplicitCourseHit) continue;
      relevance = 1;
    }

    const recency = recencyOf(item, now);
    const use = useOf(item);
    const score = SEARCH_WEIGHT_RELEVANCE * relevance + SEARCH_WEIGHT_RECENCY * recency + SEARCH_WEIGHT_USE * use;
    scored.push({
      item,
      relevance: round(relevance),
      recency: round(recency),
      use: round(use),
      score: round(score),
    });
  }

  return scored.sort((left, right) => right.score - left.score || right.relevance - left.relevance || right.item.updatedAt.localeCompare(left.item.updatedAt));
}

// --- Pure In-Memory Content Similarity & Clustering (O(1) DB reads) --------------------------

/**
 * Computes IDF-weighted cosine similarity over lexical tokens (bare unit codes stripped) with
 * cross-script concept bridging so EN/ZH/JA/KO duplicates are caught without collapsing
 * distinct same-course notes.
 */
// Just over the write-time "similar entries" threshold (0.42 in agent-memory.ts).
const CROSS_SCRIPT_SAME_UNIT_SIMILARITY = 0.45;
// conceptSpecificity at or above which one shared concept identifies a thing (consultation 1.4,
// revision 1.3; exam 1.0).
const SPECIFIC_CONCEPT = 1.2;

function unitCodesIn(text: string): Set<string> {
  return new Set([...text.toUpperCase().matchAll(/\b[A-Z]{2,4}\d{3,4}[A-Z]?\b/g)].map((match) => match[0]));
}

/** Latin words that can tie two languages together: not stopwords, not unit codes, 2+ letters or a number. */
function latinWordsIn(text: string): string[] {
  return [...text.toLowerCase().matchAll(/[a-z0-9][a-z0-9-]*/g)]
    .map((match) => match[0])
    .filter((word) => !BARE_UNIT_CODE.test(word) && !EN_STOPWORDS.has(word) && (word.length >= 2 || /\d/.test(word)));
}

export function contentSimilarity(a: string, b: string, df?: Map<string, number>, corpusSize = 50): number {
  const tokA = new Set(tokenizeMemory(a).filter((t) => !BARE_UNIT_CODE.test(t)));
  const tokB = new Set(tokenizeMemory(b).filter((t) => !BARE_UNIT_CODE.test(t)));
  let lexCos = 0;
  if (tokA.size > 0 && tokB.size > 0) {
    const weight = (t: string) => Math.log(1 + corpusSize / ((df?.get(t) ?? 1) + 1));
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (const t of tokA) {
      const w = weight(t);
      normA += w * w;
      if (tokB.has(t)) dot += w * w;
    }
    for (const t of tokB) {
      const w = weight(t);
      normB += w * w;
    }
    lexCos = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  // Cross-script duplicate check (e.g. EN "FIT2004 final exam is closed book" vs ZH "FIT2004 期末考试闭卷").
  // Requires >= 2 shared academic concepts so a single broad overlap (e.g. "assignment") never false-positives.
  const aNonLatin = hasNonLatinScript(a);
  const bNonLatin = hasNonLatinScript(b);
  if (aNonLatin !== bNonLatin) {
    const cA = new Set(extractConcepts(a));
    const cB = new Set(extractConcepts(b));
    let shared = 0;
    let sharedW = 0;
    let sharedSpecific = 0;
    let normA = 0;
    let normB = 0;
    for (const c of cA) {
      const w = conceptSpecificity(c);
      normA += w * w;
      if (cB.has(c)) {
        shared += 1;
        sharedW += w * w;
        if (w >= SPECIFIC_CONCEPT) sharedSpecific += 1;
      }
    }
    for (const c of cB) {
      const w = conceptSpecificity(c);
      normB += w * w;
    }
    if (shared >= 2 && normA > 0 && normB > 0) {
      const conceptCos = (sharedW / (Math.sqrt(normA) * Math.sqrt(normB))) * 0.85;
      return Math.max(lexCos, conceptCos);
    }
    // One shared thing is enough when both name the same unit: "FIT2004 答疑改到周五" and "FIT2004
    // consultation is Thursday 11am" are one fact in two languages, and the write-path A/B saw
    // agents add the Chinese one beside the English one 3 times in 3. A shared thing is an
    // academic concept or a Latin word both carry (a name like Priya, a room number). The
    // result only asks the agent whether the new entry updates the old one, so a near miss is cheap,
    // but a broad concept ("assignment", "exam") alone ties too much together to count.
    const unitsA = unitCodesIn(a);
    if (unitsA.size > 0 && [...unitCodesIn(b)].some((code) => unitsA.has(code))) {
      const latinB = new Set(latinWordsIn(b));
      const sharedLatin = latinWordsIn(a).filter((word) => latinB.has(word)).length;
      if (sharedSpecific + sharedLatin >= 1) return Math.max(lexCos, CROSS_SCRIPT_SAME_UNIT_SIMILARITY);
    }
  }

  return lexCos;
}

export function buildTokenDf(items: Array<Pick<MemoryItem, "content" | "tags">>): Map<string, number> {
  const df = new Map<string, number>();
  for (const item of items) {
    const text = [item.content, ...(item.tags ?? [])].join(" ");
    for (const tok of tokenizeMemory(text)) df.set(tok, (df.get(tok) ?? 0) + 1);
  }
  return df;
}

/** Finds near-duplicate clusters inside `items` in memory (single-linkage with per-store isolation, 0 SQL queries). */
export function clusterSimilarItems(items: MemoryItem[], threshold = 0.5): MemoryItem[][] {
  if (items.length < 2) return [];
  const df = buildTokenDf(items);
  const parent = new Map(items.map((item) => [item.id, item.id]));
  const root = (id: string): string => {
    const p = parent.get(id)!;
    if (p === id) return id;
    const r = root(p);
    parent.set(id, r);
    return r;
  };
  for (let i = 0; i < items.length; i += 1) {
    const a = items[i]!;
    for (let j = i + 1; j < items.length; j += 1) {
      const b = items[j]!;
      if (a.store !== b.store) continue;
      // Avoid merging notes explicitly pinned to different courses (dual-listed slash units overlap).
      if (a.course && b.course && !courseParts(a.course).some((p) => courseParts(b.course).includes(p))) continue;
      const sim = contentSimilarity(
        [a.content, ...(a.tags ?? [])].join(" "),
        [b.content, ...(b.tags ?? [])].join(" "),
        df,
        items.length,
      );
      if (sim >= threshold) parent.set(root(b.id), root(a.id));
    }
  }
  const groups = new Map<string, MemoryItem[]>();
  for (const item of items) {
    const r = root(item.id);
    groups.set(r, [...(groups.get(r) ?? []), item]);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

/**
 * Pairs new note entries with live rows for a whole-store rewrite (TERM, `remember`). Same text
 * keeps its id. A changed entry keeps its id only when it still reads like the same fact (most of
 * its words survive); anything else is a new entry, and the row it did not pair with is deleted.
 * Pairing by position alone would hand a new rule the id, unit, pin and evidence of
 * whatever rule `remember` just trimmed to make room.
 */
export function matchDrafts(current: MemoryItem[], entries: string[]): MemoryDraft[] {
  const unused = new Map<string, MemoryItem[]>();
  for (const item of current) {
    unused.set(item.content, [...(unused.get(item.content) ?? []), item]);
  }
  const drafts: MemoryDraft[] = entries.map((content) => {
    const item = unused.get(content)?.shift();
    return item ? { id: item.id, content } : { content };
  });
  const leftover = [...unused.values()].flat();
  const candidates: Array<{ draft: MemoryDraft; item: MemoryItem; overlap: number }> = [];
  for (const draft of drafts) {
    if (draft.id) continue;
    const words = new Set(tokenizeMemory(draft.content));
    const specifics = specificsOf(draft.content);
    for (const item of leftover) {
      // "Assignment 1 is due Friday" and "Assignment 2 is due Friday" share nearly every word and
      // are different facts: a number, date or unit code that differs means a new entry.
      if (specificsOf(item.content) !== specifics) continue;
      const overlap = jaccard(words, new Set(tokenizeMemory(item.content)));
      if (overlap >= SAME_FACT_OVERLAP) candidates.push({ draft, item, overlap });
    }
  }
  candidates.sort((a, b) => b.overlap - a.overlap || a.item.position - b.item.position);
  const paired = new Set<string>();
  for (const { draft, item } of candidates) {
    if (draft.id || paired.has(item.id)) continue;
    draft.id = item.id;
    paired.add(item.id);
  }
  return drafts;
}

// Share of words two versions of one entry have in common before they count as the same fact.
const SAME_FACT_OVERLAP = 0.5;

// The tokens that pin a fact to one thing: anything with a digit (numbers, dates, unit codes).
// A correction's leading "- [2026-12-09]" is when it was said, not part of the fact.
function specificsOf(content: string): string {
  const body = content.replace(/^- \[\d{4}-\d{2}-\d{2}\]\s*/, "").toLowerCase();
  return [...new Set(body.match(/[a-z]*\d[a-z0-9-]*/g) ?? [])].sort().join(" ");
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function noteOf(store: MemoryStoreName, items: MemoryItem[], version: string | null): MemoryNote {
  const content = joinNote(
    items.map((item) => item.content),
    storeSplit(store),
  );
  return { domain: store, content, updatedAt: content ? version ?? EPOCH : version ?? EPOCH };
}

function toStoreName(domain: string): MemoryStoreName {
  const key = domain.trim().toLowerCase();
  if (!(MEMORY_STORES as string[]).includes(key)) {
    throw new Error(`Unknown memory store "${domain}". Use one of: ${MEMORY_STORES.join(", ")}.`);
  }
  return key as MemoryStoreName;
}

/**
 * True once an entry's last day is over. A date-only expiry ("2026-12-10") ends with that day in
 * the user's time zone when one is given; UTC would keep it alive until 11 am the next day in
 * Melbourne, or drop it the evening before in Los Angeles.
 */
export function isExpired(item: Pick<MemoryItem, "expiresAt">, now: Date, timeZone?: string | null): boolean {
  if (item.expiresAt === null) return false;
  if (item.expiresAt.length !== 10) return Date.parse(item.expiresAt) < now.getTime();
  return item.expiresAt < localDay(now, timeZone);
}

const dayFormatters = new Map<string, Intl.DateTimeFormat>();

/** "2026-12-10" for `now` in `timeZone` (UTC when missing or unknown). */
export function localDay(now: Date, timeZone?: string | null): string {
  const zone = timeZone || "UTC";
  let formatter = dayFormatters.get(zone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
    } catch {
      return now.toISOString().slice(0, 10);
    }
    if (dayFormatters.size < 128) dayFormatters.set(zone, formatter);
  }
  const parts = Object.fromEntries(formatter.formatToParts(now).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function recencyOf(item: Pick<MemoryItem, "lastUsedAt" | "updatedAt">, now: Date): number {
  const last = Date.parse(item.lastUsedAt && item.lastUsedAt > item.updatedAt ? item.lastUsedAt : item.updatedAt);
  const days = Math.max(0, (now.getTime() - last) / 86_400_000);
  return Math.pow(0.5, days / RECENCY_HALF_LIFE_DAYS);
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
