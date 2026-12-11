// ADR-0031/0035 briefs: durable output of scheduled playbooks and the daily
// digest. This is the one inbox the door's get_briefs/ack_briefs/write_brief
// tools read from and write to.

import { bumpDataEpoch, canCacheAcrossRequests, getTenantCache } from "./db-cache";

// The four built-in kinds, plus any kebab-case slug a routine names through
// write_brief (ADR-0035) — migration 0012 dropped the old closed CHECK
// constraint on `briefs.kind` for exactly this reason.
export type BriefKind = "weekly-plan" | "assignment-plan" | "forum-brief" | "digest" | string;

// write_brief's id scheme (ADR-0035): a repeated idempotencyKey is a no-op
// because D1BriefStore.insert() is idempotent on `id`.
export function routineBriefId(kind: string, idempotencyKey: string): string {
  return `routine:${kind}:${idempotencyKey}`;
}

export interface Brief {
  id: string;
  kind: BriefKind;
  subject: string;
  title: string;
  body: string;
  createdAt: string;
  readAt: string | null;
}

export interface BriefInput {
  id: string;
  kind: BriefKind;
  subject: string;
  title: string;
  body: string;
  createdAt?: string;
}

export interface BriefListQuery {
  unreadOnly?: boolean;
  limit?: number;
  kind?: string;
  subject?: string;
  summaryOnly?: boolean;
}

export interface BriefStore {
  // Idempotent on `id`: a retried cycle that recomputes the same brief is a no-op,
  // so scheduled triggers never need their own dedupe bookkeeping.
  insert(input: BriefInput): Promise<Brief>;
  list(query?: BriefListQuery): Promise<Brief[]>;
  countUnread?(): Promise<number>;
  markRead(ids: string[]): Promise<number>;
  markAllRead?(): Promise<number>;
  // An agent marks a brief read once it has shown it; the user puts it back if they never saw it.
  markUnread(ids: string[]): Promise<number>;
  prune(retentionDays: number): Promise<number>;
  // Cheap existence check used by the scheduler to skip re-running a playbook whose
  // brief id already exists, without paying for a full row fetch.
  exists(id: string): Promise<boolean>;
  // Most recent brief of a kind (optionally scoped to a subject, case-insensitively)
  // — used by the forum-brief trigger to find the window's start cursor per scope.
  latestByKind(kind: BriefKind, subject?: string): Promise<Brief | null>;
}

interface BriefRow {
  id: string;
  kind: BriefKind;
  subject: string;
  title: string;
  body: string;
  created_at: string;
  read_at: string | null;
}

export class D1BriefStore implements BriefStore {
  constructor(
    private readonly db: D1Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async insert(input: BriefInput): Promise<Brief> {
    const createdAt = input.createdAt ?? this.now().toISOString();
    await this.db
      .prepare(
        `INSERT INTO briefs (id, kind, subject, title, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO NOTHING`,
      )
      .bind(input.id, input.kind, input.subject, input.title, input.body, createdAt)
      .run();
    bumpDataEpoch(this.db);
    const row = await this.db.prepare("SELECT * FROM briefs WHERE id = ?").bind(input.id).first<BriefRow>();
    if (!row) {
      throw new Error("Brief was not persisted.");
    }
    return parseBrief(row);
  }

  async list(query: BriefListQuery = {}): Promise<Brief[]> {
    const unreadOnly = query.unreadOnly ?? true;
    const limit = query.limit ?? 20;
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (unreadOnly) {
      conditions.push("read_at IS NULL");
    }
    if (query.kind) {
      conditions.push("kind = ?");
      values.push(query.kind);
    }
    if (query.subject) {
      conditions.push(`${NORMALIZED_SUBJECT_EXPR} = ?`);
      values.push(normalizeBriefSubject(query.subject));
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "";
    const columns = query.summaryOnly ? "id, kind, subject, title, '' AS body, created_at, read_at" : "*";
    const rows = await this.db
      .prepare(`SELECT ${columns} FROM briefs${where} ORDER BY created_at DESC LIMIT ?`)
      .bind(...values, limit)
      .all<BriefRow>();
    return rows.results.map(parseBrief);
  }

  async countUnread(): Promise<number> {
    const cache = canCacheAcrossRequests(this.db) ? getTenantCache(this.db) : null;
    if (cache?.unreadBriefs && cache.unreadBriefs.epoch === cache.dataEpoch) {
      return cache.unreadBriefs.count;
    }
    const startEpoch = cache ? cache.dataEpoch : 0;
    const row = await this.db.prepare("SELECT COUNT(*) AS n FROM briefs WHERE read_at IS NULL").first<{ n: number }>();
    const count = Number(row?.n ?? 0);
    if (cache && cache.dataEpoch === startEpoch) {
      cache.unreadBriefs = { epoch: startEpoch, count };
    }
    return count;
  }

  async markRead(ids: string[]): Promise<number> {
    if (ids.length === 0) {
      return 0;
    }
    const nowIso = this.now().toISOString();
    const placeholders = ids.map(() => "?").join(", ");
    const result = await this.db
      .prepare(`UPDATE briefs SET read_at = ? WHERE id IN (${placeholders}) AND read_at IS NULL`)
      .bind(nowIso, ...ids)
      .run();
    if (result.meta.changes > 0) bumpDataEpoch(this.db);
    return result.meta.changes;
  }

  async markAllRead(): Promise<number> {
    const nowIso = this.now().toISOString();
    const result = await this.db.prepare("UPDATE briefs SET read_at = ? WHERE read_at IS NULL").bind(nowIso).run();
    if (result.meta.changes > 0) bumpDataEpoch(this.db);
    return result.meta.changes;
  }

  async markUnread(ids: string[]): Promise<number> {
    if (ids.length === 0) {
      return 0;
    }
    const placeholders = ids.map(() => "?").join(", ");
    const result = await this.db
      .prepare(`UPDATE briefs SET read_at = NULL WHERE id IN (${placeholders}) AND read_at IS NOT NULL`)
      .bind(...ids)
      .run();
    if (result.meta.changes > 0) bumpDataEpoch(this.db);
    return result.meta.changes;
  }

  async prune(retentionDays: number): Promise<number> {
    const cutoff = new Date(this.now().getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
    const result = await this.db.prepare("DELETE FROM briefs WHERE created_at < ?").bind(cutoff).run();
    if (result.meta.changes > 0) bumpDataEpoch(this.db);
    return result.meta.changes;
  }

  async exists(id: string): Promise<boolean> {
    const row = await this.db.prepare("SELECT 1 FROM briefs WHERE id = ?").bind(id).first();
    return row !== null;
  }

  async latestByKind(kind: BriefKind, subject?: string): Promise<Brief | null> {
    if (subject === undefined) {
      const row = await this.db
        .prepare("SELECT * FROM briefs WHERE kind = ? ORDER BY created_at DESC LIMIT 1")
        .bind(kind)
        .first<BriefRow>();
      return row ? parseBrief(row) : null;
    }
    // Normalize case/whitespace/punctuation only, keeping offering qualifiers
    // (e.g. FIT2004_S1_2026 vs FIT2004_S2_2026 vs FIT2004) strictly distinct so
    // different offerings maintain independent cursors.
    const row = await this.db
      .prepare(
        `SELECT * FROM briefs WHERE kind = ? AND ${NORMALIZED_SUBJECT_EXPR} = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(kind, normalizeBriefSubject(subject))
      .first<BriefRow>();
    return row ? parseBrief(row) : null;
  }
}

const NORMALIZED_SUBJECT_EXPR = "REPLACE(REPLACE(REPLACE(LOWER(TRIM(subject)), ' ', ''), '-', ''), '_', '')";

function normalizeBriefSubject(subject: string): string {
  return subject.trim().toLowerCase().replace(/[\s_-]+/g, "");
}

function parseBrief(row: BriefRow): Brief {
  return {
    id: row.id,
    kind: row.kind,
    subject: row.subject,
    title: row.title,
    body: row.body,
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}
