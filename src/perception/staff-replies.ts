// Persistent storage for teaching-staff replies on forum threads (e.g. Ed answers and comments).
// Stored separately from items so thread bodies remain untouched and senses can serve full reply text.
import { bumpDataEpoch } from "../db-cache";

export interface StaffReply {
  at: string;
  body: string;
  author?: string | null;
  role?: string | null;
  endorsed?: boolean;
}

export interface StoredStaffReply {
  source: string;
  itemId: string;
  replyIndex: number;
  author: string | null;
  role: string | null;
  at: string;
  body: string;
  endorsed: boolean;
  firstSeenAt: string;
  fetchedAt: string;
}

interface StaffReplyRow {
  source: string;
  item_id: string;
  reply_index: number;
  author: string | null;
  role: string | null;
  at: string;
  body: string;
  endorsed: number;
  first_seen_at: string;
  fetched_at: string;
}

function isMissingStaffReplies(error: unknown): boolean {
  return error instanceof Error && /no such table: staff_replies/i.test(error.message);
}

function replyIdentity(at: string, body: string): string {
  return `${at}\u0000${body}`;
}

export function staffReplyKey(source: string, itemId: string): string {
  return `${source}:${itemId}`;
}

function parseRow(row: StaffReplyRow): StoredStaffReply {
  return {
    source: row.source,
    itemId: row.item_id,
    replyIndex: row.reply_index,
    author: row.author,
    role: row.role,
    at: row.at,
    body: row.body,
    endorsed: row.endorsed === 1,
    firstSeenAt: row.first_seen_at,
    fetchedAt: row.fetched_at,
  };
}

/**
 * Builds statements to replace stored staff replies for one thread while preserving `first_seen_at`
 * for replies that were already stored earlier. Returns empty when the table does not exist yet.
 */
export async function staffReplyWriteStatements(
  db: D1Database,
  source: string,
  itemId: string,
  replies: StaffReply[],
  fetchedAt: string,
): Promise<{ statements: D1PreparedStatement[]; added: number }> {
  let existingRows: Array<{ at: string; body: string; first_seen_at: string }> = [];
  try {
    const existing = await db
      .prepare("SELECT at, body, first_seen_at FROM staff_replies WHERE source = ? AND item_id = ? ORDER BY reply_index ASC")
      .bind(source, itemId)
      .all<{ at: string; body: string; first_seen_at: string }>();
    existingRows = existing.results;
  } catch (error) {
    if (isMissingStaffReplies(error)) return { statements: [], added: 0 };
    throw error;
  }

  const seenQueues = new Map<string, string[]>();
  for (const row of existingRows) {
    const key = replyIdentity(row.at, row.body);
    const list = seenQueues.get(key) ?? [];
    list.push(row.first_seen_at);
    seenQueues.set(key, list);
  }

  const ordered = [...replies].sort((a, b) => a.at.localeCompare(b.at));
  if (existingRows.length === 0 && ordered.length === 0) {
    return { statements: [], added: 0 };
  }
  const statements: D1PreparedStatement[] = [
    db.prepare("DELETE FROM staff_replies WHERE source = ? AND item_id = ?").bind(source, itemId),
  ];
  const insert = db.prepare(
    `INSERT INTO staff_replies (source, item_id, reply_index, author, role, at, body, endorsed, first_seen_at, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let added = 0;
  for (let index = 0; index < ordered.length; index += 1) {
    const reply = ordered[index]!;
    const queue = seenQueues.get(replyIdentity(reply.at, reply.body));
    const priorSeen = queue && queue.length > 0 ? queue.shift()! : null;
    if (!priorSeen) added += 1;
    statements.push(
      insert.bind(
        source,
        itemId,
        index,
        reply.author ?? null,
        reply.role ?? null,
        reply.at,
        reply.body,
        reply.endorsed ? 1 : 0,
        priorSeen ?? fetchedAt,
        fetchedAt,
      ),
    );
  }
  return { statements, added };
}

/** Persists a thread's staff replies immediately in one D1 batch. */
export async function saveStaffReplies(
  db: D1Database,
  source: string,
  itemId: string,
  replies: StaffReply[],
  fetchedAt: string,
): Promise<{ stored: number; added: number }> {
  const { statements, added } = await staffReplyWriteStatements(db, source, itemId, replies, fetchedAt);
  if (statements.length === 0) return { stored: 0, added: 0 };
  for (let offset = 0; offset < statements.length; offset += 100) {
    await db.batch(statements.slice(offset, offset + 100));
  }
  bumpDataEpoch(db);
  return { stored: replies.length, added };
}

/** Loads stored staff replies for a batch of items, keyed by `${source}:${itemId}`. */
export async function loadStaffReplies(
  db: D1Database,
  refs: Array<{ source: string; itemId: string }>,
): Promise<Map<string, StoredStaffReply[]>> {
  const out = new Map<string, StoredStaffReply[]>();
  const unique = [...new Map(refs.map((ref) => [staffReplyKey(ref.source, ref.itemId), ref])).values()];
  if (unique.length === 0) return out;
  try {
    for (let offset = 0; offset < unique.length; offset += 40) {
      const chunk = unique.slice(offset, offset + 40);
      const rows = await db
        .prepare(
          `SELECT source, item_id, reply_index, author, role, at, body, endorsed, first_seen_at, fetched_at
           FROM staff_replies
           WHERE ${chunk.map(() => "(source = ? AND item_id = ?)").join(" OR ")}
           ORDER BY source, item_id, reply_index ASC`,
        )
        .bind(...chunk.flatMap((ref) => [ref.source, ref.itemId]))
        .all<StaffReplyRow>();
      for (const row of rows.results) {
        const key = staffReplyKey(row.source, row.item_id);
        const list = out.get(key) ?? [];
        list.push(parseRow(row));
        out.set(key, list);
      }
    }
  } catch (error) {
    if (isMissingStaffReplies(error)) return out;
    throw error;
  }
  return out;
}

export interface RecentStaffReplyThread {
  source: string;
  itemId: string;
  kind: string;
  title: string;
  url: string | null;
  course: string | null;
  bucket: string | null;
  firstSeenAt: string;
  replies: StoredStaffReply[];
}

/** Loads threads that gained a newly stored staff reply after `sinceIso`, oldest first. */
export async function loadStaffRepliesSeenAfter(
  db: D1Database,
  sinceIso: string,
  limit = 100,
): Promise<RecentStaffReplyThread[]> {
  try {
    const rows = await db
      .prepare(
        `SELECT r.source, r.item_id, r.reply_index, r.author, r.role, r.at, r.body, r.endorsed, r.first_seen_at, r.fetched_at,
                i.kind, i.title, i.url, i.course, i.bucket
         FROM staff_replies r
         JOIN items i ON i.source = r.source AND i.item_id = r.item_id
         WHERE r.first_seen_at > ?
         ORDER BY r.first_seen_at ASC, r.reply_index ASC
         LIMIT ?`,
      )
      .bind(sinceIso, limit)
      .all<StaffReplyRow & { kind: string; title: string; url: string | null; course: string | null; bucket: string | null }>();
    const byKey = new Map<string, RecentStaffReplyThread>();
    for (const row of rows.results) {
      const key = staffReplyKey(row.source, row.item_id);
      const reply = parseRow(row);
      const existing = byKey.get(key);
      if (existing) {
        existing.replies.push(reply);
        if (reply.firstSeenAt > existing.firstSeenAt) existing.firstSeenAt = reply.firstSeenAt;
      } else {
        byKey.set(key, {
          source: row.source,
          itemId: row.item_id,
          kind: row.kind,
          title: row.title,
          url: row.url,
          course: row.course,
          bucket: row.bucket,
          firstSeenAt: reply.firstSeenAt,
          replies: [reply],
        });
      }
    }
    return [...byKey.values()];
  } catch (error) {
    if (isMissingStaffReplies(error)) return [];
    throw error;
  }
}
