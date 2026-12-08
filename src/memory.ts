// Memory v3 (ADR-0057): atomic entries.
//
// Every fact unicorn's agents keep about the user is one row in `memory_items`, with a stable id
// ("m_3f9a1c2b"), the store it belongs to (user / notes / term / corrections), and the metadata
// retrieval needs: the unit it is about, an importance from 1 to 5, an optional expiry, and when
// it was last used. Agents edit and forget entries by id; nothing is ever rewritten wholesale.
//
// Three properties matter more than the schema:
//
//   - Ids are stable. An edit keeps the id and the entry's place; a whole-store rewrite (TERM,
//     remember, the v2 `old_text` operations) is diffed against the live rows, so an unchanged
//     entry keeps its id across rewrites.
//   - Nothing is lost. Deletes are soft and every change appends a `memory_history` row with the
//     before and after state, the author (user, agent or unicorn), the client and the reason.
//     The panel shows an entry's whole life and can restore any version.
//   - Retrieval is scored, not dumped. search() ranks entries by relevance + recency + importance,
//     the retrieval function of Park et al., "Generative Agents" (2023): each term normalised to
//     [0, 1] and summed. Being surfaced by a search refreshes an entry's recency, so what the
//     agent keeps using stays near the top and what nobody asks about decays.
//
// The legacy note interface (get / list / save of one Markdown-ish note per domain) is still
// implemented on top of the rows, for the writers that rebuild a whole store each time.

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
  importance: number;
  expiresAt: string | null;
  /** "source:item_id" of the synced item this entry rests on. */
  evidence: string | null;
  /** Set when that item changed after the entry was last written: the entry may no longer hold. */
  stale: { type: string; title: string; at: string } | null;
  position: number;
  author: MemoryAuthor;
  actor: string | null;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
  useCount: number;
}

/** What a writer wants an entry to be. With an id it is that entry (kept, edited or restored). */
export interface MemoryDraft {
  id?: string;
  content: string;
  course?: string | null;
  importance?: number;
  expiresAt?: string | null;
  evidence?: string | null;
  /** Mark a stale entry as checked: it still holds even though its evidence changed. */
  confirm?: boolean;
}

export interface MemoryWriter {
  author: MemoryAuthor;
  actor?: string | null;
  via?: string | null;
  reason?: string | null;
}

export interface MemoryChange {
  op: "add" | "edit" | "delete" | "restore";
  id: string;
  before: MemoryItem | null;
  after: MemoryItem | null;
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
  limit?: number;
  /** Include entries whose expiry has passed (off by default: a lapsed follow-up is not a fact). */
  includeExpired?: boolean;
}

export interface ScoredMemory {
  item: MemoryItem;
  score: number;
  relevance: number;
  recency: number;
  importance: number;
}

// ADR-0024's cap on what one reasoning call reads in full. Memory v3 no longer reads everything,
// but the stores that are always pinned (profile, rules, term) still fit inside it.
export const MEMORY_TOKEN_CAP = 4_000;

// Recency halves every two weeks: a follow-up nobody touched for a month weighs a quarter.
export const RECENCY_HALF_LIFE_DAYS = 14;

// Rough token estimate without a tokenizer dependency. Latin text averages ~4 chars
// per token, but CJK and other wide scripts run closer to ~1.5 chars per token, so a
// flat length/4 would let a note 4x over the real cap through. Count wide codepoints
// at a heavier rate so the cap holds across scripts.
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

// CJK, Hangul, kana, and fullwidth ranges — the scripts where one character is
// roughly one token.
function isWide(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x11ff) || // Hangul Jamo
    (codePoint >= 0x2e80 && codePoint <= 0x9fff) || // CJK radicals through Unified
    (codePoint >= 0xa960 && codePoint <= 0xa97f) || // Hangul Jamo Extended-A
    (codePoint >= 0xac00 && codePoint <= 0xd7ff) || // Hangul Syllables
    (codePoint >= 0xf900 && codePoint <= 0xfaff) || // CJK Compatibility Ideographs
    (codePoint >= 0xff00 && codePoint <= 0xffef) || // Halfwidth/Fullwidth Forms
    (codePoint >= 0x20000 && codePoint <= 0x3ffff) // CJK Extension B+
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
    super(
      `Memory changed since it was read (now ${currentUpdatedAt}). Re-read with get_memory, merge, and retry.`,
    );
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
  itemsAndVersions?(): Promise<{ items: MemoryItem[]; versions: Map<MemoryStoreName, string> }>;
  item(id: string): Promise<(MemoryItem & { deletedAt: string | null }) | null>;
  version(store: MemoryStoreName): Promise<string | null>;
  commit(store: MemoryStoreName, next: MemoryDraft[], options: { writer: MemoryWriter; expectedVersion?: string | null }): Promise<{ items: MemoryItem[]; changes: MemoryChange[] }>;
  search(query: string, options?: MemorySearchOptions): Promise<ScoredMemory[]>;
  touch(ids: string[]): Promise<void>;
  history(id: string): Promise<MemoryHistoryEntry[]>;
}

const EPOCH = "1970-01-01T00:00:00.000Z";

// "§" on its own line separates multi-line entries in user and notes; term and corrections have
// always been one entry per line.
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

// Unit codes as Monash and most Australian universities write them (FIT3171, MAT1830, ENG1005).
const COURSE_CODE = /\b([A-Z]{3,4}\d{4}[A-Z]?)\b/;

/** The unit an entry is about, when it names exactly one. */
export function detectCourse(content: string): string | null {
  const codes = new Set([...content.toUpperCase().matchAll(new RegExp(COURSE_CODE, "g"))].map((match) => match[1]!));
  return codes.size === 1 ? [...codes][0]! : null;
}

interface ItemRow {
  id: string;
  store: MemoryStoreName;
  content: string;
  course: string | null;
  importance: number;
  expires_at: string | null;
  evidence: string | null;
  stale_change: string | null;
  position: number;
  author: MemoryAuthor;
  actor: string | null;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
  use_count: number;
  deleted_at: string | null;
}

// The newest change to the evidence item since the entry was written, if it is one that can make
// the entry wrong (a moved deadline, a released grade, an edited or removed post). Computed on
// read from the never-pruned change log, so there is no second copy to keep in sync.
const STALE_TYPES = "'deadline.changed', 'grade.changed', 'content.changed', 'state.changed', 'item.archived'";
const SELECT = `SELECT m.id, m.store, m.content, m.course, m.importance, m.expires_at, m.evidence, m.position, m.author, m.actor,
  m.created_at, m.updated_at, m.last_used_at, m.use_count, m.deleted_at,
  CASE WHEN m.evidence IS NULL THEN NULL ELSE (
    SELECT json_object('type', c.type, 'title', c.title, 'at', c.created_at) FROM changes c
    WHERE c.source = substr(m.evidence, 1, instr(m.evidence, ':') - 1)
      AND c.item_id = substr(m.evidence, instr(m.evidence, ':') + 1)
      AND c.created_at > m.updated_at
      AND c.type IN (${STALE_TYPES})
    ORDER BY c.seq DESC LIMIT 1) END AS stale_change
  FROM memory_items m`;

function toItem(row: ItemRow): MemoryItem {
  return {
    id: row.id,
    store: row.store,
    content: row.content,
    course: row.course,
    importance: Number(row.importance),
    expiresAt: row.expires_at,
    evidence: row.evidence,
    stale: row.stale_change ? JSON.parse(row.stale_change) : null,
    position: Number(row.position),
    author: row.author,
    actor: row.actor,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
    useCount: Number(row.use_count),
  };
}

function snapshotOf(item: MemoryItem): Partial<MemoryItem> {
  return { content: item.content, course: item.course, importance: item.importance, expiresAt: item.expiresAt, evidence: item.evidence };
}

export function newMemoryId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return `m_${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function clampImportance(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(5, Math.max(1, Math.round(value)));
}

const DEFAULT_IMPORTANCE: Record<MemoryStoreName, number> = { user: 4, notes: 3, term: 3, corrections: 5 };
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

  /** Reads all live items and store timestamps in one D1 batch roundtrip. */
  async itemsAndVersions(): Promise<{ items: MemoryItem[]; versions: Map<MemoryStoreName, string> }> {
    const qItems = this.db.prepare(`${SELECT} WHERE m.deleted_at IS NULL ORDER BY m.store, m.position, m.created_at`);
    const qVersions = this.db.prepare("SELECT store, updated_at FROM memory_stores");
    if (typeof this.db.batch === "function") {
      const [itemRes, verRes] = await this.db.batch([qItems, qVersions]);
      const items = ((itemRes?.results ?? []) as ItemRow[]).map(toItem);
      const versions = new Map(((verRes?.results ?? []) as Array<{ store: MemoryStoreName; updated_at: string }>).map((row) => [row.store, row.updated_at]));
      return { items, versions };
    }
    const [itemRes, verRes] = await Promise.all([
      qItems.all<ItemRow>(),
      qVersions.all<{ store: MemoryStoreName; updated_at: string }>(),
    ]);
    return {
      items: itemRes.results.map(toItem),
      versions: new Map(verRes.results.map((row) => [row.store, row.updated_at])),
    };
  }

  async item(id: string): Promise<(MemoryItem & { deletedAt: string | null }) | null> {
    const row = await this.db.prepare(`${SELECT} WHERE m.id = ?`).bind(id).first<ItemRow>();
    return row ? { ...toItem(row), deletedAt: row.deleted_at } : null;
  }

  async version(store: MemoryStoreName): Promise<string | null> {
    const row = await this.db.prepare("SELECT updated_at FROM memory_stores WHERE store = ?").bind(store).first<{ updated_at: string }>();
    return row?.updated_at ?? null;
  }

  /**
   * Makes `store` hold exactly `next`, in that order, as one atomic batch. A draft with the id of
   * a live entry keeps it (edited if anything changed); with the id of a deleted entry it restores
   * it; without an id it is a new entry. Live entries missing from `next` are soft-deleted.
   */
  async commit(
    store: MemoryStoreName,
    next: MemoryDraft[],
    options: { writer: MemoryWriter; expectedVersion?: string | null },
  ): Promise<{ items: MemoryItem[]; changes: MemoryChange[] }> {
    let current: MemoryItem[];
    let version: string | null;
    if (typeof this.db.batch === "function") {
      const [itemRes, verRes] = await this.db.batch([
        this.db.prepare(`${SELECT} WHERE m.store = ? AND m.deleted_at IS NULL ORDER BY m.position, m.created_at`).bind(store),
        this.db.prepare("SELECT updated_at FROM memory_stores WHERE store = ?").bind(store),
      ]);
      current = ((itemRes?.results ?? []) as ItemRow[]).map(toItem);
      version = ((verRes?.results ?? [])[0] as { updated_at: string } | undefined)?.updated_at ?? null;
    } else {
      [current, version] = await Promise.all([this.items(store), this.version(store)]);
    }
    if (options.expectedVersion !== undefined && (options.expectedVersion ?? null) !== version) {
      throw new MemoryConflictError(version ?? EPOCH);
    }
    const at = this.stamp(version);
    const writer = options.writer;
    const byId = new Map(current.map((item) => [item.id, item]));
    const kept = new Set<string>();
    const changes: MemoryChange[] = [];
    const statements: D1PreparedStatement[] = [];
    const result: MemoryItem[] = [];

    for (const [index, draft] of next.entries()) {
      const content = draft.content.trim();
      if (!content) continue;
      const existing = draft.id ? byId.get(draft.id) : undefined;
      const course = draft.course === undefined ? existing?.course ?? detectCourse(content) : draft.course ? draft.course.toUpperCase() : null;
      const importance = clampImportance(draft.importance, existing?.importance ?? DEFAULT_IMPORTANCE[store]);
      const expiresAt = draft.expiresAt === undefined ? existing?.expiresAt ?? null : draft.expiresAt;
      const evidence = draft.evidence === undefined ? existing?.evidence ?? null : draft.evidence;
      if (existing) {
        kept.add(existing.id);
        const after: MemoryItem = { ...existing, content, course, importance, expiresAt, evidence, position: index };
        // Re-saving an entry unchanged is how an agent confirms a stale one still holds.
        const edited =
          existing.content !== content || existing.course !== course || existing.importance !== importance || existing.expiresAt !== expiresAt || existing.evidence !== evidence || (existing.stale !== null && draft.confirm === true);
        if (edited) {
          after.updatedAt = at;
          after.stale = null;
          statements.push(
            this.db
              .prepare("UPDATE memory_items SET content = ?, course = ?, importance = ?, expires_at = ?, evidence = ?, position = ?, updated_at = ? WHERE id = ?")
              .bind(content, course, importance, expiresAt, evidence, index, at, existing.id),
          );
          changes.push({ op: "edit", id: existing.id, before: existing, after });
        } else if (existing.position !== index) {
          statements.push(this.db.prepare("UPDATE memory_items SET position = ? WHERE id = ?").bind(index, existing.id));
        }
        result.push(after);
        continue;
      }
      const restored = draft.id ? await this.item(draft.id) : null;
      if (restored && restored.store === store && restored.deletedAt) {
        const after: MemoryItem = { ...restored, content, course, importance, expiresAt, evidence, stale: null, position: index, updatedAt: at };
        delete (after as Partial<typeof restored>).deletedAt;
        statements.push(
          this.db
            .prepare("UPDATE memory_items SET content = ?, course = ?, importance = ?, expires_at = ?, evidence = ?, position = ?, updated_at = ?, deleted_at = NULL WHERE id = ?")
            .bind(content, course, importance, expiresAt, evidence, index, at, restored.id),
        );
        changes.push({ op: "restore", id: restored.id, before: null, after });
        result.push(after);
        continue;
      }
      const item: MemoryItem = {
        id: newMemoryId(),
        store,
        content,
        course,
        importance,
        expiresAt,
        evidence,
        stale: null,
        position: index,
        author: writer.author,
        actor: writer.actor ?? null,
        createdAt: at,
        updatedAt: at,
        lastUsedAt: null,
        useCount: 0,
      };
      statements.push(
        this.db
          .prepare(`INSERT INTO memory_items (id, store, content, course, importance, expires_at, evidence, position, author, actor, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(item.id, store, content, course, importance, expiresAt, evidence, index, item.author, item.actor, at, at),
      );
      changes.push({ op: "add", id: item.id, before: null, after: item });
      result.push(item);
    }

    for (const item of current) {
      if (kept.has(item.id)) continue;
      statements.push(this.db.prepare("UPDATE memory_items SET deleted_at = ? WHERE id = ?").bind(at, item.id));
      changes.push({ op: "delete", id: item.id, before: item, after: null });
    }

    if (changes.length === 0 && statements.length === 0) {
      return { items: result, changes };
    }
    for (const change of changes) {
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
            writer.reason ?? null,
            at,
          ),
      );
    }
    statements.push(
      this.db
        .prepare("INSERT INTO memory_stores (store, updated_at) VALUES (?, ?) ON CONFLICT (store) DO UPDATE SET updated_at = excluded.updated_at")
        .bind(store, at),
    );
    await this.db.batch(statements);
    bumpMemoryEpoch(this.db);
    return { items: result, changes };
  }

  async search(query: string, options: MemorySearchOptions = {}): Promise<ScoredMemory[]> {
    const now = this.now();
    const course = options.course ? options.course.toUpperCase() : null;
    const pool = (await this.items(options.store)).filter((item) => options.includeExpired || !isExpired(item, now));
    const raw = new Map<string, number>();
    const terms = queryTerms(query);
    if (terms.length > 0) {
      // Trigram FTS needs three characters; shorter terms ("考试", "A2") fall back to a substring
      // match, scored like one average FTS hit.
      const long = [...new Set(terms.filter((term) => [...term].length >= 3).flatMap(ftsTerms))].slice(0, 40);
      if (long.length > 0) {
        const match = long.map((term) => `"${term.replace(/"/g, '""')}"`).join(" OR ");
        const rows = await this.db
          .prepare(
            `SELECT m.id AS id, bm25(memory_items_fts) AS rank
             FROM memory_items_fts JOIN memory_items m ON m.rowid = memory_items_fts.rowid
             WHERE memory_items_fts MATCH ? AND m.deleted_at IS NULL`,
          )
          .bind(match)
          .all<{ id: string; rank: number }>();
        for (const row of rows.results) raw.set(row.id, -Number(row.rank));
      }
      const short = terms.filter((term) => [...term].length < 3);
      if (short.length > 0) {
        const base = raw.size ? [...raw.values()].reduce((sum, value) => sum + value, 0) / raw.size : 1;
        for (const item of pool) {
          const haystack = `${item.content} ${item.course ?? ""}`.toLowerCase();
          const hits = short.filter((term) => haystack.includes(term.toLowerCase())).length;
          if (hits > 0) raw.set(item.id, (raw.get(item.id) ?? 0) + base * hits);
        }
      }
    }
    const maxRaw = Math.max(0, ...raw.values());
    const scored = pool
      .map((item): ScoredMemory | null => {
        let relevance = maxRaw > 0 ? (raw.get(item.id) ?? 0) / maxRaw : 0;
        if (course && (item.course === course || item.content.toUpperCase().includes(course))) {
          relevance = Math.min(1, relevance + 0.5);
        }
        if (terms.length > 0 && relevance === 0) return null;
        const recency = recencyOf(item, now);
        const importance = item.importance / 5;
        return { item, relevance: round(relevance), recency: round(recency), importance: round(importance), score: round(relevance + recency + importance) };
      })
      .filter((entry): entry is ScoredMemory => entry !== null)
      .sort((left, right) => right.score - left.score || right.item.updatedAt.localeCompare(left.item.updatedAt));
    return scored.slice(0, options.limit ?? 10);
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
      .all<{ seq: number; item_id: string; store: MemoryStoreName; op: MemoryChange["op"]; before_json: string | null; after_json: string | null; author: MemoryAuthor; actor: string | null; via: string | null; reason: string | null; at: string }>();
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

  // --- the whole-note view ---------------------------------------------------------------

  async get(domain: string): Promise<MemoryNote> {
    const store = toStoreName(domain);
    if (typeof this.db.batch === "function") {
      const [itemRes, verRes] = await this.db.batch([
        this.db.prepare(`${SELECT} WHERE m.store = ? AND m.deleted_at IS NULL ORDER BY m.position, m.created_at`).bind(store),
        this.db.prepare("SELECT updated_at FROM memory_stores WHERE store = ?").bind(store),
      ]);
      const items = ((itemRes?.results ?? []) as ItemRow[]).map(toItem);
      const version = ((verRes?.results ?? [])[0] as { updated_at: string } | undefined)?.updated_at ?? null;
      return noteOf(store, items, version);
    }
    const [items, version] = await Promise.all([this.items(store), this.version(store)]);
    return noteOf(store, items, version);
  }

  async list(): Promise<MemoryNote[]> {
    const { items, versions } = await this.itemsAndVersions();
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
   * leftovers pair up in order as edits, so an entry that did not change keeps its id and an entry
   * that changed in place keeps its id too.
   */
  async save(domain: string, content: string, expectedUpdatedAt?: string): Promise<MemoryNote> {
    const store = toStoreName(domain);
    const tokens = estimateTokens(content);
    if (tokens > MEMORY_TOKEN_CAP) {
      throw new MemoryCapExceededError(tokens);
    }
    const current = await this.items(store);
    const version = await this.version(store);
    if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== (version ?? EPOCH) && expectedUpdatedAt !== noteOf(store, current, version).updatedAt) {
      throw new MemoryConflictError(version ?? EPOCH);
    }
    const drafts = matchDrafts(current, splitNote(content, storeSplit(store)));
    const { items } = await this.commit(store, drafts, { writer: { author: DEFAULT_AUTHOR[store], via: store === "term" ? "sync" : null } });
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

/** Pairs new note entries with live rows: same text keeps its id, the rest pair up in order. */
export function matchDrafts(current: MemoryItem[], entries: string[]): MemoryDraft[] {
  const unused = new Map<string, MemoryItem[]>();
  for (const item of current) {
    unused.set(item.content, [...(unused.get(item.content) ?? []), item]);
  }
  const drafts: MemoryDraft[] = entries.map((content) => {
    const same = unused.get(content);
    const item = same?.shift();
    return item ? { id: item.id, content } : { content };
  });
  const leftover = [...unused.values()].flat().sort((left, right) => left.position - right.position);
  for (const draft of drafts) {
    if (draft.id || leftover.length === 0) continue;
    draft.id = leftover.shift()!.id;
  }
  return drafts;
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

export function isExpired(item: Pick<MemoryItem, "expiresAt">, now: Date): boolean {
  return item.expiresAt !== null && Date.parse(item.expiresAt.length === 10 ? `${item.expiresAt}T23:59:59Z` : item.expiresAt) < now.getTime();
}

export function recencyOf(item: Pick<MemoryItem, "lastUsedAt" | "updatedAt">, now: Date): number {
  const last = Date.parse(item.lastUsedAt && item.lastUsedAt > item.updatedAt ? item.lastUsedAt : item.updatedAt);
  const days = Math.max(0, (now.getTime() - last) / 86_400_000);
  return Math.pow(0.5, days / RECENCY_HALF_LIFE_DAYS);
}

function queryTerms(query: string): string[] {
  return [
    ...new Set(
      query
        .split(/[\s,，。、;；:：!?！？()（）"'“”‘’]+/u)
        .map((term) => term.trim())
        .filter(Boolean),
    ),
  ].slice(0, 12);
}

const STOPWORDS = new Set(["the", "and", "for", "with", "that", "this", "are", "was", "has", "have", "not", "but", "they", "their", "from", "about", "into", "its"]);

// A Chinese sentence arrives as one "word": break it into its trigrams so a query matches entries
// that share most of its phrases rather than only an exact copy of the whole sentence.
function ftsTerms(term: string): string[] {
  if (STOPWORDS.has(term.toLowerCase())) return [];
  const chars = [...term];
  if (chars.length <= 3 || !chars.some((char) => isWide(char.codePointAt(0)!))) return [term];
  const grams: string[] = [];
  for (let index = 0; index + 3 <= chars.length; index += 1) grams.push(chars.slice(index, index + 3).join(""));
  return grams;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
