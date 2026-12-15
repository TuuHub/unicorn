// Door v2 (ADR-0035/0036) read/write queries. Everything here reads the
// items.course/bucket/topic/labeled_by columns structural labelling
// (src/kernel/courses.ts) already writes at ingest time — no course-membership
// join gymnastics like the pre-ADR-0036 admin repository still does.

import { buildCrossLingualFtsQueries } from "../cross-lingual";
import { bumpDataEpoch, canCacheAcrossRequests, getTenantCache } from "../db-cache";
import { ASSESSMENT_KINDS, bucketSlug, extractCourseCodes, normalizeCourseCode, normalizeTerm, parseTerm } from "../kernel/courses";
import { CJK_OVERFLOW_MIN_LEN, ensureCjkBackfilled, extractCjkBigrams, hasCjkChars, hasCjkOverflowRows, isCjkCharCode, snippetOf } from "../kernel/item-fields";
import { STAFF_ROLES } from "../kernel/staff-roles";
import { detectCourses } from "../memory";
import { loadStaffReplies, staffReplyKey } from "../perception/staff-replies";
import type {
  AssessmentStaffChange,
  Bucket,
  BucketGroup,
  ChangeEvent,
  ChangesPage,
  CourseMatch,
  CourseView,
  ItemSummary,
  Judged,
  LabeledBy,
  LifeView,
  Plan,
  StaffReplySummary,
} from "./door-contracts";
import { LIFE_BUCKETS } from "./door-contracts";

// door-contracts defines Plan but not this alias — kept local so the fixed
// contract module needs no edit for it.
export type PlanKind = Plan["kind"];

export interface ChangesSinceInput {
  cursor?: string;
  limit: number;
  course?: string;
  types?: string[];
  since?: string;
}

export interface BucketListOptions {
  detail?: "summary" | "full";
  limitPerBucket?: number;
}

export interface SearchItemsInput {
  query: string;
  anyOf?: string[];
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
  // The caller's clock (deps.now() in door.ts). Defaults to the real wall
  // clock so existing callers/tests that don't care about determinism keep
  // working, but production and tests that need a fixed "now" always pass it.
  now?: Date;
  // Optional explicit end-of-window timestamp (e.g. end of the Nth local day).
  until?: Date;
  // When true, also returns up to 8 recent unlinked staff notices (dueAt === null)
  // in the same query so upcoming() stays a single blocking DB read.
  includeNotices?: boolean;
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

export interface RepoSourceStatus {
  id: string;
  label: string;
  lastSyncAt: string | null;
  lastOkAt?: string | null;
  failingSince?: string | null;
  lastError: string | null;
  items: number;
}

export interface SavePlanOptions {
  ifAbsent?: boolean;
}

export interface SavePlanResult extends Plan {
  created?: boolean;
}

export interface DoorRepository {
  changesSince(input: ChangesSinceInput): Promise<ChangesPage>;
  course(code: string, options?: BucketListOptions): Promise<CourseView>;
  life(options?: BucketListOptions): Promise<LifeView>;
  searchItems(input: SearchItemsInput): Promise<ItemSummary[]>;
  upcoming(input: UpcomingInput): Promise<ItemSummary[]>;
  getPlan(kind: PlanKind, subject: string): Promise<Plan | null>;
  savePlan(kind: PlanKind, subject: string, content: string, options?: SavePlanOptions): Promise<SavePlanResult>;
  compareAndSwapPlan?(kind: PlanKind, subject: string, expectedUpdatedAt: string, content: string): Promise<Plan | null>;
  plannedSubjects(kind: PlanKind, subjects: string[]): Promise<Set<string>>;
  labelItems(inputs: LabelItemInput[], by: LabeledBy): Promise<LabelItemsResult>;
  listKnownCourseCodes(): Promise<string[]>;
  unlabeledItems(limit: number): Promise<ItemSummary[]>;
  sourceStatus(): Promise<{ sources: RepoSourceStatus[]; latestCursor: string; lastCycleAt: string | null }>;
  /** Sources whose latest sync failed, without scanning the full items/changes tables. */
  failingSources?(): Promise<RepoSourceStatus[]>;
  /** Distinct active sources that have items for a given unit code. */
  courseSources?(course: string): Promise<string[]>;
  /** The opening of each item's body (whitespace collapsed, at most `maxChars`) and whether staff wrote it. */
  itemTexts?(refs: Array<{ source: string; itemId: string }>, maxChars: number): Promise<Map<string, ItemText>>;
}

export interface ItemText {
  text: string;
  staff: boolean;
}

export function itemKey(source: string, itemId: string): string {
  return `${source}:${itemId}`;
}

// --- shared item-summary projection -----------------------------------------

// Reads materialized summary columns directly off `items` (populated on every
// D1ItemStore write and backfilled in migration 0019) — zero correlated
// json_each subqueries over `facets`. `body` is only projected for raw-SQL
// rows where `content_hash IS NULL` so large email/thread bodies stay off the
// wire on normal reads.
const ITEM_BASE_COLUMNS = `
  i.source, i.item_id, i.kind, i.title, i.url, i.timestamp,
  i.course, i.bucket, i.topic, i.labeled_by
`;

const GRADE_KINDS_SQL = [...ASSESSMENT_KINDS, "task", "grade"].map((kind) => `'${kind}'`).join(", ");

function isWorkItemKind(kind: string): boolean {
  return ASSESSMENT_KINDS.has(kind) || kind === "task";
}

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
  author_role?: string | null;
  pin_status?: string | null;
  thread_type?: string | null;
  bucket_total?: number | null;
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

function isStaffRow(row: Pick<ItemSummaryRow, "is_staff" | "author_role" | "pin_status" | "thread_type">): boolean {
  if (row.is_staff !== undefined && row.is_staff !== null) {
    return Boolean(row.is_staff);
  }
  const role = row.author_role?.toLowerCase();
  return (role !== undefined && STAFF_ROLES.has(role)) || row.thread_type === "announcement" || row.pin_status === "pinned";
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
    unlabeled: row.bucket === null,
    staff: isStaffRow(row),
    snippet: row.snippet !== undefined && row.snippet !== null ? row.snippet : snippetOf(row.body ?? null),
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

export function buildFtsOrQuery(terms: string[]): string | null {
  const clauses: string[] = [];
  for (const term of terms) {
    if (!term.trim()) {
      continue;
    }
    const built = buildFtsQuery(term);
    if (built === null) {
      return null;
    }
    clauses.push(built.includes(" ") ? `(${built})` : built);
  }
  if (clauses.length === 0) {
    return null;
  }
  return clauses.length === 1 ? clauses[0]! : `(${clauses.join(" OR ")})`;
}

function bucketLabel(bucket: string, assessmentTitle: string | null): string {
  const leaf = bucket.split("/").pop() ?? bucket;
  if (bucket.startsWith("life/")) {
    return { events: "Events", admin: "Admin", other: "Other" }[leaf] ?? titleCase(leaf);
  }
  if (leaf === "general") {
    return "General";
  }
  return assessmentTitle ?? titleCase(leaf);
}

function titleCase(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");
}

const DEFAULT_SUMMARY_BUCKET_LIMIT = 12;
const HANDED_IN_SUMMARY_BUCKET_LIMIT = 3;
const DEFAULT_FULL_BUCKET_LIMIT = 200;
const NOISY_BUCKET_STUDENT_THRESHOLD = 5;
const NOISY_BUCKET_SNIPPET_KEEP = 3;

function resolveBucketLimits(options?: BucketListOptions, defaultSummaryLimit = DEFAULT_SUMMARY_BUCKET_LIMIT): { detail: "summary" | "full"; limit: number } {
  const detail = options?.detail ?? "summary";
  const limit = Math.max(
    1,
    Math.min(
      DEFAULT_FULL_BUCKET_LIMIT,
      Math.trunc(options?.limitPerBucket ?? (detail === "full" ? DEFAULT_FULL_BUCKET_LIMIT : defaultSummaryLimit)),
    ),
  );
  return { detail, limit };
}

function isCorePriorityItem(item: ItemSummary): boolean {
  return isWorkItemKind(item.kind) || item.kind === "grade" || item.dueAt !== null;
}

function isPriorityItem(item: ItemSummary): boolean {
  return isCorePriorityItem(item) || item.staff || item.kind === "announcement";
}

function orderBucketItems(bucketItems: ItemSummary[]): ItemSummary[] {
  const assessments: ItemSummary[] = [];
  const otherPriority: ItemSummary[] = [];
  const regular: ItemSummary[] = [];
  for (const item of bucketItems) {
    if (isWorkItemKind(item.kind)) {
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

function applyBucketBounds(
  ordered: ItemSummary[],
  options?: BucketListOptions,
  sqlBucketTotal?: number,
  handedIn = false,
): { items: ItemSummary[]; omittedCount: number } {
  const defaultSummary = handedIn ? HANDED_IN_SUMMARY_BUCKET_LIMIT : DEFAULT_SUMMARY_BUCKET_LIMIT;
  const { detail, limit } = resolveBucketLimits(options, defaultSummary);
  const totalInBucket = Math.max(ordered.length, sqlBucketTotal ?? 0);

  if (detail === "full") {
    const items = ordered.length <= limit ? ordered : ordered.slice(0, limit);
    return { items, omittedCount: Math.max(0, totalInBucket - items.length) };
  }
  const corePriority: ItemSummary[] = [];
  const staffPriority: ItemSummary[] = [];
  const other: ItemSummary[] = [];
  for (const item of ordered) {
    if (isCorePriorityItem(item)) {
      corePriority.push(item);
    } else if (isPriorityItem(item)) {
      staffPriority.push(item);
    } else {
      other.push(item);
    }
  }
  const maxStaff = Math.max(0, limit - corePriority.length);
  const keptStaff = staffPriority.slice(0, maxStaff);
  const maxOther = Math.max(0, limit - corePriority.length - keptStaff.length);
  const keptOtherRaw = other.slice(0, maxOther);
  const totalOther = Math.max(other.length, totalInBucket - corePriority.length - staffPriority.length);
  // Small buckets (<=5 non-priority items) stay completely untouched. In noisy
  // buckets, keep full snippets on all priority items (assessments, staff,
  // announcements, dated items) plus the 3 newest student items.
  const keptOther =
    totalOther > NOISY_BUCKET_STUDENT_THRESHOLD
      ? keptOtherRaw.map((item, idx) => (idx < NOISY_BUCKET_SNIPPET_KEEP ? item : { ...item, snippet: null }))
      : keptOtherRaw;

  const items = [...corePriority, ...keptStaff, ...keptOther];
  return { items, omittedCount: Math.max(0, totalInBucket - items.length) };
}

// Groups already-labelled item summaries into BucketGroup[]: open assessment
// buckets first by dueAt (nulls last), then the general bucket, then the ones
// already handed in, most recent first. In week 10 a unit has a dozen marked
// quizzes behind it; they belong after what is still due, not before it.
const HANDED_IN_STATES = new Set([
  "submitted",
  "graded",
  "marked",
  "complete",
  "completed",
  "done",
  "pending_review",
  "passed",
  "excused",
  "exempt",
  "turned_in",
  "handed_in",
  "fail",
  "time_exceeded",
  "feedback_exceeded",
  "assess_in_portfolio",
]);
function groupBuckets(
  items: ItemSummary[],
  options?: BucketListOptions,
  bucketTotals?: Map<string, number>,
): BucketGroup[] {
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
    const assessment = bucketItems.find((item) => isWorkItemKind(item.kind)) ?? null;
    const state = assessment?.state ?? null;
    const handedIn = Boolean(state && HANDED_IN_STATES.has(state.toLowerCase()));
    const ordered = orderBucketItems(bucketItems);
    const bounded = applyBucketBounds(ordered, options, bucketTotals?.get(bucket), handedIn);
    groups.push({
      bucket,
      label: bucketLabel(bucket, assessment?.title ?? null),
      dueAt: assessment?.dueAt ?? null,
      state,
      items: bounded.items,
      ...(bounded.omittedCount > 0 ? { omittedCount: bounded.omittedCount } : {}),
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

const LIFE_BUCKET_SET = new Set<string>(LIFE_BUCKETS);

// `course/<CODE>/<slug>` (known code) | `course/<CODE>/general` | one of the
// three life buckets. Returns the course the bucket implies (null for life),
// or null when the shape or code is invalid — the caller reports, never throws.
function parseBucketShape(bucket: string, knownCodes: Set<string>): { course: string | null } | null {
  if (LIFE_BUCKET_SET.has(bucket)) {
    return { course: null };
  }
  const match = bucket.match(/^course\/([^/]+)\/([^/]+)$/);
  if (!match) {
    return null;
  }
  const [, code, leaf] = match as [string, string, string];
  if (!knownCodes.has(code)) {
    return null;
  }
  if (leaf === "general") {
    return { course: code };
  }
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(leaf) ? { course: code } : null;
}

interface ChangeRow {
  seq: number;
  type: string;
  source: string;
  item_id: string;
  kind: string;
  title: string;
  url: string | null;
  field: string | null;
  before_json: string | null;
  after_json: string | null;
  topic: string | null;
  created_at: string;
  course: string | null;
  bucket: string | null;
  due_at?: string | null;
  state?: string | null;
  snippet?: string | null;
  posted_at?: string | null;
  is_staff?: number | boolean | null;
  item_title?: string | null;
}

// Kinds whose timestamp is when someone wrote them (an assessment's is its deadline).
const POSTED_KINDS = new Set(["thread", "announcement", "email", "message", "post", "notice"]);

function parseChangeEvent(row: ChangeRow): ChangeEvent {
  return {
    cursor: String(row.seq),
    type: row.type as ChangeEvent["type"],
    at: row.created_at,
    source: row.source,
    itemId: row.item_id,
    kind: row.kind,
    title: row.title,
    url: row.url,
    course: row.course,
    bucket: row.bucket as Bucket | null,
    topic: row.topic,
    field: row.field,
    before: row.before_json ? JSON.parse(row.before_json) : null,
    after: row.after_json ? JSON.parse(row.after_json) : null,
    ...(row.due_at ? { dueAt: row.due_at, ...(row.state ? { state: row.state } : {}) } : {}),
    ...(row.type === "notice.posted" && row.snippet ? { snippet: row.snippet } : {}),
    ...(row.posted_at && POSTED_KINDS.has(row.kind) && row.posted_at.slice(0, 10) !== row.created_at.slice(0, 10) ? { postedAt: row.posted_at } : {}),
  };
}

interface StoredCycleSource {
  plugin: string;
  lastSyncAt: string;
  lastOkAt?: string | null;
  failingSince?: string | null;
  lastError: string | null;
}

interface StoredCycle {
  at?: string;
  sources?: StoredCycleSource[];
}

const SOURCE_LABELS: Record<string, string> = {
  "campus-moodle": "Moodle",
  "campus-ed": "Ed",
  "campus-canvas": "Canvas",
  "campus-ontrack": "OnTrack",
  gmail: "Gmail",
};

function sourceLabel(id: string): string {
  return SOURCE_LABELS[id] ?? titleCase(id.replace(/^campus-/, ""));
}

function canonicalCourseScope(raw: string): string {
  const upper = raw.trim().toUpperCase();
  const baseCode = normalizeCourseCode(upper);
  if (baseCode) {
    const compact = upper.replace(/[\s_-]+/g, "");
    if (compact === baseCode) return baseCode;
    const suffix = upper.replace(/^[A-Z]{2,5}[\s_-]?\d{3,5}[A-Z]?/, "").replace(/^[\s_-]+/, "");
    if (suffix) return `${baseCode}_${suffix.replace(/[\s_-]+/g, "_")}`;
  }
  return upper.replace(/[\s_-]+/g, "_");
}

interface ParsedCourseFilter {
  baseCode: string;
  canonicalScope: string;
  rawUpper: string;
  offeringQualifier: string | null;
  offeringTerm: string | null;
}

function parseCourseFilter(raw: string): ParsedCourseFilter {
  const rawUpper = raw.trim().toUpperCase();
  const normalized = normalizeCourseCode(rawUpper);
  const baseCode = normalized ?? rawUpper;
  const canonicalScope = canonicalCourseScope(rawUpper);
  const compact = rawUpper.replace(/[\s_-]+/g, "");
  const suffix =
    normalized && compact !== baseCode
      ? rawUpper.replace(/^[A-Z]{2,5}[\s_-]?\d{3,5}[A-Z]?/, "").replace(/^[\s_-]+/, "")
      : "";
  const offeringQualifier = suffix ? normalizeTerm(suffix) : null;
  // Parse the term strictly from the code-stripped suffix so a separated unit code like
  // "FIT 2004 S2 2026" never mistakes the unit number "2004" for the offering year.
  const offeringTerm = suffix ? parseTerm(suffix) : null;
  return { baseCode, canonicalScope, rawUpper, offeringQualifier, offeringTerm };
}

interface OfferingIdentityRow {
  source: string;
  item_id: string;
  title: string;
  code: string | null;
  term: string | null;
}

function alnumTokens(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw.toUpperCase().match(/[A-Z0-9]+/g) ?? [];
}

function extraQualifierTokens(offeringQualifier: string): string[] {
  const stripped = offeringQualifier
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\b(?:S|T|SEM|SEMESTER|TRI|TRIMESTER)\s*\d\b/g, " ")
    .replace(/\b20\d{2}\b/g, " ")
    .trim();
  return stripped ? stripped.split(/\s+/).filter(Boolean) : [];
}

function courseCodeSuffix(raw: string | null | undefined): string {
  if (!raw) return "";
  const upper = raw.trim().toUpperCase();
  const baseCode = normalizeCourseCode(upper);
  if (!baseCode) return "";
  const compact = upper.replace(/[\s_-]+/g, "");
  if (compact === baseCode) return "";
  return upper.replace(/^[A-Z]{2,5}[\s_-]?\d{3,5}[A-Z]?/, "").replace(/^[\s_-]+/, "");
}

function stripCourseCode(raw: string | null | undefined, baseCode: string): string {
  if (!raw) return "";
  const upper = raw.trim().toUpperCase();
  const parts = /^([A-Z]{2,5})(\d{3,5}[A-Z]?)$/.exec(baseCode);
  if (parts) {
    return upper.replace(new RegExp(`(?:^|[^A-Z0-9])${parts[1]}[\\s_-]?${parts[2]}(?=$|[^A-Z0-9])`, "g"), " ").trim();
  }
  return upper;
}

function matchesOfferingRow(row: OfferingIdentityRow, filter: ParsedCourseFilter): boolean {
  const rowBaseCode = (row.code && (normalizeCourseCode(row.code) ?? row.code.trim().toUpperCase())) || normalizeCourseCode(row.title) || "";
  if (rowBaseCode !== filter.baseCode) return false;
  if (!filter.offeringQualifier) return true;
  const structuredSuffix = courseCodeSuffix(row.code);
  const structuredTokens = new Set([
    ...alnumTokens(structuredSuffix),
    ...alnumTokens(row.term),
  ]);
  const rowStructuredExtraTokens = extraQualifierTokens(`${structuredSuffix} ${row.term ?? ""}`);
  // When row.code / row.term already declares explicit qualifier tokens (e.g. CLAYTON / MALAYSIA),
  // match ONLY against structured code+term tokens so a shared course title mentioning sibling
  // campuses cannot leak across offerings; fall back to title tokens only when structured fields
  // have no extra qualifier tokens of their own (punctuation like "," is ignored).
  const haystackTokens =
    rowStructuredExtraTokens.length > 0
      ? structuredTokens
      : new Set([...structuredTokens, ...alnumTokens(row.title)]);
  if (filter.offeringTerm) {
    const rowTerm =
      parseTerm(stripCourseCode(row.term, filter.baseCode)) ??
      parseTerm(courseCodeSuffix(row.code)) ??
      parseTerm(stripCourseCode(row.title, filter.baseCode));
    if (rowTerm !== filter.offeringTerm) return false;
    const extra = extraQualifierTokens(filter.offeringQualifier);
    return extra.every((token) => haystackTokens.has(token));
  }
  if (row.code && canonicalCourseScope(row.code) === filter.canonicalScope) return true;
  if (normalizeTerm(row.term) === filter.offeringQualifier) return true;
  const qualTokens = alnumTokens(filter.offeringQualifier);
  return qualTokens.length > 0 && qualTokens.every((token) => haystackTokens.has(token));
}


// --- judgments (ADR-0067) ----------------------------------------------------

const JUDGED_KINDS = new Set(["thread", "announcement"]);
const NOT_AN_ASSESSMENT = new Set(["none", "blocked", "n/a"]);
/** Below this a judged assessment link is shown as uncertain (ADR-0067, the 0.7 gate). */
export const JUDGED_LINK_THRESHOLD = 0.7;
/** The course view lists judged changes at or above this probability. */
export const JUDGED_CHANGE_THRESHOLD = 0.5;
const JUDGED_CHANGE_DAYS = 30;
/** Max characters of each staff reply shown in door results. */
export const STAFF_REPLY_MAX_CHARS = 600;
/** Max staff replies attached per thread to keep door responses compact. */
export const MAX_STAFF_REPLIES_PER_THREAD = 3;
/** Max judged staff requirement changes attached per assessment. */
export const MAX_STAFF_CHANGES_PER_ASSESSMENT = 3;
/** Max characters of each compact overriding staff change attached to an assessment. */
export const STAFF_CHANGE_MAX_CHARS = 320;

interface AnnotationRow {
  source: string;
  item_id: string;
  question: string;
  answer: string;
  probability: number | null;
  judge: string;
  model: string;
  observed_at?: string | null;
}

function judgedFrom(rows: AnnotationRow[]): Judged | undefined {
  const judged: Judged = {};
  for (const row of rows) {
    const probability = Number(row.probability ?? 0);
    const judge = row.judge === "student" ? "student" : row.model;
    if (row.question === "assessment" && !NOT_AN_ASSESSMENT.has(row.answer)) {
      judged.assessment = { title: row.answer, probability, uncertain: judge !== "student" && probability < JUDGED_LINK_THRESHOLD, judge };
    } else if (row.question === "requirement_change" && (row.answer === "changed" || row.answer === "clarification")) {
      judged.change = { answer: row.answer, probability, judge };
    }
  }
  return judged.assessment || judged.change ? judged : undefined;
}

/** A database that has not applied migration 0026 yet has no judgments; any other error surfaces. */
function isMissingAnnotations(error: unknown): boolean {
  return error instanceof Error && /no such table: annotations/i.test(error.message);
}

/** A database that has not applied migration 0028 yet has no stored staff replies. */
function isMissingStaffReplies(error: unknown): boolean {
  return error instanceof Error && /no such table: staff_replies/i.test(error.message);
}

function clipReplyText(raw: string, maxChars = STAFF_REPLY_MAX_CHARS): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  let cut = maxChars - 1;
  if (cut > 0 && cut < clean.length) {
    const prev = clean.charCodeAt(cut - 1);
    const next = clean.charCodeAt(cut);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      cut -= 1;
    }
  }
  return `${clean.slice(0, cut).trimEnd()}…`;
}

async function attachJudgmentsInternal(
  db: D1Database,
  targets: Array<{ source: string; itemId: string; kind: string; judged?: Judged }>,
): Promise<Map<string, string>> {
  const observedByKey = new Map<string, string>();
  const wanted = targets.filter((target) => JUDGED_KINDS.has(target.kind));
  if (wanted.length === 0) return observedByKey;
  const keys = [...new Map(wanted.map((target) => [itemKey(target.source, target.itemId), target])).values()];
  const byKey = new Map<string, AnnotationRow[]>();
  try {
    for (let offset = 0; offset < keys.length; offset += 40) {
      const chunk = keys.slice(offset, offset + 40);
      const rows = await db
        .prepare(
          `SELECT source, item_id, question, answer, probability, judge, model, observed_at FROM annotations
           WHERE question IN ('assessment', 'requirement_change')
             AND (${chunk.map(() => "(source = ? AND item_id = ?)").join(" OR ")})`,
        )
        .bind(...chunk.flatMap((key) => [key.source, key.itemId]))
        .all<AnnotationRow>();
      for (const row of rows.results) {
        const key = itemKey(row.source, row.item_id);
        byKey.set(key, [...(byKey.get(key) ?? []), row]);
        if (row.question === "requirement_change" && row.observed_at) {
          observedByKey.set(key, row.observed_at);
        }
      }
    }
  } catch (error) {
    if (isMissingAnnotations(error)) return observedByKey;
    throw error;
  }
  for (const target of wanted) {
    const judged = judgedFrom(byKey.get(itemKey(target.source, target.itemId)) ?? []);
    if (judged) target.judged = judged;
  }
  return observedByKey;
}

/** Sets `judged` on each thread or announcement that has an annotation. One query per 40 items. */
export async function attachJudgments(db: D1Database, targets: Array<{ source: string; itemId: string; kind: string; judged?: Judged }>): Promise<void> {
  await attachJudgmentsInternal(db, targets);
}

interface StaffReplyTarget {
  source: string;
  itemId: string;
  kind: string;
  staff?: boolean;
  type?: string;
  judged?: Judged;
  staffReplies?: StaffReplySummary[];
  staffRepliesOmitted?: number;
  staffRepliesShownElsewhere?: boolean;
}

interface DoorContextTarget extends StaffReplyTarget {
  title: string;
  course: string | null;
  bucket: Bucket | null;
  snippet?: string | null;
  staffChanges?: AssessmentStaffChange[];
  staffChangesOmitted?: number;
}

function hasConfidentJudgedChange(judged: Judged | undefined): boolean {
  const change = judged?.change;
  return Boolean(change && change.answer === "changed" && (change.judge === "student" || change.probability >= JUDGED_CHANGE_THRESHOLD));
}

/**
 * Attaches stored teaching-staff replies (newest relevant first, truncated to STAFF_REPLY_MAX_CHARS)
 * to threads and announcements. Marks the reply that perception judged as a requirement change when
 * it can be identified (a student-opened thread whose reply matches `annotations.observed_at`, or its
 * sole staff reply).
 */
export async function attachStaffReplies(
  db: D1Database,
  targets: StaffReplyTarget[],
  options: {
    observedByKey?: Map<string, string>;
    staffKeys?: Set<string>;
    onlyJudgedChanges?: boolean;
    dedupeAcrossTargets?: boolean;
  } = {},
): Promise<void> {
  const wanted = targets.filter(
    (target) => JUDGED_KINDS.has(target.kind) && (!options.onlyJudgedChanges || hasConfidentJudgedChange(target.judged)),
  );
  if (wanted.length === 0) return;
  const repliesByKey = await loadStaffReplies(
    db,
    wanted.map((target) => ({ source: target.source, itemId: target.itemId })),
  );
  if (repliesByKey.size === 0) return;

  const emittedReplyKeys = new Set<string>();
  for (const target of wanted) {
    const key = staffReplyKey(target.source, target.itemId);
    const raw = (repliesByKey.get(key) ?? []).filter((reply) => reply.body.trim().length > 0);
    if (raw.length === 0) continue;
    if (options.dedupeAcrossTargets && emittedReplyKeys.has(key)) {
      target.staffRepliesShownElsewhere = true;
      continue;
    }

    const change = target.judged?.change;
    const confidentChange = Boolean(change && (change.judge === "student" || change.probability >= JUDGED_CHANGE_THRESHOLD));
    const staffAuthored = target.staff === true || target.type === "notice.posted" || Boolean(options.staffKeys?.has(key));
    let judgedReplyIndex: number | null = null;
    if (confidentChange && !staffAuthored) {
      const observedAt = options.observedByKey?.get(key) ?? null;
      if (observedAt) {
        for (const reply of raw) {
          if (reply.at === observedAt) judgedReplyIndex = reply.replyIndex;
        }
      }
      if (judgedReplyIndex === null && raw.length === 1 && (!observedAt || raw[0]!.at <= observedAt)) {
        judgedReplyIndex = raw[0]!.replyIndex;
      }
    }

    const ranked = raw
      .map((reply) => ({
        replyIndex: reply.replyIndex,
        summary: {
          author: reply.author,
          role: reply.role,
          at: reply.at,
          text: clipReplyText(reply.body),
          ...(reply.endorsed ? { endorsed: true } : {}),
          ...(judgedReplyIndex === reply.replyIndex && change ? { judgedChange: change.answer } : {}),
        } satisfies StaffReplySummary,
      }))
      .sort(
        (a, b) =>
          Number(Boolean(b.summary.judgedChange)) - Number(Boolean(a.summary.judgedChange)) ||
          Number(Boolean(b.summary.endorsed)) - Number(Boolean(a.summary.endorsed)) ||
          b.summary.at.localeCompare(a.summary.at) ||
          b.replyIndex - a.replyIndex,
      );

    target.staffReplies = ranked.slice(0, MAX_STAFF_REPLIES_PER_THREAD).map((entry) => entry.summary);
    if (ranked.length > MAX_STAFF_REPLIES_PER_THREAD) {
      target.staffRepliesOmitted = ranked.length - MAX_STAFF_REPLIES_PER_THREAD;
    }
    emittedReplyKeys.add(key);
  }
}

interface JudgedChangeCandidateRow {
  source: string;
  item_id: string;
  kind: string;
  title: string;
  url: string | null;
  course: string | null;
  bucket: string | null;
  timestamp: string;
  is_staff: number | null;
  snippet: string | null;
  body: string | null;
  probability: number | null;
  judge: string;
  model: string;
  observed_at: string;
  asm_answer: string | null;
  asm_probability: number | null;
  asm_judge: string | null;
}

const GENERIC_LIFE_BUCKETS = new Set<string>(LIFE_BUCKETS);

function isSpecificAssessmentBucket(bucket: string | null): boolean {
  if (!bucket || GENERIC_LIFE_BUCKETS.has(bucket)) return false;
  return !/^course\/[^/]+\/general$/i.test(bucket);
}

function matchesAssessmentTitle(answer: string, titles: string[]): boolean {
  const normAnswer = answer.trim().toLowerCase();
  const answerSlug = bucketSlug(answer);
  for (const title of titles) {
    if (title.trim().toLowerCase() === normAnswer) return true;
    if (answerSlug && bucketSlug(title) === answerSlug) return true;
  }
  return false;
}

function changeLinksToAssessment(
  cand: JudgedChangeCandidateRow,
  target: DoorContextTarget,
  targetTitles: string[],
): boolean {
  if ((cand.course ?? null) !== (target.course ?? null)) return false;
  const hasAnswer = Boolean(cand.asm_answer && !NOT_AN_ASSESSMENT.has(cand.asm_answer));
  const asmProb = Number(cand.asm_probability ?? 0);
  if (cand.asm_judge === "student") {
    return hasAnswer && matchesAssessmentTitle(cand.asm_answer!, targetTitles);
  }
  if (hasAnswer && asmProb >= JUDGED_LINK_THRESHOLD) {
    return matchesAssessmentTitle(cand.asm_answer!, targetTitles);
  }
  return isSpecificAssessmentBucket(cand.bucket) && cand.bucket === target.bucket;
}

/**
 * Attaches judged staff requirement changes (from any time, newest first, capped) to each
 * assessment target so stale spec snippets never win when an older Ed ruling falls out of the
 * changes window. Avoids repeating full text already shown elsewhere in the same response.
 */
export async function attachAssessmentStaffChanges(
  db: D1Database,
  targets: DoorContextTarget[],
  options: { itemTitleByKey?: Map<string, string> } = {},
): Promise<void> {
  const assessments = targets.filter((target) => ASSESSMENT_KINDS.has(target.kind));
  if (assessments.length === 0) return;

  const courses = [...new Set(assessments.map((target) => target.course).filter((course): course is string => Boolean(course)))];
  const hasNullCourse = assessments.some((target) => !target.course);

  const candidates: JudgedChangeCandidateRow[] = [];
  const seenCandidateKeys = new Set<string>();
  const runCourseQuery = async (predicate: string, binds: unknown[]) => {
    const rows = await db
      .prepare(
        `SELECT i.source, i.item_id, i.kind, i.title, i.url, i.course, i.bucket, i.timestamp, i.is_staff, i.snippet, i.body,
                rc.probability, rc.judge, rc.model, rc.observed_at,
                asm.answer AS asm_answer, asm.probability AS asm_probability, asm.judge AS asm_judge
         FROM annotations rc
         JOIN items i ON i.source = rc.source AND i.item_id = rc.item_id
         LEFT JOIN annotations asm ON asm.source = rc.source AND asm.item_id = rc.item_id AND asm.question = 'assessment'
         WHERE rc.question = 'requirement_change'
           AND rc.answer = 'changed'
           AND (rc.judge = 'student' OR rc.probability >= ?)
           AND i.archived_at IS NULL
           AND i.kind IN ('thread', 'announcement')
           AND (${predicate})
         ORDER BY rc.observed_at DESC, i.timestamp DESC`,
      )
      .bind(JUDGED_CHANGE_THRESHOLD, ...binds)
      .all<JudgedChangeCandidateRow>();
    for (const row of rows.results) {
      const key = staffReplyKey(row.source, row.item_id);
      if (seenCandidateKeys.has(key)) continue;
      seenCandidateKeys.add(key);
      candidates.push(row);
    }
  };

  try {
    if (courses.length > 0) {
      for (let offset = 0; offset < courses.length; offset += 40) {
        const chunk = courses.slice(offset, offset + 40);
        const includeNull = hasNullCourse && offset === 0;
        const placeholders = chunk.map(() => "?").join(", ");
        const predicate = includeNull ? `i.course IN (${placeholders}) OR i.course IS NULL` : `i.course IN (${placeholders})`;
        await runCourseQuery(predicate, chunk);
      }
    } else if (hasNullCourse) {
      await runCourseQuery("i.course IS NULL", []);
    }
  } catch (error) {
    if (isMissingAnnotations(error)) return;
    throw error;
  }
  if (candidates.length === 0) return;

  const matchedByAssessment = new Map<DoorContextTarget, JudgedChangeCandidateRow[]>();
  const matchedCandidates = new Map<string, JudgedChangeCandidateRow>();
  for (const target of assessments) {
    const key = staffReplyKey(target.source, target.itemId);
    const currentTitle = options.itemTitleByKey?.get(key);
    const titles = currentTitle && currentTitle !== target.title ? [target.title, currentTitle] : [target.title];
    const linked = candidates.filter((cand) => changeLinksToAssessment(cand, target, titles));
    if (linked.length > 0) {
      matchedByAssessment.set(target, linked);
      for (const cand of linked) matchedCandidates.set(staffReplyKey(cand.source, cand.item_id), cand);
    }
  }
  if (matchedCandidates.size === 0) return;

  const repliesByKey = await loadStaffReplies(
    db,
    [...matchedCandidates.values()].map((cand) => ({ source: cand.source, itemId: cand.item_id })),
  );

  // Track which threads already display their change text elsewhere in this same response.
  const shownBodyKeys = new Set<string>();
  const shownReplyKeys = new Set<string>();
  for (const target of targets) {
    if (!JUDGED_KINDS.has(target.kind)) continue;
    const key = staffReplyKey(target.source, target.itemId);
    if (target.snippet && target.snippet.trim().length > 0) shownBodyKeys.add(key);
    if (target.staffReplies && target.staffReplies.length > 0) shownReplyKeys.add(key);
  }

  interface PreparedChange {
    key: string;
    source: string;
    itemId: string;
    title: string;
    url: string | null;
    at: string;
    author: string | null;
    role: string | null;
    text: string | null;
    judge: string;
    probability: number;
    usedReplyText: boolean;
  }

  const preparedByKey = new Map<string, PreparedChange>();
  for (const [key, cand] of matchedCandidates) {
    const staffAuthored = ((cand.is_staff ?? 0) & 1) === 1 || cand.kind === "announcement";
    const rawReplies = (repliesByKey.get(key) ?? []).filter((reply) => reply.body.trim().length > 0);
    let text: string | null = null;
    let author: string | null = null;
    let role: string | null = null;
    let usedReplyText = false;
    let at = cand.observed_at || cand.timestamp;

    if (!staffAuthored && rawReplies.length > 0) {
      const ranked = [...rawReplies].sort(
        (a, b) =>
          Number(b.at === cand.observed_at) - Number(a.at === cand.observed_at) ||
          Number(b.endorsed) - Number(a.endorsed) ||
          b.at.localeCompare(a.at) ||
          b.replyIndex - a.replyIndex,
      );
      const primary = ranked[0]!;
      const combined = ranked
        .slice(0, 2)
        .map((reply) => reply.body.replace(/\s+/g, " ").trim())
        .join(" / ");
      text = clipReplyText(combined, STAFF_CHANGE_MAX_CHARS);
      author = primary.author;
      role = primary.role;
      usedReplyText = true;
      if (!cand.observed_at) at = primary.at;
    } else if (staffAuthored) {
      const newerReply = rawReplies.find((reply) => reply.at === cand.observed_at && reply.at > cand.timestamp);
      if (newerReply) {
        text = clipReplyText(newerReply.body, STAFF_CHANGE_MAX_CHARS);
        author = newerReply.author;
        role = newerReply.role;
        usedReplyText = true;
      } else {
        const bodyText = (cand.body ?? cand.snippet ?? "").trim();
        text = bodyText ? clipReplyText(bodyText, STAFF_CHANGE_MAX_CHARS) : null;
      }
    } else {
      const bodyText = (cand.snippet ?? "").trim();
      text = bodyText ? clipReplyText(bodyText, STAFF_CHANGE_MAX_CHARS) : null;
    }

    preparedByKey.set(key, {
      key,
      source: cand.source,
      itemId: cand.item_id,
      title: cand.title,
      url: cand.url,
      at,
      author,
      role,
      text,
      judge: cand.judge === "student" ? "student" : cand.model,
      probability: Number(cand.probability ?? 0),
      usedReplyText,
    });
  }

  const emittedChangeKeys = new Set<string>();
  for (const target of assessments) {
    const linked = matchedByAssessment.get(target);
    if (!linked?.length) continue;
    const ordered = linked
      .map((cand) => preparedByKey.get(staffReplyKey(cand.source, cand.item_id))!)
      .sort((a, b) => b.at.localeCompare(a.at) || a.source.localeCompare(b.source) || a.itemId.localeCompare(b.itemId));
    const shown = ordered.slice(0, MAX_STAFF_CHANGES_PER_ASSESSMENT);
    const omitted = ordered.length - shown.length;
    target.staffChanges = shown.map((entry) => {
      const alreadyShown =
        emittedChangeKeys.has(entry.key) ||
        (entry.usedReplyText ? shownReplyKeys.has(entry.key) : shownBodyKeys.has(entry.key));
      if (alreadyShown) {
        return {
          source: entry.source,
          itemId: entry.itemId,
          title: entry.title,
          url: entry.url,
          at: entry.at,
          judge: entry.judge,
          probability: entry.probability,
          shownElsewhere: true,
        };
      }
      emittedChangeKeys.add(entry.key);
      return {
        source: entry.source,
        itemId: entry.itemId,
        title: entry.title,
        url: entry.url,
        at: entry.at,
        ...(entry.author ? { author: entry.author } : {}),
        ...(entry.role ? { role: entry.role } : {}),
        ...(entry.text ? { text: entry.text } : {}),
        judge: entry.judge,
        probability: entry.probability,
      };
    });
    if (omitted > 0) {
      target.staffChangesOmitted = omitted;
    }
  }
}

async function attachDoorContext(
  db: D1Database,
  targets: DoorContextTarget[],
  options: {
    staffKeys?: Set<string>;
    onlyJudgedReplyChanges?: boolean;
    dedupeAcrossTargets?: boolean;
    itemTitleByKey?: Map<string, string>;
  } = {},
): Promise<void> {
  const observedByKey = await attachJudgmentsInternal(db, targets);
  await attachStaffReplies(db, targets, {
    observedByKey,
    staffKeys: options.staffKeys,
    onlyJudgedChanges: options.onlyJudgedReplyChanges,
    dedupeAcrossTargets: options.dedupeAcrossTargets,
  });
  await attachAssessmentStaffChanges(db, targets, { itemTitleByKey: options.itemTitleByKey });
}

function allItems(view: { buckets: BucketGroup[]; unlabeled: ItemSummary[]; judgedChanges?: ItemSummary[] }): ItemSummary[] {
  return [...(view.judgedChanges ?? []), ...view.buckets.flatMap((group) => group.items), ...view.unlabeled];
}

export class D1DoorRepository implements DoorRepository {
  constructor(
    private readonly db: D1Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async changesSince(input: ChangesSinceInput): Promise<ChangesPage> {
    const { page, staffKeys, itemTitleByKey } = await this.changesSinceRaw(input);
    await attachDoorContext(this.db, page.events, {
      staffKeys,
      onlyJudgedReplyChanges: true,
      dedupeAcrossTargets: true,
      itemTitleByKey,
    });
    return page;
  }

  private async changesSinceRaw(
    input: ChangesSinceInput,
  ): Promise<{ page: ChangesPage; staffKeys: Set<string>; itemTitleByKey: Map<string, string> }> {
    // No cursor means "the latest": the newest `limit` changes (in the `since` window when given),
    // never a page of the oldest ones. Paging forward from the start of a busy week took an agent
    // several calls to reach today, and each call drew its own card.
    const noCursor = input.cursor === undefined;
    const limit = input.limit;

    const conditions: string[] = [];
    const values: unknown[] = [];
    if (!noCursor) {
      conditions.push("c.seq > ?");
      values.push(Number(input.cursor));
    }
    if (input.since) {
      conditions.push("c.created_at >= ?");
      values.push(input.since);
    }
    if (input.course) {
      const filter = parseCourseFilter(input.course);
      if (!filter.offeringQualifier) {
        conditions.push("i.course = ?");
        values.push(filter.baseCode);
      } else {
        const offeringRows = await this.db
          .prepare(
            `SELECT i.source, i.item_id, i.title,
               json_extract(f.data_json, '$.code') AS code,
               json_extract(f.data_json, '$.term') AS term
             FROM items i
             JOIN facets f ON f.source = i.source AND f.item_id = i.item_id AND f.type = 'course-identity'`,
          )
          .all<OfferingIdentityRow>();
        const matched = offeringRows.results.filter((row) => matchesOfferingRow(row, filter));
        const exactPredicates = ["UPPER(i.course) = ?", "UPPER(i.course) = ?"];
        const scopeValues: unknown[] = [filter.canonicalScope, filter.rawUpper];
        if (matched.length > 0) {
          const courseIdChecks = matched.map(() => "(c.source = ? AND c.item_id = ?)").join(" OR ");
          const memberChecks = matched.map(() => "(cm.source = ? AND json_extract(cm.data_json, '$.course') = ?)").join(" OR ");
          exactPredicates.push(`(${courseIdChecks})`);
          exactPredicates.push(
            `EXISTS (SELECT 1 FROM facets cm WHERE cm.source = c.source AND cm.item_id = c.item_id AND cm.type = 'course-membership' AND (${memberChecks}))`,
          );
          for (const row of matched) scopeValues.push(row.source, row.item_id);
          for (const row of matched) scopeValues.push(row.source, row.item_id);
        }
        conditions.push(`(${exactPredicates.join(" OR ")})`);
        values.push(...scopeValues);
      }
    }
    if (input.types && input.types.length > 0) {
      conditions.push(`c.type IN (${input.types.map(() => "?").join(", ")})`);
      values.push(...input.types);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const order = noCursor ? "DESC" : "ASC";

    const rows = await this.db
      .prepare(
        `SELECT c.seq, c.type, c.source, c.item_id, c.kind, c.title, c.url, c.field, c.before_json, c.after_json, c.topic, c.created_at,
           i.course, i.bucket, i.due_at, i.state, i.snippet, i.timestamp AS posted_at, i.is_staff, i.title AS item_title
         FROM changes c
         LEFT JOIN items i ON i.source = c.source AND i.item_id = c.item_id
         ${where}
         ORDER BY c.seq ${order}
         LIMIT ?`,
      )
      .bind(...values, limit + 1)
      .all<ChangeRow>();

    let pageRows = noCursor ? [...rows.results].reverse() : rows.results;
    const hasMore = pageRows.length > limit;
    if (hasMore) {
      pageRows = noCursor ? pageRows.slice(1) : pageRows.slice(0, limit);
    }

    const staffKeys = new Set<string>();
    const itemTitleByKey = new Map<string, string>();
    for (const row of pageRows) {
      const key = staffReplyKey(row.source, row.item_id);
      if (row.is_staff !== undefined && row.is_staff !== null && Boolean(row.is_staff)) {
        staffKeys.add(key);
      }
      if (row.item_title) {
        itemTitleByKey.set(key, row.item_title);
      }
    }

    const events = pageRows.map(parseChangeEvent);
    const nextCursor = events.length > 0 ? events[events.length - 1]!.cursor : input.cursor ?? "0";
    let older = 0;
    if (noCursor && hasMore) {
      const total = await this.db
        .prepare(`SELECT count(*) AS n FROM changes c LEFT JOIN items i ON i.source = c.source AND i.item_id = c.item_id ${where}`)
        .bind(...values)
        .first<{ n: number }>();
      older = Math.max(0, Number(total?.n ?? 0) - events.length);
    }

    const counts: Record<string, number> = {};
    for (const event of events) {
      counts[event.type] = (counts[event.type] ?? 0) + 1;
    }

    return {
      page: {
        events,
        nextCursor,
        hasMore: noCursor ? false : hasMore,
        counts: counts as ChangesPage["counts"],
        ...(older > 0 ? { older } : {}),
      },
      staffKeys,
      itemTitleByKey,
    };
  }

  async course(codeQuery: string, options?: BucketListOptions): Promise<CourseView> {
    const view = await this.courseRaw(codeQuery, options);
    if (view.code && !view.ambiguous) {
      const changes = await this.judgedChanges(view.code);
      if (changes.length) view.judgedChanges = changes;
    }
    await attachDoorContext(this.db, allItems(view), { onlyJudgedReplyChanges: true, dedupeAcrossTargets: true });
    return view;
  }

  /**
   * Threads and announcements of a unit judged to change a requirement, by when the change was
   * posted: the newest post the judge read (a staff reply, often), not when the thread opened.
   */
  private async judgedChanges(code: string): Promise<ItemSummary[]> {
    const since = new Date(this.now().getTime() - JUDGED_CHANGE_DAYS * 86_400_000).toISOString();
    try {
      const rows = await this.db
        .prepare(
          `SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
           FROM items i JOIN annotations a ON a.source = i.source AND a.item_id = i.item_id
           WHERE a.question = 'requirement_change' AND a.answer = 'changed' AND a.probability >= ?
             AND i.archived_at IS NULL AND i.course = ? AND i.kind IN ('thread', 'announcement') AND a.observed_at >= ?
           ORDER BY a.observed_at DESC
           LIMIT 5`,
        )
        .bind(JUDGED_CHANGE_THRESHOLD, code, since)
        .all<ItemSummaryRow>();
      return rows.results.map(parseItemSummary);
    } catch (error) {
      if (isMissingAnnotations(error)) return [];
      throw error;
    }
  }

  private async courseRaw(codeQuery: string, options?: BucketListOptions): Promise<CourseView> {
    const queryCode = normalizeCourseCode(codeQuery) ?? codeQuery.trim().toUpperCase();
    const cache = canCacheAcrossRequests(this.db) ? getTenantCache(this.db) : null;
    let identityResults: CourseIdentityRow[];
    let relationResults: RelationRow[];
    if (cache?.courseMeta && cache.courseMeta.epoch === cache.dataEpoch) {
      identityResults = cache.courseMeta.identities as CourseIdentityRow[];
      relationResults = cache.courseMeta.relations as RelationRow[];
    } else {
      const startEpoch = cache ? cache.dataEpoch : 0;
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
      identityResults = identityRows.results;
      relationResults = relationRows.results;
      if (cache && cache.dataEpoch === startEpoch) {
        cache.courseMeta = { epoch: startEpoch, identities: identityResults, relations: relationResults };
      }
    }

    const candidates: CourseCandidate[] = identityResults
      .filter((row) => extractCourseCodes(row.code ?? "").includes(queryCode))
      .map((row) => ({ source: row.source, itemId: row.item_id, title: row.title, url: row.url, term: normalizeTerm(row.term), status: row.status }));

    const empty: CourseView = { query: codeQuery, code: null, title: null, term: null, ambiguous: false, sources: [], buckets: [], unlabeled: [] };
    if (candidates.length === 0) {
      return empty;
    }

    const sources = [...new Set(candidates.map((candidate) => candidate.source))];

    const groups = groupByRelation(candidates, relationResults);
    let resolved: CourseCandidate[] | null = groups.length === 1 ? groups[0]! : null;
    if (!resolved) {
      const active = groups.filter((group) => group.some((candidate) => candidate.status === "active"));
      if (active.length === 1) {
        resolved = active[0]!;
      } else if (active.length > 1) {
        // A source without a term label (such as OnTrack) joins the active offering from other
        // sources when every active candidate comes from a distinct source and they name at most one term.
        const activeCandidates = active.flat();
        const distinctTerms = new Set(activeCandidates.map((c) => c.term).filter((t): t is string => t !== null));
        const distinctSources = new Set(activeCandidates.map((c) => c.source));
        if (distinctTerms.size <= 1 && distinctSources.size === activeCandidates.length) {
          resolved = activeCandidates;
        }
      }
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
    const mentionClauses = codeList.map(() => "instr(i.mention_codes, ?) > 0").join(" OR ");
    const mentionNeedles = codeList.map((code) => `|${code}|`);

    const { detail, limit: bucketLimit } = resolveBucketLimits(options);
    const bucketFilter = detail === "summary" ? `is_priority = 1 OR bucket_rn <= ${bucketLimit}` : `bucket_rn <= ${bucketLimit}`;
    const [bucketRows, unlabeledRows] = await Promise.all([
      this.db
        .prepare(
          `WITH ranked AS (
             SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS},
               CASE
                 WHEN i.kind IN ('assessment', 'assignment', 'quiz', 'task', 'grade', 'announcement')
                   OR i.is_staff != 0
                   OR i.due_at IS NOT NULL
                 THEN 1 ELSE 0
               END AS is_priority,
               ROW_NUMBER() OVER (
                 PARTITION BY i.bucket
                 ORDER BY
                   CASE
                     WHEN i.kind IN ('assessment', 'assignment', 'quiz', 'task') THEN 0
                     WHEN i.kind = 'grade' OR i.due_at IS NOT NULL THEN 1
                     WHEN i.kind = 'announcement' OR i.is_staff != 0 THEN 2
                     ELSE 3
                   END,
                   i.timestamp DESC
               ) AS bucket_rn,
               COUNT(*) OVER (PARTITION BY i.bucket) AS bucket_total
             FROM items i
             WHERE i.archived_at IS NULL AND i.course IN (${codePlaceholders}) AND i.bucket IS NOT NULL
           )
           SELECT source, item_id, kind, title, url, timestamp, course, bucket, topic, labeled_by,
             due_at, state, is_staff, snippet, body, grade_json, bucket_total
           FROM ranked
           WHERE ${bucketFilter}
           ORDER BY bucket, bucket_rn`,
        )
        .bind(...codeList)
        .all<ItemSummaryRow>(),
      this.db
        .prepare(
          `SELECT * FROM (
             SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
             FROM items i
             WHERE i.archived_at IS NULL AND i.bucket IS NULL AND i.course IN (${codePlaceholders})
             UNION
             SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
             FROM items i
             WHERE i.archived_at IS NULL AND i.bucket IS NULL
               AND i.mention_codes IS NOT NULL
               AND (${mentionClauses})
           )
           ORDER BY timestamp DESC
           LIMIT 50`,
        )
        .bind(...codeList, ...mentionNeedles)
        .all<ItemSummaryRow>(),
    ]);

    const bucketTotals = new Map<string, number>();
    for (const row of bucketRows.results) {
      if (row.bucket && typeof row.bucket_total === "number") {
        bucketTotals.set(row.bucket, row.bucket_total);
      }
    }

    return {
      query: codeQuery,
      code: queryCode,
      title,
      term,
      ambiguous: false,
      sources,
      buckets: groupBuckets(bucketRows.results.map(parseItemSummary), options, bucketTotals),
      unlabeled: unlabeledRows.results.map(parseItemSummary),
    };
  }

  async life(options?: BucketListOptions): Promise<LifeView> {
    const view = await this.lifeRaw(options);
    await attachDoorContext(this.db, allItems(view), { onlyJudgedReplyChanges: true, dedupeAcrossTargets: true });
    return view;
  }

  private async lifeRaw(options?: BucketListOptions): Promise<LifeView> {
    const { detail, limit: bucketLimit } = resolveBucketLimits(options);
    const bucketFilter = detail === "summary" ? `is_priority = 1 OR bucket_rn <= ${bucketLimit}` : `bucket_rn <= ${bucketLimit}`;
    const [bucketRows, unlabeledRows] = await Promise.all([
      this.db
        .prepare(
          `WITH ranked AS (
             SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS},
               CASE
                 WHEN i.kind IN ('assessment', 'assignment', 'quiz', 'task', 'grade', 'announcement')
                   OR i.is_staff != 0
                   OR i.due_at IS NOT NULL
                 THEN 1 ELSE 0
               END AS is_priority,
               ROW_NUMBER() OVER (
                 PARTITION BY i.bucket
                 ORDER BY
                   CASE
                     WHEN i.kind IN ('assessment', 'assignment', 'quiz', 'task') THEN 0
                     WHEN i.kind = 'grade' OR i.due_at IS NOT NULL THEN 1
                     WHEN i.kind = 'announcement' OR i.is_staff != 0 THEN 2
                     ELSE 3
                   END,
                   i.timestamp DESC
               ) AS bucket_rn,
               COUNT(*) OVER (PARTITION BY i.bucket) AS bucket_total
             FROM items i
             WHERE i.archived_at IS NULL AND i.course IS NULL AND i.bucket IN (?, ?, ?)
           )
           SELECT source, item_id, kind, title, url, timestamp, course, bucket, topic, labeled_by,
             due_at, state, is_staff, snippet, body, grade_json, bucket_total
           FROM ranked
           WHERE ${bucketFilter}
           ORDER BY bucket, bucket_rn`,
        )
        .bind(...LIFE_BUCKETS)
        .all<ItemSummaryRow>(),
      this.db
        .prepare(
          `SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
           FROM items i
           WHERE i.archived_at IS NULL AND i.course IS NULL AND i.bucket IS NULL
           ORDER BY i.timestamp DESC
           LIMIT 50`,
        )
        .all<ItemSummaryRow>(),
    ]);

    const bucketTotals = new Map<string, number>();
    for (const row of bucketRows.results) {
      if (row.bucket && typeof row.bucket_total === "number") {
        bucketTotals.set(row.bucket, row.bucket_total);
      }
    }
    const items = bucketRows.results.map(parseItemSummary);
    const byBucket = new Map<string, ItemSummary[]>(LIFE_BUCKETS.map((bucket) => [bucket, []]));
    for (const item of items) {
      if (item.bucket && byBucket.has(item.bucket)) {
        byBucket.get(item.bucket)!.push(item);
      }
    }
    const buckets: BucketGroup[] = LIFE_BUCKETS.map((bucket) => {
      const ordered = orderBucketItems(byBucket.get(bucket) ?? []);
      const bounded = applyBucketBounds(ordered, options, bucketTotals.get(bucket));
      return {
        bucket,
        label: bucketLabel(bucket, null),
        dueAt: null,
        state: null,
        items: bounded.items,
        ...(bounded.omittedCount > 0 ? { omittedCount: bounded.omittedCount } : {}),
      };
    });
    return { buckets, unlabeled: unlabeledRows.results.map(parseItemSummary) };
  }

  async searchItems(input: SearchItemsInput): Promise<ItemSummary[]> {
    const items = await this.searchItemsRaw(input);
    await attachDoorContext(this.db, items, { onlyJudgedReplyChanges: false, dedupeAcrossTargets: true });
    return items;
  }

  /** Finds threads whose stored staff replies help match the query (e.g. terms that appear only in a tutor's answer). */
  private async searchStaffReplyItems(
    input: SearchItemsInput,
    conditions: string[],
    values: unknown[],
    seen: Set<string>,
    remainingLimit: number,
  ): Promise<ItemSummary[]> {
    if (remainingLimit <= 0) return [];
    if (input.kind && !JUDGED_KINDS.has(input.kind)) return [];
    const rawTerms = (input.anyOf && input.anyOf.length > 0 ? input.anyOf : [input.query]).slice(0, 4);
    const haystack = "(i.title || ' ' || COALESCE(i.body, '') || ' ' || COALESCE(i.course, '') || ' ' || replace(COALESCE(i.bucket, ''), '-', ' ') || ' ' || r.body)";
    const termClauses: string[] = [];
    const termValues: unknown[] = [];
    for (const raw of rawTerms) {
      const tokens = raw
        .trim()
        .split(/\s+/)
        .map((token) => token.replace(/^[?,!:;"'()]+|[?,!:;"'()]+$/g, ""))
        .filter((token) => token.length > 0)
        .slice(0, 6);
      if (tokens.length === 0) continue;
      const allInHaystack = tokens.map(() => `${haystack} LIKE ? ESCAPE '\\'`).join(" AND ");
      const anyInReply = tokens.map(() => `r.body LIKE ? ESCAPE '\\'`).join(" OR ");
      termClauses.push(`(${allInHaystack} AND (${anyInReply}))`);
      for (const token of tokens) termValues.push(`%${escapeLike(token)}%`);
      for (const token of tokens) termValues.push(`%${escapeLike(token)}%`);
    }
    if (termClauses.length === 0) return [];
    try {
      const rows = await this.db
        .prepare(
          `WITH reply_hits AS (
             SELECT r.source, r.item_id, MAX(r.at) AS latest_reply_at
             FROM staff_replies r
             JOIN items i ON i.source = r.source AND i.item_id = r.item_id
             WHERE (${termClauses.join(" OR ")}) AND ${conditions.join(" AND ")}
             GROUP BY r.source, r.item_id
             ORDER BY latest_reply_at DESC
             LIMIT ?
           )
           SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
           FROM reply_hits h
           JOIN items i ON i.source = h.source AND i.item_id = h.item_id
           ORDER BY h.latest_reply_at DESC`,
        )
        .bind(...termValues, ...values, input.limit)
        .all<ItemSummaryRow>();
      const hits: ItemSummary[] = [];
      for (const row of rows.results) {
        if (hits.length >= remainingLimit) break;
        const key = `${row.source}\u0000${row.item_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push(parseItemSummary(row));
      }
      return hits;
    } catch (error) {
      if (isMissingStaffReplies(error)) return [];
      throw error;
    }
  }

  private async searchItemsRaw(input: SearchItemsInput): Promise<ItemSummary[]> {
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

    const baseFts = input.anyOf && input.anyOf.length > 0 ? buildFtsOrQuery(input.anyOf) : buildFtsQuery(input.query);
    if (baseFts) {
      const needsCjk = input.anyOf && input.anyOf.length > 0 ? input.anyOf.some(hasCjkChars) : hasCjkChars(input.query);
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
            const terms = input.anyOf && input.anyOf.length > 0 ? input.anyOf : [input.query];
            const likeClauses: string[] = [];
            const likeValues: string[] = [];
            for (const term of terms) {
              const like = `%${escapeLike(term)}%`;
              likeClauses.push("i.title LIKE ? ESCAPE '\\' OR i.body LIKE ? ESCAPE '\\' OR COALESCE(i.topic, '') LIKE ? ESCAPE '\\'");
              likeValues.push(like, like, like);
            }
            try {
              const overflow = await this.db
                .prepare(
                  `SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
                   FROM items i
                   WHERE (i.cjk_text IS NULL OR length(i.cjk_text) >= ${CJK_OVERFLOW_MIN_LEN})
                     AND (${likeClauses.join(" OR ")})
                     AND ${conditions.join(" AND ")}
                   ORDER BY i.timestamp DESC
                   LIMIT ?`,
                )
                .bind(...likeValues, ...values, input.limit)
                .all<ItemSummaryRow>();
              const seen = new Set(merged.map((item) => `${item.source}\u0000${item.itemId}`));
              for (const row of overflow.results) {
                if (merged.length >= input.limit) break;
                const key = `${row.source}\u0000${row.item_id}`;
                if (seen.has(key)) continue;
                seen.add(key);
                merged.push(parseItemSummary(row));
              }
            } catch {
              // Tolerate minimal mock D1 handles that only route FTS queries.
            }
          }
          if (merged.length < input.limit) {
            const seen = new Set(merged.map((item) => `${item.source}\u0000${item.itemId}`));
            merged.push(...(await this.searchStaffReplyItems(input, conditions, values, seen, input.limit - merged.length)));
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
    const terms = input.anyOf && input.anyOf.length > 0 ? input.anyOf : [input.query];
    const likeClauses: string[] = [];
    const likeValues: string[] = [];
    for (const term of terms) {
      const like = `%${escapeLike(term)}%`;
      likeClauses.push("i.title LIKE ? ESCAPE '\\' OR i.body LIKE ? ESCAPE '\\' OR COALESCE(i.topic, '') LIKE ? ESCAPE '\\'");
      likeValues.push(like, like, like);
    }
    const likeRows = await this.db
      .prepare(
        `SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
         FROM items i
         WHERE (${likeClauses.join(" OR ")}) AND ${conditions.join(" AND ")}
         ORDER BY i.timestamp DESC
         LIMIT ?`,
      )
      .bind(...likeValues, ...values, input.limit)
      .all<ItemSummaryRow>();
    if (likeRows.results.length > 0) {
      const merged = likeRows.results.map(parseItemSummary);
      if (merged.length < input.limit) {
        const seen = new Set(merged.map((item) => `${item.source}\u0000${item.itemId}`));
        merged.push(...(await this.searchStaffReplyItems(input, conditions, values, seen, input.limit - merged.length)));
      }
      return merged;
    }

    const replyHits = await this.searchStaffReplyItems(input, conditions, values, new Set(), input.limit);
    if (replyHits.length > 0) {
      return replyHits;
    }

    // Cross-lingual & inline-course FTS5 fallback: bridges non-English user queries
    // (ZH/JA/KO -> English Ed/Moodle items), academic synonyms ("cheat sheet" -> "summary sheet"),
    // campus shorthands ("A2" -> "Assignment 2"), and queries containing a unit code whose thread
    // titles omit the unit code ("FIT2094 ERD" or bare "FIT2014").
    const detected = !input.course ? detectCourses(input.query) : [];
    const inlineCourse = detected.length === 1 ? detected[0]! : null;
    const expandedQueries = buildCrossLingualFtsQueries(input.query, { stripCourse: inlineCourse ?? input.course ?? null });
    if (expandedQueries.length > 0) {
      const altConditions = inlineCourse ? [...conditions, "i.course = ?"] : conditions;
      const altValues = inlineCourse ? [...values, inlineCourse] : values;
      for (const altQuery of expandedQueries) {
        try {
          const rows = await this.db
            .prepare(
              `WITH ranked AS (
                 SELECT i.rowid, bm25(items_fts, 10.0, 1.0, 5.0, 3.0, 4.0) AS score
                 FROM items_fts
                 JOIN items i ON i.rowid = items_fts.rowid
                 WHERE items_fts MATCH ? AND ${altConditions.join(" AND ")}
                 ORDER BY score
                 LIMIT ?
               )
               SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
               FROM ranked
               JOIN items i ON i.rowid = ranked.rowid
               ORDER BY ranked.score`,
            )
            .bind(altQuery, ...altValues, input.limit)
            .all<ItemSummaryRow>();
          if (rows.results.length > 0) {
            return rows.results.map(parseItemSummary);
          }
        } catch (error) {
          console.error(JSON.stringify({ event: "search_items_crosslingual_failed", message: error instanceof Error ? error.message : String(error) }));
        }
      }
    }

    // Bare course-code fallback (e.g. search_items({query: "FIT2014"}) or dual-listed "FIT2085"):
    // thread titles often omit the unit code, so return that course's latest items directly.
    if (inlineCourse && input.query.trim().toUpperCase() === inlineCourse) {
      const courseCodes = new Set<string>([inlineCourse]);
      const idRows = await this.db
        .prepare("SELECT json_extract(data_json, '$.code') AS code FROM facets WHERE type = 'course-identity'")
        .all<{ code: string | null }>();
      for (const row of idRows.results) {
        if (row.code && extractCourseCodes(row.code).includes(inlineCourse)) {
          const primary = normalizeCourseCode(row.code);
          if (primary) courseCodes.add(primary);
        }
      }
      const codeList = [...courseCodes];
      const placeholders = codeList.map(() => "?").join(", ");
      const courseRows = await this.db
        .prepare(
          `SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
           FROM items i
           WHERE i.course IN (${placeholders}) AND ${conditions.join(" AND ")}
           ORDER BY i.timestamp DESC
           LIMIT ?`,
        )
        .bind(...codeList, ...values, input.limit)
        .all<ItemSummaryRow>();
      if (courseRows.results.length > 0) {
        return courseRows.results.map(parseItemSummary);
      }
    }

    return [];
  }

  async upcoming(input: UpcomingInput): Promise<ItemSummary[]> {
    const items = await this.upcomingRaw(input);
    const dated = input.includeNotices ? items.filter((item) => item.dueAt !== null) : items;
    await attachDoorContext(this.db, dated, { onlyJudgedReplyChanges: true, dedupeAcrossTargets: true });
    return items;
  }

  private async upcomingRaw(input: UpcomingInput): Promise<ItemSummary[]> {
    const normalizedCourse = input.course
      ? (normalizeCourseCode(input.course) ?? input.course.trim().toUpperCase())
      : null;
    // The window boundaries are computed from the caller's own clock, not
    // SQLite's julianday('now') (the real wall clock) — a fixed `now` makes
    // this deterministic and testable instead of racing the system clock.
    // A missed deadline stays visible for 90 days when includeOverdue is set,
    // matching the admin repository's overdue window order of magnitude.
    // Single-temporal items scan `idx_items_due_active` directly; the UNION ALL
    // arm scans `idx_items_multi_temporal` (empty for standard items) via CROSS
    // JOIN so items with multiple temporal facets (e.g. opensAt + dueAt) or raw
    // unmaterialized rows are never omitted.
    const now = input.now ?? new Date();
    const windowStart = input.includeOverdue ? new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000) : now;
    const windowEnd = input.until ?? new Date(now.getTime() + input.days * 24 * 60 * 60 * 1000);
    const limit = Math.max(1, Math.min(200, Math.trunc(input.limit ?? 200)));
    const includeNotices = Boolean(input.includeNotices);
    const noticeSince = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000).toISOString();
    const noticeUntil = now.toISOString();
    const courseFilter = normalizedCourse ? " AND i.course = bounds.course_code" : "";
    const boundsCte = includeNotices
      ? normalizedCourse
        ? "WITH bounds(course_code, ws, we, ns, nu) AS (SELECT ?, ?, ?, ?, ?)"
        : "WITH bounds(ws, we, ns, nu) AS (SELECT ?, ?, ?, ?)"
      : normalizedCourse
        ? "WITH bounds(course_code, ws, we) AS (SELECT ?, ?, ?)"
        : "WITH bounds(ws, we) AS (SELECT ?, ?)";
    const bindValues = includeNotices
      ? normalizedCourse
        ? [normalizedCourse, windowStart.toISOString(), windowEnd.toISOString(), noticeSince, noticeUntil]
        : [windowStart.toISOString(), windowEnd.toISOString(), noticeSince, noticeUntil]
      : normalizedCourse
        ? [normalizedCourse, windowStart.toISOString(), windowEnd.toISOString()]
        : [windowStart.toISOString(), windowEnd.toISOString()];
    const noticeUnionArm = includeNotices
      ? `
           UNION ALL
           SELECT * FROM (
             SELECT ${ITEM_BASE_COLUMNS}, NULL AS due_at, i.state, i.is_staff, i.snippet,
               IIF(i.content_hash IS NULL, i.body, NULL) AS body,
               ${ITEM_GRADE_COLUMN}
             FROM bounds
             CROSS JOIN items i
             WHERE i.archived_at IS NULL
               AND i.is_staff > 0
               AND i.kind IN ('thread', 'announcement')
               AND i.timestamp >= bounds.ns AND i.timestamp <= bounds.nu
               AND EXISTS (
                 SELECT 1 FROM annotations rc
                 WHERE rc.source = i.source AND rc.item_id = i.item_id
                   AND rc.question = 'requirement_change'
                   AND rc.answer IN ('changed', 'clarification')
                   AND (rc.judge = 'student' OR rc.probability >= ${JUDGED_CHANGE_THRESHOLD})
               )
               AND NOT EXISTS (
                 SELECT 1 FROM annotations ass
                 WHERE ass.source = i.source AND ass.item_id = i.item_id
                   AND ass.question = 'assessment'
                   AND LOWER(TRIM(ass.answer)) NOT IN ('', 'none', 'not_applicable', 'general')
               )${courseFilter}
             ORDER BY i.timestamp DESC
             LIMIT 8
           )`
      : "";
    // OnTrack resubmission states (fix_and_resubmit, redo, discuss) keep their
    // original past due_date while still requiring student action now, so they
    // stay visible in upcoming() for up to 90 days even without includeOverdue.
    const sql = `${boundsCte}
         SELECT * FROM (
           SELECT * FROM (
             SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
             FROM bounds
             CROSS JOIN items i
             WHERE i.archived_at IS NULL
               AND i.due_at IS NOT NULL
               AND i.multi_temporal = 0
               AND i.content_hash IS NOT NULL
               AND (
                 (i.due_at >= bounds.ws AND i.due_at <= bounds.we)
                 OR (
                   i.source = 'campus-ontrack'
                   AND i.state IN ('fix_and_resubmit', 'redo', 'discuss')
                   AND i.due_at >= strftime('%Y-%m-%dT%H:%M:%fZ', bounds.ws, '-90 days')
                   AND i.due_at <= bounds.we
                 )
               )${courseFilter}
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
             ORDER BY due_at ASC
             LIMIT ${limit}
           )${noticeUnionArm}
         )
         ORDER BY CASE WHEN due_at IS NULL THEN 1 ELSE 0 END ASC, due_at ASC, timestamp DESC`;
    try {
      const rows = await this.db.prepare(sql).bind(...bindValues).all<ItemSummaryRow>();
      return rows.results.map(parseItemSummary);
    } catch (error) {
      if (includeNotices && isMissingAnnotations(error)) {
        return this.upcomingRaw({ ...input, includeNotices: false });
      }
      throw error;
    }
  }

  async getPlan(kind: PlanKind, subject: string): Promise<Plan | null> {
    const row = await this.db
      .prepare("SELECT kind, subject, content, updated_at FROM plans WHERE kind = ? AND subject = ?")
      .bind(kind, subject)
      .first<{ kind: PlanKind; subject: string; content: string; updated_at: string }>();
    return row ? { kind: row.kind, subject: row.subject, content: row.content, updatedAt: row.updated_at } : null;
  }

  async savePlan(kind: PlanKind, subject: string, content: string, options?: SavePlanOptions): Promise<SavePlanResult> {
    const now = new Date().toISOString();
    if (options?.ifAbsent) {
      const tryInsert = () =>
        this.db
          .prepare(
            `INSERT INTO plans (id, kind, subject, content, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (kind, subject) DO NOTHING
             RETURNING kind, subject, content, updated_at`,
          )
          .bind(crypto.randomUUID(), kind, subject, content, now, now)
          .first<{ kind: PlanKind; subject: string; content: string; updated_at: string }>();

      const inserted = await tryInsert();
      if (inserted) {
        bumpDataEpoch(this.db);
        return { kind: inserted.kind, subject: inserted.subject, content: inserted.content, updatedAt: inserted.updated_at, created: true };
      }
      const existing = await this.getPlan(kind, subject);
      if (existing) {
        return { ...existing, created: false };
      }
      const retried = await tryInsert();
      if (retried) {
        bumpDataEpoch(this.db);
        return { kind: retried.kind, subject: retried.subject, content: retried.content, updatedAt: retried.updated_at, created: true };
      }
      const latest = await this.getPlan(kind, subject);
      return latest ? { ...latest, created: false } : { kind, subject, content, updatedAt: now, created: false };
    }
    // Atomically advance updated_at by >= 1ms when overwriting in the same millisecond
    // so concurrent panel CAS ticks holding the previous updated_at can never clobber an agent rewrite.
    const row = await this.db
      .prepare(
        `INSERT INTO plans (id, kind, subject, content, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (kind, subject) DO UPDATE SET
           content = excluded.content,
           updated_at = IIF(
             excluded.updated_at > plans.updated_at,
             excluded.updated_at,
             COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', unixepoch(plans.updated_at, 'subsec') + 0.001, 'unixepoch'), plans.updated_at || '+')
           )
         RETURNING updated_at`,
      )
      .bind(crypto.randomUUID(), kind, subject, content, now, now)
      .first<{ updated_at: string }>();
    bumpDataEpoch(this.db);
    return { kind, subject, content, updatedAt: row?.updated_at ?? now };
  }

  async compareAndSwapPlan(kind: PlanKind, subject: string, expectedUpdatedAt: string, content: string): Promise<Plan | null> {
    // Strictly advance updated_at by at least 1ms past expectedUpdatedAt so two
    // rapid CAS updates in the same millisecond never share the same revision token.
    const nowMs = Date.now();
    const prevMs = Date.parse(expectedUpdatedAt);
    const nextUpdatedAt = new Date(Number.isFinite(prevMs) && nowMs <= prevMs ? prevMs + 1 : nowMs).toISOString();
    const res = await this.db
      .prepare("UPDATE plans SET content = ?, updated_at = ? WHERE kind = ? AND subject = ? AND updated_at = ?")
      .bind(content, nextUpdatedAt, kind, subject, expectedUpdatedAt)
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      return null;
    }
    bumpDataEpoch(this.db);
    return { kind, subject, content, updatedAt: nextUpdatedAt };
  }

  async plannedSubjects(kind: PlanKind, subjects: string[]): Promise<Set<string>> {
    if (subjects.length === 0) {
      return new Set();
    }
    const rows = await this.db
      .prepare(
        `SELECT p.subject FROM plans p JOIN json_each(?) s ON s.value = p.subject WHERE p.kind = ?`,
      )
      .bind(JSON.stringify(subjects), kind)
      .all<{ subject: string }>();
    return new Set(rows.results.map((row) => row.subject));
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
      course: string | null;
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
      const parsed = parseBucketShape(input.bucket, knownCodes);
      if (!parsed) {
        invalid.push({ source: input.source, itemId: input.itemId, bucket: input.bucket, reason: "Not one of the five bucket shapes, or the course code is unknown." });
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
      valid.push({ source: input.source, itemId: input.itemId, course: parsed.course, bucket: input.bucket, topic: nextTopic, nextCjk });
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
      bumpDataEpoch(this.db);
    }
    return { updated: valid.length, unknownItems, invalid };
  }

  async listKnownCourseCodes(): Promise<string[]> {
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

  async unlabeledItems(limit: number): Promise<ItemSummary[]> {
    const rows = await this.db
      .prepare(
        `SELECT ${ITEM_BASE_COLUMNS}, ${ITEM_EXTRA_COLUMNS}
         FROM items i
         WHERE i.archived_at IS NULL AND i.bucket IS NULL
         ORDER BY i.timestamp DESC
         LIMIT ?`,
      )
      .bind(limit)
      .all<ItemSummaryRow>();
    const items = rows.results.map(parseItemSummary);
    await attachDoorContext(this.db, items, { onlyJudgedReplyChanges: true, dedupeAcrossTargets: true });
    return items;
  }

  async itemTexts(refs: Array<{ source: string; itemId: string }>, maxChars: number): Promise<Map<string, ItemText>> {
    const out = new Map<string, ItemText>();
    const unique = [...new Map(refs.map((ref) => [itemKey(ref.source, ref.itemId), ref])).values()];
    // D1 caps bound parameters at 100 per statement: two per ref.
    for (let start = 0; start < unique.length; start += 40) {
      const chunk = unique.slice(start, start + 40);
      const rows = await this.db
        .prepare(
          `SELECT source, item_id, body, is_staff FROM items
           WHERE ${chunk.map(() => "(source = ? AND item_id = ?)").join(" OR ")}`,
        )
        .bind(...chunk.flatMap((ref) => [ref.source, ref.itemId]))
        .all<{ source: string; item_id: string; body: string | null; is_staff: number | null }>();
      for (const row of rows.results) {
        const text = (row.body ?? "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        out.set(itemKey(row.source, row.item_id), {
          text: text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text,
          staff: ((row.is_staff ?? 0) & 1) === 1,
        });
      }
    }
    return out;
  }

  async courseSources(codeQuery: string): Promise<string[]> {
    const code = normalizeCourseCode(codeQuery) ?? codeQuery.trim().toUpperCase();
    if (!code) return [];
    const rows = await this.db
      .prepare("SELECT DISTINCT source FROM items WHERE archived_at IS NULL AND course = ?")
      .bind(code)
      .all<{ source: string }>();
    return rows.results.map((row) => row.source);
  }

  async failingSources(): Promise<RepoSourceStatus[]> {
    const lastCycleRow = await this.db
      .prepare("SELECT value_json FROM settings WHERE key = 'last_cycle'")
      .first<{ value_json: string }>();
    if (!lastCycleRow) return [];
    const cycle: StoredCycle = JSON.parse(lastCycleRow.value_json);
    const failed = (cycle.sources ?? []).filter((source) => Boolean(source.lastError));
    if (failed.length === 0) return [];
    const out: RepoSourceStatus[] = [];
    for (const sync of failed) {
      let lastOkAt: string | null;
      if (sync.lastOkAt !== undefined) {
        lastOkAt = sync.lastOkAt;
      } else {
        const row = await this.db
          .prepare("SELECT MAX(updated_at) AS latest FROM items WHERE archived_at IS NULL AND source = ?")
          .bind(sync.plugin)
          .first<{ latest: string | null }>();
        lastOkAt = row?.latest ?? null;
      }
      const failingSince = sync.failingSince !== undefined ? sync.failingSince : (sync.lastSyncAt ?? null);
      out.push({
        id: sync.plugin,
        label: sourceLabel(sync.plugin),
        lastSyncAt: sync.lastSyncAt ?? null,
        lastOkAt,
        failingSince,
        lastError: sync.lastError,
        items: 0,
      });
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  async sourceStatus(): Promise<{ sources: RepoSourceStatus[]; latestCursor: string; lastCycleAt: string | null }> {
    const [countRows, cursorRow, lastCycleRow] = await Promise.all([
      this.db.prepare("SELECT source, COUNT(*) AS n, MAX(updated_at) AS latest FROM items WHERE archived_at IS NULL GROUP BY source").all<{ source: string; n: number; latest?: string | null }>(),
      this.db.prepare("SELECT MAX(seq) AS latest FROM changes").first<{ latest: number | null }>(),
      this.db.prepare("SELECT value_json FROM settings WHERE key = 'last_cycle'").first<{ value_json: string }>(),
    ]);
    const counts = new Map(countRows.results.map((row) => [row.source, row.n]));
    const latestUpdated = new Map(countRows.results.map((row) => [row.source, row.latest ?? null]));
    const cycle: StoredCycle = lastCycleRow ? JSON.parse(lastCycleRow.value_json) : {};
    const bySource = new Map((cycle.sources ?? []).map((source) => [source.plugin, source]));
    const ids = new Set([...counts.keys(), ...bySource.keys()]);
    const sources = [...ids]
      .sort()
      .map((id) => {
        const sync = bySource.get(id);
        const lastError = sync?.lastError ?? null;
        const lastOkAt =
          sync?.lastOkAt !== undefined
            ? sync.lastOkAt
            : lastError
              ? latestUpdated.get(id) ?? null
              : !sync && latestUpdated.get(id)
                ? latestUpdated.get(id)!
                : undefined;
        const failingSince = sync?.failingSince !== undefined ? sync.failingSince : lastError ? (sync?.lastSyncAt ?? null) : undefined;
        return {
          id,
          label: sourceLabel(id),
          lastSyncAt: sync?.lastSyncAt ?? null,
          ...(lastOkAt !== undefined ? { lastOkAt } : {}),
          ...(failingSince !== undefined ? { failingSince } : {}),
          lastError,
          items: counts.get(id) ?? 0,
        };
      });
    return { sources, latestCursor: String(cursorRow?.latest ?? 0), lastCycleAt: cycle.at ?? null };
  }
}
