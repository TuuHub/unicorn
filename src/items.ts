// Reads over the synced items for the panel: one unit's items by assignment, a search, and what
// is due. Only items.course/bucket/topic are read, which structural labelling
// (src/kernel/courses.ts) writes as items arrive.

import { ASSESSMENT_KINDS, extractCourseCodes, normalizeCourseCode, normalizeTerm } from "./kernel/courses";
import { CJK_OVERFLOW_MIN_LEN, ensureCjkBackfilled, extractCjkBigrams, hasCjkChars, hasCjkOverflowRows, isCjkCharCode, snippetOf } from "./kernel/item-fields";

/** Who said which assignment an item belongs to: the sync, or the student moving it. */
export type LabeledBy = "structure" | "triage" | "client";

/** An item without its raw payload; `snippet` is the first ~240 characters of its text. */
export interface ItemSummary {
  source: string; // plugin id: "campus-moodle" | "campus-ed" | "campus-ontrack"
  itemId: string;
  kind: string; // "course" | "assessment" | "thread" | "announcement" | …
  title: string;
  url: string | null;
  timestamp: string; // ISO; when it was created or posted
  dueAt: string | null;
  state: string | null; // submission or answer status
  grade?: string | null; // the mark with its range, when there is one
  course: string | null; // unit code, e.g. "FIT3175"
  bucket: string | null; // "course/<CODE>/<assignment-slug>" or "course/<CODE>/general"
  topic: string | null;
  labeledBy: LabeledBy | null;
  staff: boolean; // written by teaching staff
  snippet: string | null;
}

export interface CourseMatch {
  code: string;
  term: string | null;
  title: string;
  source: string;
  itemId: string;
  url: string | null;
}

export interface BucketGroup {
  bucket: string;
  label: string; // "Assignment 2", "General"
  dueAt: string | null; // the assessment's deadline
  state: string | null; // the assessment's submission state
  items: ItemSummary[]; // assessments first, then newest first
}

export interface CourseView {
  query: string;
  code: string | null; // null when nothing matched
  title: string | null;
  term: string | null;
  ambiguous: boolean; // several offerings matched; `matches` lists them
  matches?: CourseMatch[];
  sources: string[];
  buckets: BucketGroup[]; // open assignments by deadline, then general, then handed in
  unlabeled: ItemSummary[]; // items of the unit that belong to no assignment yet
}

export interface SearchItemsInput {
  query: string;
  kind?: string;
  course?: string;
  since?: string;
  limit: number;
}

export interface UpcomingInput {
  days: number;
  course?: string;
  includeOverdue: boolean;
  limit?: number;
  now?: Date;
}

export interface LabelItemInput {
  source: string;
  itemId: string;
  bucket: string;
  topic?: string;
}

export interface LabelItemsResult {
  updated: number;
  unknownItems: string[]; // "source:itemId"
  invalid: Array<{ source: string; itemId: string; bucket: string; reason: string }>;
}

const itemKey = (source: string, itemId: string) => `${source}:${itemId}`;

// Reads materialized summary columns directly off `items` (populated on every
// D1ItemStore write and backfilled in migration 0019), so no read needs
// json_each over `facets`. `body` is only projected for raw-SQL
// rows where `content_hash IS NULL` so large email/thread bodies stay off the
// wire on normal reads.
const ITEM_BASE_COLUMNS = `
  i.source, i.item_id, i.kind, i.title, i.url, i.timestamp,
  i.course, i.bucket, i.topic, i.labeled_by
`;

const GRADE_KINDS_SQL = [...ASSESSMENT_KINDS, "grade"].map((kind) => `'${kind}'`).join(", ");

const ITEM_GRADE_COLUMN = `
  IIF(
    i.kind IN (${GRADE_KINDS_SQL}),
    (SELECT f.data_json FROM facets f WHERE f.source = i.source AND f.item_id = i.item_id AND f.type = 'grade'),
    NULL
  ) AS grade_json
`;

const ITEM_EXTRA_COLUMNS = `
  i.due_at, i.state, i.is_staff, i.snippet,
  IIF(i.content_hash IS NULL, i.body, NULL) AS body,
  ${ITEM_GRADE_COLUMN}
`;

interface ItemSummaryRow {
  source: string;
  item_id: string;
  kind: string;
  title: string;
  url: string | null;
  timestamp: string;
  body?: string | null;
  course: string | null;
  bucket: string | null;
  topic: string | null;
  labeled_by: LabeledBy | null;
  due_at: string | null;
  state: string | number | null;
  grade_json?: string | null;
  is_staff?: number | boolean | null;
  snippet?: string | null;
}

const EMPTY_GRADE_MARKERS = new Set(["", "-", "–", "—"]);

/** Formats a stored `grade` facet JSON payload into a concise summary string (e.g. "87", "87.00 (0–100)"). */
export function parseGradeSummary(gradeJson: string | null | undefined): string | null {
  if (!gradeJson) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(gradeJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const data = parsed as Record<string, unknown>;
  const raw = data.grade ?? data.score;
  if (raw === null || raw === undefined) {
    return null;
  }
  const value = String(raw).trim();
  if (EMPTY_GRADE_MARKERS.has(value)) {
    return null;
  }
  const range = typeof data.range === "string" ? data.range.trim() : "";
  if (range && !/[/%()]/.test(value)) {
    return `${value} (${range})`;
  }
  return value;
}

function parseItemSummary(row: ItemSummaryRow): ItemSummary {
  return {
    source: row.source,
    itemId: row.item_id,
    kind: row.kind,
    title: row.title,
    url: row.url,
    timestamp: row.timestamp,
    dueAt: row.due_at,
    state: row.state === null || row.state === undefined ? null : String(row.state),
    grade: parseGradeSummary(row.grade_json),
    course: row.course,
    bucket: row.bucket,
    topic: row.topic,
    labeledBy: row.labeled_by,
    staff: Boolean(row.is_staff),
    snippet: row.snippet ?? snippetOf(row.body ?? null),
  };
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

const ASCII_PREFIX_TOKEN = /^[A-Za-z0-9]{2,}$/;
const SAFE_FTS_COURSE_CODE = /^[A-Z0-9]+$/;

// Wraps every whitespace-separated token in a quoted FTS5 string literal so
// operators (AND/OR/NOT/-/*), stray quotes, and CJK punctuation are always
// treated as literal text, never as query syntax — a raw FTS5 syntax error
// must never reach the caller. Pure ASCII alphanumeric tokens of length >= 2
// get a trailing prefix `*` backed by items_fts's prefix='2 3' index.
function encodeFtsToken(token: string): string | null {
  let hasCjk = false;
  for (let i = 0; i < token.length; i += 1) {
    if (isCjkCharCode(token.charCodeAt(i))) {
      hasCjk = true;
      break;
    }
  }
  if (!hasCjk) {
    return ASCII_PREFIX_TOKEN.test(token) ? `"${token}"*` : `"${token.replace(/"/g, '""')}"`;
  }
  // Mixed or pure CJK token: split into CJK runs (encoded as ordered bigram
  // FTS5 phrase queries against `cjk_text`) and non-CJK segments. A 1-char CJK
  // run cannot match a bigram, so return null to fall straight through to LIKE.
  const parts: string[] = [];
  let i = 0;
  while (i < token.length) {
    const cjk = isCjkCharCode(token.charCodeAt(i));
    const start = i;
    i += 1;
    while (i < token.length && isCjkCharCode(token.charCodeAt(i)) === cjk) {
      i += 1;
    }
    const seg = token.slice(start, i);
    if (cjk) {
      if (seg.length < 2) {
        return null;
      }
      const bigrams: string[] = [];
      for (let j = 0; j + 1 < seg.length; j += 1) {
        bigrams.push(seg.slice(j, j + 2));
      }
      parts.push(`cjk_text : "${bigrams.join(" ")}"`);
    } else if (seg.length > 0) {
      parts.push(ASCII_PREFIX_TOKEN.test(seg) ? `"${seg}"*` : `"${seg.replace(/"/g, '""')}"`);
    }
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

export function buildFtsQuery(raw: string): string | null {
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return null;
  }
  const encoded: string[] = [];
  for (const token of tokens) {
    const piece = encodeFtsToken(token);
    if (piece === null) {
      return null;
    }
    encoded.push(piece);
  }
  return encoded.join(" ");
}

function bucketLabel(bucket: string, assessmentTitle: string | null): string {
  const leaf = bucket.split("/").pop() ?? bucket;
  return leaf === "general" ? "General" : (assessmentTitle ?? titleCase(leaf));
}

function titleCase(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");
}

const BUCKET_LIMIT = 200;
const LIKE_CLAUSE = "i.title LIKE ? ESCAPE '\\' OR i.body LIKE ? ESCAPE '\\' OR COALESCE(i.topic, '') LIKE ? ESCAPE '\\'";

function isPriorityItem(item: ItemSummary): boolean {
  return item.kind === "grade" || item.dueAt !== null || item.staff || item.kind === "announcement";
}

/** Assessments, then staff posts, marks and dated items, then the rest; each newest first. */
function orderBucketItems(bucketItems: ItemSummary[]): ItemSummary[] {
  const assessments: ItemSummary[] = [];
  const otherPriority: ItemSummary[] = [];
  const regular: ItemSummary[] = [];
  for (const item of bucketItems) {
    if (ASSESSMENT_KINDS.has(item.kind)) {
      assessments.push(item);
    } else if (isPriorityItem(item)) {
      otherPriority.push(item);
    } else {
      regular.push(item);
    }
  }
  otherPriority.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  regular.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return [...assessments, ...otherPriority, ...regular];
}

// Groups already-labelled item summaries into BucketGroup[]: open assessment
// buckets first by dueAt (nulls last), then the general bucket, then the ones
// already handed in, most recent first. In week 10 a unit has a dozen marked
// quizzes behind it; they belong after what is still due, not before it.
const HANDED_IN_STATES = new Set(["submitted", "graded", "marked", "complete", "completed", "done", "pending_review", "passed", "excused", "exempt", "turned_in", "handed_in"]);
function groupBuckets(items: ItemSummary[]): BucketGroup[] {
  const byBucket = new Map<string, ItemSummary[]>();
  for (const item of items) {
    if (!item.bucket) {
      continue;
    }
    const list = byBucket.get(item.bucket) ?? [];
    list.push(item);
    byBucket.set(item.bucket, list);
  }
  const groups: BucketGroup[] = [];
  for (const [bucket, bucketItems] of byBucket) {
    const assessment = bucketItems.find((item) => ASSESSMENT_KINDS.has(item.kind)) ?? null;
    groups.push({
      bucket,
      label: bucketLabel(bucket, assessment?.title ?? null),
      dueAt: assessment?.dueAt ?? null,
      state: assessment?.state ?? null,
      items: orderBucketItems(bucketItems),
    });
  }
  const rank = (group: BucketGroup) =>
    group.bucket.endsWith("/general") ? 1 : group.state && HANDED_IN_STATES.has(group.state.toLowerCase()) ? 2 : 0;
  return groups.sort((a, b) => {
    if (rank(a) !== rank(b)) {
      return rank(a) - rank(b);
    }
    if (rank(a) === 2 && a.dueAt && b.dueAt && a.dueAt !== b.dueAt) {
      return b.dueAt.localeCompare(a.dueAt);
    }
    if (a.dueAt === b.dueAt) {
      return a.bucket.localeCompare(b.bucket);
    }
    if (a.dueAt === null) {
      return 1;
    }
    if (b.dueAt === null) {
      return -1;
    }
    return a.dueAt.localeCompare(b.dueAt);
  });
}

// --- course() resolver -------------------------------------------------------

interface CourseIdentityRow {
  source: string;
  item_id: string;
  title: string;
  url: string | null;
  code: string | null;
  term: string | null;
  status: string | null;
}

interface RelationRow {
  from_source: string;
  from_item_id: string;
  to_source: string;
  to_item_id: string;
}

interface CourseCandidate {
  source: string;
  itemId: string;
  title: string;
  url: string | null;
  term: string | null;
  status: string | null;
}

// Union-find over confirmed `same-course` relations: two course-identity
// items land in the same group when a relation links them, regardless of
// term — a confirmed relation always wins (resolver rung 1, ADR-0036).
// Candidates that share a normalized term are grouped too.
function groupByRelation(candidates: CourseCandidate[], relations: RelationRow[]): CourseCandidate[][] {
  const key = (source: string, itemId: string) => `${source}\u0000${itemId}`;
  const parent = new Map<string, string>();
  for (const candidate of candidates) {
    parent.set(key(candidate.source, candidate.itemId), key(candidate.source, candidate.itemId));
  }
  function find(node: string): string {
    let root = node;
    while (parent.get(root) !== root) {
      root = parent.get(root)!;
    }
    return root;
  }
  for (const relation of relations) {
    const from = key(relation.from_source, relation.from_item_id);
    const to = key(relation.to_source, relation.to_item_id);
    if (parent.has(from) && parent.has(to)) {
      parent.set(find(from), find(to));
    }
  }
  // ADR-0036 rung 2: same code and same term is one offering seen from two systems (Moodle
  // and Ed both list FIT2004 for S2 2026). Without this, every unit with two
  // sources stays ambiguous until an agent links them, and the unit page and
  // `course()` come back empty.
  const byTerm = new Map<string, string>();
  for (const candidate of candidates) {
    if (!candidate.term) continue;
    const node = key(candidate.source, candidate.itemId);
    const first = byTerm.get(candidate.term);
    if (first === undefined) byTerm.set(candidate.term, node);
    else parent.set(find(node), find(first));
  }
  const groups = new Map<string, CourseCandidate[]>();
  for (const candidate of candidates) {
    const root = find(key(candidate.source, candidate.itemId));
    const list = groups.get(root) ?? [];
    list.push(candidate);
    groups.set(root, list);
  }
  return [...groups.values()];
}

/** The unit a bucket belongs to, or null when the bucket is malformed or the unit is not the student's. */
function courseOfBucket(bucket: string, knownCodes: Set<string>): string | null {
  const match = bucket.match(/^course\/([^/]+)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/);
  return match && knownCodes.has(match[1]!) ? match[1]! : null;
}

export class ItemReader {
  constructor(private readonly db: D1Database) {}

  async course(codeQuery: string): Promise<CourseView> {
    const queryCode = normalizeCourseCode(codeQuery) ?? codeQuery.trim().toUpperCase();
    const [identityRows, relationRows] = await Promise.all([
      this.db
        .prepare(
          `SELECT i.source, i.item_id, i.title, i.url,
             json_extract(f.data_json, '$.code') AS code,
             json_extract(f.data_json, '$.term') AS term,
             json_extract(f.data_json, '$.status') AS status
           FROM items i
           JOIN facets f ON f.source = i.source AND f.item_id = i.item_id AND f.type = 'course-identity'
           WHERE i.archived_at IS NULL`,
        )
        .all<CourseIdentityRow>(),
      this.db.prepare(`SELECT from_source, from_item_id, to_source, to_item_id FROM relations WHERE type = 'same-course'`).all<RelationRow>(),
    ]);
    const identityResults = identityRows.results;

    const candidates: CourseCandidate[] = identityResults
      .filter((row) => extractCourseCodes(row.code ?? "").includes(queryCode))
      .map((row) => ({ source: row.source, itemId: row.item_id, title: row.title, url: row.url, term: normalizeTerm(row.term), status: row.status }));

    const empty: CourseView = { query: codeQuery, code: null, title: null, term: null, ambiguous: false, sources: [], buckets: [], unlabeled: [] };
    if (candidates.length === 0) {
      return empty;
    }

    const sources = [...new Set(candidates.map((candidate) => candidate.source))];

    const groups = groupByRelation(candidates, relationRows.results);
    let resolved: CourseCandidate[] | null = groups.length === 1 ? groups[0]! : null;
    if (!resolved) {
      const active = groups.filter((group) => group.some((candidate) => candidate.status === "active"));
      resolved = active.length === 1 ? active[0]! : null;
    }
    if (!resolved) {
      const allMatches: CourseMatch[] = candidates.map((candidate) => ({
        code: queryCode,
        term: candidate.term,
        title: candidate.title,
        source: candidate.source,
        itemId: candidate.itemId,
        url: candidate.url,
      }));
      return { query: codeQuery, code: queryCode, title: null, term: null, ambiguous: true, matches: allMatches, sources, buckets: [], unlabeled: [] };
    }

    const terms = new Set(resolved.map((candidate) => candidate.term).filter((term): term is string => term !== null));
    const term = terms.size === 1 ? [...terms][0]! : null;
    const title = resolved[0]!.title;
    // Dual-listed courses (e.g. "FIT1008/FIT2085") store items under their primary normalized code ("FIT1008"),
    // so include both the queried code and the resolved offering's primary code when fetching items.
    const itemCodes = new Set<string>([queryCode]);
    for (const row of identityResults) {
      if (resolved.some((c) => c.source === row.source && c.itemId === row.item_id)) {
        const primary = row.code ? normalizeCourseCode(row.code) : null;
        if (primary) itemCodes.add(primary);
      }
    }
    const codeList = [...itemCodes];
    const codePlaceholders = codeList.map(() => "?").join(", ");

    const [bucketRows, unlabeledRows] = await Promise.all([
      this.db
        .prepare(
          `WITH ranked AS (
             SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS},
               ROW_NUMBER() OVER (
                 PARTITION BY i.bucket
                 ORDER BY
                   CASE
                     WHEN i.kind IN ('assessment', 'assignment', 'quiz') THEN 0
                     WHEN i.kind = 'grade' OR i.due_at IS NOT NULL THEN 1
                     WHEN i.kind = 'announcement' OR i.is_staff != 0 THEN 2
                     ELSE 3
                   END,
                   i.timestamp DESC
               ) AS bucket_rn
             FROM items i
             WHERE i.archived_at IS NULL AND i.course IN (${codePlaceholders}) AND i.bucket IS NOT NULL
           )
           SELECT source, item_id, kind, title, url, timestamp, course, bucket, topic, labeled_by,
             due_at, state, is_staff, snippet, body, grade_json
           FROM ranked
           WHERE bucket_rn <= ${BUCKET_LIMIT}
           ORDER BY bucket, bucket_rn`,
        )
        .bind(...codeList)
        .all<ItemSummaryRow>(),
      this.db
        .prepare(
          `SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
           FROM items i
           WHERE i.archived_at IS NULL AND i.bucket IS NULL AND i.course IN (${codePlaceholders})
           ORDER BY i.timestamp DESC
           LIMIT 50`,
        )
        .bind(...codeList)
        .all<ItemSummaryRow>(),
    ]);

    return {
      query: codeQuery,
      code: queryCode,
      title,
      term,
      ambiguous: false,
      sources,
      buckets: groupBuckets(bucketRows.results.map(parseItemSummary)),
      unlabeled: unlabeledRows.results.map(parseItemSummary),
    };
  }

  async searchItems(input: SearchItemsInput): Promise<ItemSummary[]> {
    const conditions = ["i.archived_at IS NULL"];
    const values: unknown[] = [];
    if (input.kind) {
      conditions.push("i.kind = ?");
      values.push(input.kind);
    }
    if (input.since) {
      conditions.push("i.timestamp >= ?");
      values.push(input.since);
    }
    const courseCode = input.course ? (normalizeCourseCode(input.course) ?? input.course.trim().toUpperCase()) : null;
    if (courseCode) {
      conditions.push("i.course = ?");
      values.push(courseCode);
    }

    const like = `%${escapeLike(input.query)}%`;
    const baseFts = buildFtsQuery(input.query);
    if (baseFts) {
      const needsCjk = hasCjkChars(input.query);
      if (needsCjk) {
        await ensureCjkBackfilled(this.db);
      }
      const ftsMatch =
        courseCode && SAFE_FTS_COURSE_CODE.test(courseCode) ? `(${baseFts}) AND course : "${courseCode}"` : baseFts;
      try {
        const rows = await this.db
          .prepare(
            `WITH ranked AS (
               SELECT i.rowid, bm25(items_fts, 10.0, 1.0, 5.0, 3.0, 4.0) AS score
               FROM items_fts
               JOIN items i ON i.rowid = items_fts.rowid
               WHERE items_fts MATCH ? AND ${conditions.join(" AND ")}
               ORDER BY score
               LIMIT ?
             )
             SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
             FROM ranked
             JOIN items i ON i.rowid = ranked.rowid
             ORDER BY ranked.score`,
          )
          .bind(ftsMatch, ...values, input.limit)
          .all<ItemSummaryRow>();
        if (rows.results.length > 0) {
          const merged = rows.results.map(parseItemSummary);
          // For CJK queries, also merge bounded LIKE hits over rows whose cjk_text
          // hit the bigram cap or is still pending backfill (indexed via idx_items_cjk_overflow),
          // so matches past 2,000 CJK bigrams are never hidden by shorter FTS hits.
          if (needsCjk && merged.length < input.limit && (await hasCjkOverflowRows(this.db))) {
            const overflow = await this.db
              .prepare(
                `SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
                 FROM items i
                 WHERE (i.cjk_text IS NULL OR length(i.cjk_text) >= ${CJK_OVERFLOW_MIN_LEN})
                   AND (${LIKE_CLAUSE})
                   AND ${conditions.join(" AND ")}
                 ORDER BY i.timestamp DESC
                 LIMIT ?`,
              )
              .bind(like, like, like, ...values, input.limit)
              .all<ItemSummaryRow>();
            const seen = new Set(merged.map((item) => itemKey(item.source, item.itemId)));
            for (const row of overflow.results) {
              if (merged.length >= input.limit) break;
              const key = itemKey(row.source, row.item_id);
              if (seen.has(key)) continue;
              seen.add(key);
              merged.push(parseItemSummary(row));
            }
          }
          return merged;
        }
      } catch (error) {
        // A raw FTS5 syntax error must never surface to the caller — fall through
        // to the LIKE fallback below instead.
        console.error(JSON.stringify({ event: "search_items_fts_failed", message: error instanceof Error ? error.message : String(error) }));
      }
    }

    // LIKE fallback: also covers what FTS5's unicode61 tokenizer misses — it
    // merges a contiguous run of CJK characters into one token, so a
    // single/double-character CJK query (e.g. "作业") can MATCH nothing even
    // though the substring is right there in the title.
    const likeRows = await this.db
      .prepare(
        `SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
         FROM items i
         WHERE (${LIKE_CLAUSE}) AND ${conditions.join(" AND ")}
         ORDER BY i.timestamp DESC
         LIMIT ?`,
      )
      .bind(like, like, like, ...values, input.limit)
      .all<ItemSummaryRow>();
    return likeRows.results.map(parseItemSummary);
  }

  async upcoming(input: UpcomingInput): Promise<ItemSummary[]> {
    const normalizedCourse = input.course
      ? (normalizeCourseCode(input.course) ?? input.course.trim().toUpperCase())
      : null;
    // The window boundaries are computed from the caller's own clock, not
    // SQLite's julianday('now') (the real wall clock) — a fixed `now` makes
    // this deterministic and testable instead of racing the system clock.
    // A missed deadline stays visible for 90 days when includeOverdue is set.
    // Single-temporal items scan `idx_items_due_active` directly; the UNION ALL
    // arm scans `idx_items_multi_temporal` (empty for standard items) via CROSS
    // JOIN so items with multiple temporal facets (e.g. opensAt + dueAt) or raw
    // unmaterialized rows are never omitted.
    const now = input.now ?? new Date();
    const windowStart = input.includeOverdue ? new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000) : now;
    const windowEnd = new Date(now.getTime() + input.days * 24 * 60 * 60 * 1000);
    const limit = Math.max(1, Math.min(200, Math.trunc(input.limit ?? 200)));
    const courseFilter = normalizedCourse ? " AND i.course = bounds.course_code" : "";
    const boundsCte = normalizedCourse
      ? "WITH bounds(course_code, ws, we) AS (SELECT ?, ?, ?)"
      : "WITH bounds(ws, we) AS (SELECT ?, ?)";
    const bindValues = normalizedCourse
      ? [normalizedCourse, windowStart.toISOString(), windowEnd.toISOString()]
      : [windowStart.toISOString(), windowEnd.toISOString()];
    const rows = await this.db
      .prepare(
        `${boundsCte}
         SELECT * FROM (
           SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
           FROM bounds
           CROSS JOIN items i
           WHERE i.archived_at IS NULL
             AND i.due_at IS NOT NULL
             AND i.multi_temporal = 0
             AND i.content_hash IS NOT NULL
             AND i.due_at >= bounds.ws AND i.due_at <= bounds.we${courseFilter}
           UNION ALL
           SELECT ${ITEM_BASE_COLUMNS},
             IIF(
               strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))) IS NOT NULL,
               strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))),
               json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))
             ) AS due_at,
             i.state, i.is_staff, i.snippet,
             IIF(i.content_hash IS NULL, i.body, NULL) AS body,
             ${ITEM_GRADE_COLUMN}
           FROM items i
           CROSS JOIN facets f ON f.source = i.source AND f.item_id = i.item_id
           CROSS JOIN json_each(f.capabilities_json) b
           CROSS JOIN bounds
           WHERE i.archived_at IS NULL
             AND (i.multi_temporal = 1 OR i.content_hash IS NULL)${courseFilter}
             AND json_extract(b.value, '$.primitive') = 'temporal'
             AND julianday(json_extract(f.data_json, '$.' || json_extract(b.value, '$.field'))) BETWEEN julianday(bounds.ws) AND julianday(bounds.we)
         )
         ORDER BY due_at ASC
         LIMIT ${limit}`,
      )
      .bind(...bindValues)
      .all<ItemSummaryRow>();
    return rows.results.map(parseItemSummary);
  }

  async labelItems(inputs: LabelItemInput[], by: LabeledBy): Promise<LabelItemsResult> {
    if (inputs.length === 0) {
      return { updated: 0, unknownItems: [], invalid: [] };
    }
    const knownCodes = new Set(await this.listKnownCourseCodes());
    const keysJson = JSON.stringify(inputs.map((input) => ({ source: input.source, itemId: input.itemId })));
    const existing = await this.db
      .prepare(
        `WITH requested AS (
           SELECT json_extract(value, '$.source') AS source, json_extract(value, '$.itemId') AS item_id
           FROM json_each(?)
         )
         SELECT i.source, i.item_id, i.title, i.body, i.topic, i.cjk_text
         FROM requested r
         JOIN items i ON i.source = r.source AND i.item_id = r.item_id`,
      )
      .bind(keysJson)
      .all<{
        source: string;
        item_id: string;
        title?: string | null;
        body?: string | null;
        topic?: string | null;
        cjk_text?: string | null;
      }>();
    const existingByKey = new Map(existing.results.map((row) => [`${row.source}\u0000${row.item_id}`, row]));

    const valid: Array<{
      source: string;
      itemId: string;
      course: string;
      bucket: string;
      topic: string | null;
      nextCjk?: string;
    }> = [];
    const unknownItems: string[] = [];
    const invalid: LabelItemsResult["invalid"] = [];

    for (const input of inputs) {
      const existingRow = existingByKey.get(`${input.source}\u0000${input.itemId}`);
      if (!existingRow) {
        unknownItems.push(`${input.source}:${input.itemId}`);
        continue;
      }
      const course = courseOfBucket(input.bucket, knownCodes);
      if (!course) {
        invalid.push({ source: input.source, itemId: input.itemId, bucket: input.bucket, reason: "Not an assignment of one of your units." });
        continue;
      }
      const nextTopic = input.topic ?? null;
      let nextCjk: string | undefined;
      if (existingRow.title !== undefined) {
        const computed = extractCjkBigrams(existingRow.title, existingRow.body, nextTopic) ?? "";
        if (computed !== existingRow.cjk_text) {
          nextCjk = computed;
        }
      }
      valid.push({ source: input.source, itemId: input.itemId, course, bucket: input.bucket, topic: nextTopic, nextCjk });
    }

    if (valid.length > 0) {
      await this.db.batch(
        valid.map((item) =>
          item.nextCjk !== undefined
            ? this.db
                .prepare("UPDATE items SET course = ?, bucket = ?, topic = ?, labeled_by = ?, cjk_text = ? WHERE source = ? AND item_id = ?")
                .bind(item.course, item.bucket, item.topic, by, item.nextCjk, item.source, item.itemId)
            : this.db
                .prepare("UPDATE items SET course = ?, bucket = ?, topic = ?, labeled_by = ? WHERE source = ? AND item_id = ?")
                .bind(item.course, item.bucket, item.topic, by, item.source, item.itemId),
        ),
      );
    }
    return { updated: valid.length, unknownItems, invalid };
  }

  private async listKnownCourseCodes(): Promise<string[]> {
    const rows = await this.db.prepare(`SELECT DISTINCT json_extract(data_json, '$.code') AS code FROM facets WHERE type = 'course-identity'`).all<{ code: string | null }>();
    const codes = new Set<string>();
    for (const row of rows.results) {
      const code = row.code ? normalizeCourseCode(row.code) : null;
      if (code) {
        codes.add(code);
      }
    }
    return [...codes].sort();
  }
}
