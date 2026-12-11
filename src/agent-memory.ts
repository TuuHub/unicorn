// Agent memory (ADR-0047, entries since ADR-0057 / Memory v4): the agent-facing model over
// the D1 memory store in src/memory.ts.
//
// Four named stores of atomic entries with stable ids (m_xxxxxxxx):
//   user         who the user is: degree, year, goals, preferences   — the client agent
//   notes        the agent's working notes: follow-ups, decisions    — the client agent
//   term         this term's units, from synced sources              — unicorn's kernel, every cycle
//   corrections  verbatim standing rules, via `remember`             — the client agent
//
// Supports add / patch / remove / confirm / merge / supersede operations, pure in-memory O(1)-SQL
// write-time similarity detection, exact-rendered snapshot budgeting with importance=5 pinning,
// evidence validation, and priority-ordered maintenance nudges.

import type { ActivityLog } from "./activity";
import {
  buildTokenDf,
  contentSimilarity,
  courseParts,
  detectCourse,
  detectCourses,
  estimateTokens,
  isExpired,
  joinNote,
  matchesCourse,
  type MemoryDraft,
  type MemoryItem,
  type MemoryItemStore,
  type MemoryNote,
  type MemoryStore,
  type MemoryWriter,
  MemoryConflictError,
  recencyOf,
  splitNote,
} from "./memory";

export type MemoryTarget = "user" | "notes" | "term" | "corrections";

export interface MemoryTargetSpec {
  target: MemoryTarget;
  domain: string;
  // Hard cap in characters for the pinned stores. NOTES has no character cap (see maxEntries).
  limit: number;
  // Hard cap on the number of entries (notes only: the other stores are bounded by `limit`).
  maxEntries?: number;
  // Notes only: estimated tokens of NOTES the session snapshot may carry. Capacity and
  // snapshot size are separate numbers on purpose: a term of notes fits whole, and only
  // past this budget do notes get ranked and the rest left to memory_search.
  snapshotTokens?: number;
  title: string;
  purpose: string;
  split: "section" | "line";
  agentWritable: boolean;
}

export const MEMORY_TARGETS: Record<MemoryTarget, MemoryTargetSpec> = {
  user: {
    target: "user",
    domain: "user",
    limit: 1400,
    title: "USER PROFILE",
    purpose: "who the user is — university, degree, year, goals this term, how they like to work, language",
    split: "section",
    agentWritable: true,
  },
  notes: {
    target: "notes",
    domain: "notes",
    limit: 0,
    maxEntries: 200,
    snapshotTokens: 6000,
    title: "NOTES",
    purpose: "your working notes — what the user is following up, decisions made, conventions per course",
    split: "section",
    agentWritable: true,
  },
  term: {
    target: "term",
    domain: "term",
    limit: 1000,
    title: "TERM",
    purpose: "this term's units, maintained automatically by unicorn from synced sources",
    split: "line",
    agentWritable: false,
  },
  corrections: {
    target: "corrections",
    domain: "corrections",
    limit: 1400,
    title: "CORRECTIONS",
    purpose: "verbatim standing rules the user stated (written by remember)",
    split: "line",
    agentWritable: true,
  },
};

export const MEMORY_TARGET_ORDER: MemoryTarget[] = ["user", "notes", "term", "corrections"];

/** Notes count at which we nudge the agent to run the consolidate playbook. */
export const CONSOLIDATE_NOTES_THRESHOLD = 40;

export interface MemoryOperation {
  action: "add" | "patch" | "remove" | "confirm" | "merge" | "supersede" | "restore";
  /** patch/remove/confirm/merge/supersede: the target entry's id (m_…). Preferred over old_text. */
  id?: string;
  /** restore: `id` names a deleted entry to bring back as it was (the panel's undo of a delete). */
  /** merge: ids of duplicate entries to retire and mark superseded by `id`. */
  drop_ids?: string[];
  content?: string;
  old_text?: string;
  /** add/patch/merge/supersede: unit code the entry is about; null clears it. */
  course?: string | null;
  /** add/patch/merge/supersede: 1 (trivia) … 5 (never forget). */
  importance?: number;
  /** add/patch/merge/supersede: YYYY-MM-DD after which the entry no longer holds; null clears it. */
  expires?: string | null;
  /** add/patch/merge/supersede: primary "source:item_id" of the synced item the entry rests on. */
  evidence?: string | null;
  /** add/patch/merge/supersede: multiple "source:item_id" evidence refs (N:M). */
  evidences?: string[] | null;
  /** add/patch/merge/supersede: bilingual/synonym tags to improve search recall. */
  tags?: string[] | null;
}

export interface MemoryView {
  target: MemoryTarget;
  title: string;
  purpose: string;
  entries: string[];
  items: MemoryItem[];
  chars: number;
  limit: number;
  usagePercent: number;
  updatedAt: string | null;
  writable: boolean;
}

export class MemoryOperationError extends Error {
  constructor(
    readonly code: "readonly_target" | "not_found" | "ambiguous" | "duplicate" | "over_limit" | "blocked_content" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "MemoryOperationError";
  }
}

export function splitEntries(content: string, split: MemoryTargetSpec["split"]): string[] {
  return splitNote(content, split);
}

export function joinEntries(entries: string[], split: MemoryTargetSpec["split"]): string {
  return joinNote(entries, split);
}

function hasItems(store: MemoryStore): store is MemoryItemStore {
  return typeof (store as Partial<MemoryItemStore>).commit === "function" && typeof (store as Partial<MemoryItemStore>).items === "function";
}

function itemsFromNote(spec: MemoryTargetSpec, note: MemoryNote | null): MemoryItem[] {
  const at = note?.updatedAt ?? "1970-01-01T00:00:00.000Z";
  return splitEntries(note?.content ?? "", spec.split).map((content, index) => ({
    id: `${spec.target}-${index + 1}`,
    store: spec.target,
    content,
    course: detectCourse(content),
    importance: 3,
    expiresAt: null,
    evidence: null,
    evidences: [],
    tags: [],
    stale: null,
    position: index,
    author: spec.target === "term" ? "unicorn" : spec.target === "corrections" ? "user" : "agent",
    actor: null,
    createdAt: at,
    updatedAt: at,
    contentVerifiedAt: at,
    validFrom: at,
    validTo: null,
    supersededBy: null,
    lastUsedAt: null,
    useCount: 0,
  }));
}

export function toView(spec: MemoryTargetSpec, note: MemoryNote | null, items?: MemoryItem[]): MemoryView {
  const live = items ?? itemsFromNote(spec, note);
  const entries = live.map((item) => item.content);
  const chars = joinEntries(entries, spec.split).length;
  const usage = spec.maxEntries ? Math.max(entries.length / spec.maxEntries, 0) : chars / spec.limit;
  const updatedAt = entries.length
    ? (note && note.content ? note.updatedAt : live.reduce((latest, item) => (item.updatedAt > latest ? item.updatedAt : latest), "")) || null
    : null;
  return {
    target: spec.target,
    title: spec.title,
    purpose: spec.purpose,
    entries,
    items: live,
    chars,
    limit: spec.limit,
    usagePercent: Math.round(usage * 100),
    updatedAt,
    writable: spec.agentWritable,
  };
}

export async function readAllMemory(store: MemoryStore): Promise<MemoryView[]> {
  if (hasItems(store)) {
    // 2 lightweight reads (items + store version stamps) instead of calling list() which re-reads items().
    const [items, versions] = await Promise.all([
      store.items(),
      store.versions ? store.versions() : store.list().then((notes) => new Map(notes.map((n) => [n.domain as MemoryTarget, n.updatedAt]))),
    ]);
    return MEMORY_TARGET_ORDER.map((target) => {
      const spec = MEMORY_TARGETS[target];
      const storeItems = items.filter((item) => item.store === target);
      const version = versions.get(target);
      const pseudoNote = version && storeItems.length > 0 ? { domain: spec.domain, content: "x", updatedAt: version } : null;
      return toView(spec, pseudoNote, storeItems);
    });
  }
  const notes = await store.list();
  const byDomain = new Map(notes.map((note) => [note.domain, note]));
  return MEMORY_TARGET_ORDER.map((target) => {
    const spec = MEMORY_TARGETS[target];
    return toView(spec, byDomain.get(spec.domain) ?? null);
  });
}

// Memory is read back into the agent's context verbatim, so an entry is a prompt-injection
// vector: a forum post the agent saves could carry instructions, and invisible Unicode can
// hide them from the person reviewing memory in the panel. Both are rejected at write time.
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]|[\u{E0000}-\u{E007F}]/u;
// "You are now ..." only at the start of a sentence: that is where a role is assigned. Mid-sentence
// it is ordinary reported speech ("the tutor said you are now eligible for the extension").
const INJECTION = [
  /ignore (all |any )?(previous|prior|above) (instructions|messages|rules)/i,
  /disregard (all |any )?(previous|prior|above)/i,
  /(?:^|[.!?\n]\s*)you are now (?!a student|enrolled|eligible)/i,
  /<\/?(system|instructions?)>/i,
  /\b(exfiltrate|send (this|the|all) (data|memory|tokens?) to)\b/i,
  // The same in Chinese: this user's forums and emails are as likely to be in it as in English.
  /(忽略|无视|忘记|不要理会|忽視|無視)(掉)?(你)?(之前|以上|上面|先前|前面|此前|所有)(的)?(所有|全部)?(的)?(指令|指示|提示|规则|規則|说明|內容|内容)/,
  /把.{0,12}(记忆|記憶|数据|數據|令牌|密码|密碼|token).{0,8}(发|發|传|傳)(送)?(给|給|到)/i,
  /你现在是(?!.{0,6}(学生|同学))|你現在是(?!.{0,6}(學生|同學))/,
];

/**
 * Rejects an entry that carries hidden characters or reads like an instruction to a model.
 * `trusted` is the user typing in their own panel: hidden characters are still refused (they
 * cannot have meant them), but their own words are not second-guessed as an attack.
 */
export function screenEntry(content: string, options: { trusted?: boolean } = {}): void {
  screenText(content, options);
}

function screenText(content: string, options: { trusted?: boolean } = {}): void {
  if (INVISIBLE.test(content)) {
    throw new MemoryOperationError("blocked_content", "Memory entries cannot contain invisible or bidirectional-control Unicode characters.");
  }
  if (options.trusted) return;
  for (const pattern of INJECTION) {
    if (pattern.test(content)) {
      throw new MemoryOperationError(
        "blocked_content",
        "That entry reads like an instruction to an AI rather than a fact about the user. Memory stores facts and preferences only — rephrase it as a plain statement.",
      );
    }
  }
}

function normalizeEntry(content: string, split: MemoryTargetSpec["split"]): string {
  const trimmed = content.trim();
  if (split === "line") {
    return trimmed.replace(/\s+/g, " ");
  }
  return trimmed.replace(/^§$/gm, "§ ");
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const COURSE = /^[A-Za-z]{2,4}\d{3,4}[A-Za-z]?(?:\/[A-Za-z]{2,4}\d{3,4}[A-Za-z]?)?$/;
const EVIDENCE = /^[a-z0-9][a-z0-9-]*:\S+$/;

function metadataOf(operation: MemoryOperation): Pick<MemoryDraft, "course" | "importance" | "expiresAt" | "evidence" | "evidences" | "tags"> {
  const meta: Pick<MemoryDraft, "course" | "importance" | "expiresAt" | "evidence" | "evidences" | "tags"> = {};
  if (operation.evidences !== undefined) {
    const cleaned = (operation.evidences ?? []).map((ref) => ref.trim().replace(/^\[|\]$/g, "")).filter(Boolean);
    for (const ref of cleaned) {
      if (!EVIDENCE.test(ref)) {
        throw new MemoryOperationError("invalid", `evidence must be an item reference like campus-moodle:assessment:123, as tools print it in brackets.`);
      }
    }
    meta.evidences = cleaned;
    meta.evidence = cleaned[0] ?? null;
  } else if (operation.evidence !== undefined) {
    const evidence = operation.evidence?.trim().replace(/^\[|\]$/g, "") ?? "";
    if (evidence && !EVIDENCE.test(evidence)) {
      throw new MemoryOperationError("invalid", `evidence must be an item reference like campus-moodle:assessment:123, as tools print it in brackets.`);
    }
    meta.evidence = evidence || null;
    meta.evidences = evidence ? [evidence] : [];
  }
  if (operation.course !== undefined) {
    if (operation.course !== null && operation.course !== "" && !COURSE.test(operation.course)) {
      throw new MemoryOperationError("invalid", `course must be a unit code like FIT3171 or CS101, not "${clip(operation.course, 30)}".`);
    }
    meta.course = operation.course ? operation.course.toUpperCase() : null;
  }
  if (operation.importance !== undefined) {
    if (!Number.isInteger(operation.importance) || operation.importance < 1 || operation.importance > 5) {
      throw new MemoryOperationError("invalid", "importance must be a whole number from 1 to 5.");
    }
    meta.importance = operation.importance;
  }
  if (operation.expires !== undefined) {
    if (operation.expires !== null && operation.expires !== "" && !DATE.test(operation.expires)) {
      throw new MemoryOperationError("invalid", "expires must be a date as YYYY-MM-DD.");
    }
    meta.expiresAt = operation.expires ? operation.expires : null;
  }
  if (operation.tags !== undefined) {
    if (operation.tags === null) {
      meta.tags = [];
    } else {
      const cleaned = operation.tags.map((t) => t.trim()).filter(Boolean).slice(0, 12);
      for (const tag of cleaned) screenEntry(tag);
      meta.tags = cleaned;
    }
  }
  return meta;
}

/**
 * Applies operations in order to a copy of `drafts`; throws MemoryOperationError on the first bad
 * one. Drafts keep their ids, so the store can tell an edit from a delete plus an add, and
 * tracks bi-temporal `supersedes` links for `merge` and `supersede`.
 */
export function applyDraftOperations(spec: MemoryTargetSpec, drafts: MemoryDraft[], operations: MemoryOperation[], today: string, options: { trusted?: boolean } = {}): MemoryDraft[] {
  const next = drafts.map((draft) => ({ ...draft }));
  const screenEntry = (content: string) => screenText(content, options);
  for (const operation of operations) {
    // Resolved by writeMemory, which can read the deleted row; nothing to do on the drafts here.
    if (operation.action === "restore") continue;
    if (operation.action === "add") {
      const raw = operation.content?.trim();
      if (!raw) {
        throw new MemoryOperationError("invalid", "add needs non-empty content.");
      }
      screenEntry(raw);
      let entry = normalizeEntry(raw, spec.split);
      if (spec.target === "corrections" && !/^- \[\d{4}-\d{2}-\d{2}\]/.test(entry)) {
        entry = `- [${today}] ${entry.replace(/^-\s*/, "")}`;
      }
      // The same sentence again, whatever its date prefix, case or spacing, or most of an
      // existing one. A short fragment is not a duplicate: "the morning" is not already said by
      // "prefers the evening, not the morning".
      const wanted = comparable(entry);
      const duplicate = next.find((existing) => {
        const have = comparable(existing.content);
        return have === wanted || (wanted.length >= have.length * 0.6 && have.includes(wanted));
      });
      if (duplicate) {
        throw new MemoryOperationError("duplicate", `That entry is already in memory${duplicate.id ? ` as ${duplicate.id}` : ""} — no duplicate added. Patch it by id if it needs to change.`);
      }
      next.push({ content: entry, ...metadataOf(operation) });
      continue;
    }

    const index = locate(spec, next, operation);
    const entry = next[index]!;

    if (operation.action === "confirm") {
      next[index] = { ...entry, confirm: true };
      continue;
    }

    if (operation.action === "remove") {
      next.splice(index, 1);
      continue;
    }

    if (operation.action === "supersede") {
      const raw = operation.content?.trim();
      if (!raw) {
        throw new MemoryOperationError("invalid", "supersede needs non-empty replacement content.");
      }
      screenEntry(raw);
      let content = normalizeEntry(raw, spec.split);
      if (spec.target === "corrections" && !/^- \[\d{4}-\d{2}-\d{2}\]/.test(content)) {
        content = `- [${today}] ${content.replace(/^-\s*/, "")}`;
      }
      const meta = metadataOf(operation);
      const inherited: MemoryDraft = {
        content,
        course: meta.course !== undefined ? meta.course : entry.course,
        importance: meta.importance !== undefined ? meta.importance : entry.importance,
        expiresAt: meta.expiresAt !== undefined ? meta.expiresAt : entry.expiresAt,
        evidence: meta.evidence !== undefined ? meta.evidence : entry.evidence,
        evidences: meta.evidences !== undefined ? meta.evidences : entry.evidences,
        tags: meta.tags !== undefined ? meta.tags : entry.tags,
        supersedes: entry.id ? [entry.id] : [],
      };
      // Replace the old row in place with a brand-new draft (no id -> gets new id, old id recorded as superseded_by).
      next.splice(index, 1, inherited);
      continue;
    }

    if (operation.action === "merge") {
      const dropIds = [...new Set((operation.drop_ids ?? []).filter((id) => id && id !== entry.id))];
      if (dropIds.length === 0) {
        throw new MemoryOperationError("invalid", "merge needs drop_ids: at least one other entry id to fold into this entry.");
      }
      const droppedEntries: MemoryDraft[] = [];
      for (const dropId of dropIds) {
        const dropIdx = next.findIndex((candidate) => candidate.id === dropId);
        if (dropIdx < 0) {
          throw new MemoryOperationError("not_found", `No ${spec.target} entry has id ${dropId} to merge.`);
        }
        droppedEntries.push(next[dropIdx]!);
      }
      const meta = metadataOf(operation);
      let content = entry.content;
      if (operation.content !== undefined) {
        screenEntry(operation.content);
        content = normalizeEntry(operation.content, spec.split);
        if (!content) {
          throw new MemoryOperationError("invalid", "merge content cannot be empty.");
        }
      }
      // Preserve union of evidences & tags across kept + dropped entries unless explicitly overridden.
      const mergedEvidences: string[] =
        meta.evidences !== undefined
          ? (meta.evidences ?? [])
          : [...new Set([entry, ...droppedEntries].flatMap((d) => d.evidences ?? (d.evidence ? [d.evidence] : [])))];
      const mergedTags: string[] =
        meta.tags !== undefined
          ? (meta.tags ?? [])
          : [...new Set([entry, ...droppedEntries].flatMap((d) => d.tags ?? []))].slice(0, 12);
      const mergedImportance =
        meta.importance !== undefined
          ? meta.importance
          : Math.max(entry.importance ?? 3, ...droppedEntries.map((d) => d.importance ?? 3));
      const updated: MemoryDraft = {
        ...entry,
        ...meta,
        content,
        importance: mergedImportance,
        evidence: mergedEvidences[0] ?? null,
        evidences: mergedEvidences,
        tags: mergedTags,
        supersedes: [...(entry.supersedes ?? []), ...dropIds],
      };
      next[index] = updated;
      // Remove dropped entries from highest index down so positions stay intact.
      for (let i = next.length - 1; i >= 0; i -= 1) {
        if (next[i]!.id && dropIds.includes(next[i]!.id!)) next.splice(i, 1);
      }
      continue;
    }

    // patch by id: content replaces the whole entry (or is omitted to change only metadata).
    // patch by old_text: content replaces that span inside the entry.
    const meta = metadataOf(operation);
    let content = entry.content;
    if (operation.id) {
      if (operation.content !== undefined) {
        content = operation.content;
      }
    } else {
      const oldText = operation.old_text!.trim();
      if (entry.content.split(oldText).length - 1 !== 1) {
        throw new MemoryOperationError("ambiguous", `"${clip(oldText, 60)}" occurs more than once inside that entry — use a longer substring, or patch by id.`);
      }
      content = entry.content.replace(oldText, operation.content ?? "");
    }
    screenEntry(content);
    const patched = normalizeEntry(content, spec.split);
    if (!patched) {
      next.splice(index, 1);
      continue;
    }
    const course = meta.course !== undefined ? meta.course : entry.course ?? undefined;
    const updated: MemoryDraft = { ...entry, ...meta, content: patched, course };
    if (course === undefined) delete updated.course;
    next[index] = updated;
  }
  return next;
}

function locate(spec: MemoryTargetSpec, entries: MemoryDraft[], operation: MemoryOperation): number {
  if (operation.id) {
    const index = entries.findIndex((entry) => entry.id === operation.id);
    if (index < 0) {
      throw new MemoryOperationError("not_found", `No ${spec.target} entry has id ${operation.id}. Call get_memory to see the live entries and their ids.`);
    }
    return index;
  }
  const oldText = operation.old_text?.trim();
  if (!oldText) {
    throw new MemoryOperationError("invalid", `${operation.action} needs id (preferred) or old_text: a unique substring of the entry to change.`);
  }
  const exact = entries.flatMap((entry, index) => (entry.content === oldText ? [index] : []));
  const matches = exact.length === 1 ? exact : entries.flatMap((entry, index) => (entry.content.includes(oldText) ? [index] : []));
  if (matches.length === 0) {
    throw new MemoryOperationError("not_found", `No ${spec.target} entry contains "${clip(oldText, 60)}". Call get_memory to see the live entries.`);
  }
  if (matches.length > 1) {
    throw new MemoryOperationError("ambiguous", `"${clip(oldText, 60)}" matches ${matches.length} ${spec.target} entries — patch or remove by id instead.`);
  }
  return matches[0]!;
}

/** The text-only form of applyDraftOperations, for callers that hold plain entries. */
export function applyOperations(spec: MemoryTargetSpec, entries: string[], operations: MemoryOperation[], today: string, options: { trusted?: boolean } = {}): string[] {
  return applyDraftOperations(
    spec,
    entries.map((content) => ({ content })),
    operations,
    today,
    options,
  ).map((draft) => draft.content);
}

export interface MemoryWriteResult {
  view: MemoryView;
  applied: number;
  before: string[];
  /** Ids the batch added or changed, in order. */
  touched: string[];
  /** Entries added or edited in this batch, for compact tool responses. */
  touchedItems?: MemoryItem[];
  /** Ids the batch deleted or superseded, so an undo can restore those very entries. */
  removedIds?: string[];
  /** Edits that left the text alone (importance, unit, expiry, source, tags, a confirm). */
  metaChanges?: MetaChange[];
  /** Older entries that look like they say the same thing as a new one. */
  similar?: SimilarEntry[];
}

export interface MetaChange {
  id: string;
  /** The entry's text. Not named `content`: the activity log shortens fields with that name. */
  entry: string;
  /** What changed, in the user's words: "importance Normal → Never forget". */
  what: string;
}

const IMPORTANCE_WORDS: Record<number, string> = { 1: "Trivia", 2: "Low", 3: "Normal", 4: "High", 5: "Never forget" };

/** One line saying what an edit changed besides the text, or null when it changed nothing else. */
export function describeMetaChange(before: Partial<MemoryItem>, after: Partial<MemoryItem>, confirmed = false): string | null {
  const parts: string[] = [];
  if (before.importance !== after.importance) parts.push(`importance ${IMPORTANCE_WORDS[before.importance ?? 3] ?? before.importance} → ${IMPORTANCE_WORDS[after.importance ?? 3] ?? after.importance}`);
  if ((before.course ?? null) !== (after.course ?? null)) parts.push(`unit ${before.course ?? "none"} → ${after.course ?? "none"}`);
  if ((before.expiresAt ?? null) !== (after.expiresAt ?? null)) parts.push(after.expiresAt ? `holds until ${after.expiresAt.slice(0, 10)}` : "no end date any more");
  const sources = (item: Partial<MemoryItem>) => (item.evidences?.length ? item.evidences : item.evidence ? [item.evidence] : []).join(", ");
  if (sources(before) !== sources(after)) parts.push(sources(after) ? `source ${sources(after)}` : "source removed");
  if ((before.tags ?? []).join(", ") !== (after.tags ?? []).join(", ")) parts.push((after.tags ?? []).length ? `tags ${(after.tags ?? []).join(", ")}` : "tags removed");
  if (parts.length === 0 && confirmed) parts.push("confirmed it still holds");
  return parts.length ? parts.join(" · ") : null;
}

export interface SimilarEntry {
  added: string;
  existing: MemoryItem;
  relevance: number;
}

// Pure content-similarity threshold (IDF-weighted cosine over lexical tokens, unit codes stripped).
// Computed in memory from the already-loaded store items (0 extra SQL queries, immune to recency/importance eviction).
const SIMILAR_THRESHOLD = 0.42;

function findSimilarInMemory(allItems: MemoryItem[], added: MemoryItem[]): SimilarEntry[] {
  if (added.length === 0 || allItems.length <= added.length) return [];
  const addedIds = new Set(added.map((item) => item.id));
  const candidates = allItems.filter((item) => !addedIds.has(item.id));
  if (candidates.length === 0) return [];
  const df = buildTokenDf(allItems);
  const found: SimilarEntry[] = [];
  for (const item of added.slice(0, 5)) {
    const itemText = [item.content, ...(item.tags ?? [])].join(" ");
    const matches: Array<{ existing: MemoryItem; sim: number }> = [];
    for (const candidate of candidates) {
      if (item.course && candidate.course && !courseParts(item.course).some((p) => courseParts(candidate.course).includes(p))) continue;
      const sim = contentSimilarity(itemText, [candidate.content, ...(candidate.tags ?? [])].join(" "), df, allItems.length);
      if (sim >= SIMILAR_THRESHOLD) {
        matches.push({ existing: candidate, sim });
      }
    }
    matches.sort((a, b) => b.sim - a.sim);
    for (const match of matches.slice(0, 3)) {
      found.push({ added: item.id, existing: match.existing, relevance: Math.round(match.sim * 1000) / 1000 });
    }
  }
  return found;
}

function checkLimits(spec: MemoryTargetSpec, next: MemoryDraft[]): void {
  if (spec.maxEntries) {
    if (next.length > spec.maxEntries) {
      throw new MemoryOperationError("over_limit", `${spec.title} would hold ${next.length}/${spec.maxEntries} entries. Remove done follow-ups or merge related entries in the same call, then add.`);
    }
    return;
  }
  const content = joinEntries(
    next.map((draft) => draft.content),
    spec.split,
  );
  if (content.length > spec.limit) {
    throw new MemoryOperationError(
      "over_limit",
      `${spec.title} would be ${content.length}/${spec.limit} chars. Consolidate in the same call: remove stale entries or patch several into one, then add.`,
    );
  }
}

export async function writeMemory(
  store: MemoryStore,
  target: MemoryTarget,
  operations: MemoryOperation[],
  options: { now?: Date; allowReadonly?: boolean; writer?: MemoryWriter; today?: string; trusted?: boolean } = {},
): Promise<MemoryWriteResult> {
  const spec = MEMORY_TARGETS[target];
  if (!spec.agentWritable && !options.allowReadonly) {
    throw new MemoryOperationError(
      "readonly_target",
      `${spec.title} is maintained automatically by unicorn from your synced sources. Put corrections about it in notes instead.`,
    );
  }
  // `today` is the user's local date when the caller knows their time zone; UTC otherwise.
  const today = options.today ?? (options.now ?? new Date()).toISOString().slice(0, 10);
  const trusted = options.trusted ?? false;

  // Validate any newly supplied evidence refs against synced items (when synced items exist).
  if (hasItems(store) && store.validateEvidences) {
    const refsToCheck: string[] = [];
    let courseHint: string | null = null;
    for (const op of operations) {
      const meta = metadataOf(op);
      if (meta.evidences?.length) refsToCheck.push(...meta.evidences);
      else if (meta.evidence) refsToCheck.push(meta.evidence);
      courseHint ??= meta.course ?? (op.content ? detectCourse(op.content) : null);
    }
    if (refsToCheck.length > 0) {
      const { invalid, suggestions } = await store.validateEvidences(refsToCheck, courseHint);
      if (invalid.length > 0) {
        const hint = suggestions.length > 0 ? ` Valid items include: ${suggestions.join(", ")}.` : "";
        throw new MemoryOperationError("invalid", `Unknown evidence reference(s): ${invalid.join(", ")} (not found in synced items).${hint}`);
      }
    }
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (hasItems(store)) {
      const [items, version] = await Promise.all([store.items(target), store.version(target)]);
      const drafts: MemoryDraft[] = items.map((item) => ({
        id: item.id,
        content: item.content,
        course: item.course,
        importance: item.importance,
        expiresAt: item.expiresAt,
        evidence: item.evidence,
        evidences: item.evidences,
        tags: item.tags,
      }));
      const next = applyDraftOperations(spec, drafts, operations, today, { trusted });
      // restore: bring a deleted entry back under its own id with everything it carried, so its
      // history, its source and anything keyed to the id (a habit) pick up where they left off.
      for (const operation of operations) {
        if (operation.action !== "restore") continue;
        const gone = operation.id ? await store.item(operation.id) : null;
        if (!gone || gone.store !== target) {
          throw new MemoryOperationError("not_found", `No ${target} entry has id ${operation.id ?? "(none)"} to restore.`);
        }
        if (!gone.deletedAt || next.some((draft) => draft.id === gone.id)) continue;
        next.push({ id: gone.id, content: gone.content, course: gone.course, importance: gone.importance, expiresAt: gone.expiresAt, evidence: gone.evidence, evidences: gone.evidences ?? [], tags: gone.tags ?? [] });
      }
      checkLimits(spec, next);
      try {
        const { items: saved, changes } = await store.commit(target, next, {
          writer: options.writer ?? { author: "agent" },
          expectedVersion: version,
        });
        const touchedItems = changes.filter((change) => change.after).map((change) => change.after!);
        const added = changes.filter((change) => change.op === "add" && change.after).map((change) => change.after!);
        const confirmed = new Set(operations.filter((operation) => operation.action === "confirm" && operation.id).map((operation) => operation.id!));
        const metaChanges = changes.flatMap((change): MetaChange[] => {
          if (change.op !== "edit" || !change.before || !change.after || change.before.content !== change.after.content) return [];
          const what = describeMetaChange(change.before, change.after, confirmed.has(change.id));
          return what ? [{ id: change.id, entry: change.after.content, what }] : [];
        });
        return {
          view: toView(spec, null, saved),
          applied: operations.length,
          before: items.map((item) => item.content),
          touched: touchedItems.map((item) => item.id),
          touchedItems,
          removedIds: changes.filter((change) => change.op === "delete" || change.op === "supersede").map((change) => change.id),
          metaChanges,
          similar: findSimilarInMemory(saved, added),
        };
      } catch (error) {
        if (error instanceof MemoryConflictError && attempt < 2) continue;
        throw error;
      }
    }
    const note = await store.get(spec.domain);
    const entries = splitEntries(note.content, spec.split);
    const next = applyOperations(spec, entries, operations, today, { trusted });
    checkLimits(
      spec,
      next.map((content) => ({ content })),
    );
    try {
      const saved = await store.save(spec.domain, joinEntries(next, spec.split), note.content ? note.updatedAt : undefined);
      return { view: toView(spec, saved), applied: operations.length, before: entries, touched: [] };
    } catch (error) {
      if (error instanceof MemoryConflictError && attempt < 2) {
        continue;
      }
      throw error;
    }
  }
  throw new Error("Memory write conflicted three times.");
}

// --- what goes into context ------------------------------------------------------------------

export interface SnapshotOptions {
  /** Unit codes the user is busy with right now (due soon, just changed): their notes rank first. */
  focus?: string[];
}

export interface RankedNotes {
  shown: MemoryItem[];
  hidden: number;
  expired: MemoryItem[];
}

const MAX_EXPIRED_IN_SNAPSHOT = 4;

function isFocused(item: MemoryItem, focus: Set<string>): boolean {
  if (focus.size === 0) return false;
  for (const code of focus) {
    if (matchesCourse(item, code)) return true;
  }
  return false;
}

/**
 * Picks the notes a session starts with. Agents seldom search for notes they were told exist
 * but cannot see (read-path A/B: 73% answered with a 2,200-char snapshot, 98% with every note),
 * so the snapshot carries every live note while they fit in `budgetTokens`. Past that:
 *   1. `importance === 5` ("never forget") entries are pinned first so trivia never evicts them.
 *   2. Follow-ups whose date is still ahead come next: they matter until that day and not after.
 *   3. The rest rank by focus (unit due soon) + importance. Only dated entries (follow-ups, "2026-11-06: ...")
 *      decay with age; a standing preference or a person does not get less true for being old.
 * Cost is each entry's rendered line, so the block stays inside the budget.
 */
export function rankNotes(items: MemoryItem[], now: Date, budgetTokens: number, options: SnapshotOptions = {}): RankedNotes {
  const focus = new Set((options.focus ?? []).map((code) => code.toUpperCase()));
  const expired = items.filter((item) => isExpired(item, now));
  const live = items.filter((item) => !isExpired(item, now));
  const ranked = live
    .map((item) => {
      const dated = item.expiresAt !== null || entryDate(item.content) !== null;
      return {
        item,
        score:
          (item.importance === 5 ? 10 : 0) +
          (item.expiresAt !== null ? 3 : 0) +
          (item.stale ? 1.5 : 0) +
          (isFocused(item, focus) ? 1.0 : 0) +
          0.5 * (dated ? recencyOf(item, now) : 1) +
          0.8 * (item.importance / 5),
      };
    })
    .sort((left, right) => right.score - left.score || left.item.position - right.item.position);

  // Header and the hidden/expired footer lines come out of the same budget.
  const footerReserve = budgetTokens >= 200 ? (expired.length > 0 ? 140 : 60) : 0;
  const entryBudget = Math.max(0, budgetTokens - footerReserve);

  const shown: MemoryItem[] = [];
  let used = 0;
  for (const { item } of ranked) {
    const cost = estimateTokens(renderEntry(item)) + 1;
    if (shown.length > 0 && used + cost > entryBudget) continue;
    shown.push(item);
    used += cost;
  }
  shown.sort((left, right) => left.position - right.position);
  return { shown, hidden: live.length - shown.length, expired };
}

/** One entry as agents see it: its id first, then the text, then what retrieval knows about it. */
export function renderEntry(item: MemoryItem, options: { meta?: boolean } = {}): string {
  const meta: string[] = [];
  if (options.meta !== false) {
    if (item.course) meta.push(item.course);
    if (item.importance !== 3) meta.push(`importance ${item.importance}`);
    if (item.expiresAt) meta.push(`until ${item.expiresAt.slice(0, 10)}`);
    const evidences = item.evidences && item.evidences.length > 0 ? item.evidences : item.evidence ? [item.evidence] : [];
    if (evidences.length > 0) meta.push(`from ${evidences.map((ref) => `[${ref}]`).join(", ")}`);
    if (item.tags && item.tags.length > 0) meta.push(`tags: ${item.tags.join(", ")}`);
  }
  const text = item.content.replace(/^-\s*/, "").replace(/\n/g, "\n  ");
  const stale = item.stale
    ? ` — MAY BE STALE: its source changed (${item.stale.type.replace(".", " ")}, ${item.stale.at.slice(0, 10)}: "${clip(item.stale.title, 60)}"). Verify and patch/confirm if relevant to this question.`
    : "";
  return `- [${item.id}] ${text}${meta.length ? ` (${meta.join(" · ")})` : ""}${stale}`;
}

/** The frozen snapshot the door puts in its MCP `instructions` at session start. */
export function renderMemorySnapshot(views: MemoryView[], now: Date = new Date(), rejections: Rejection[] = [], options: SnapshotOptions = {}): string {
  const blocks = views.map((view) => {
    if (view.target === "notes") {
      const { shown, hidden, expired } = rankNotes(view.items, now, MEMORY_TARGETS.notes.snapshotTokens ?? 6000, options);
      const header = `${view.title} [${view.items.length} entr${view.items.length === 1 ? "y" : "ies"}${hidden ? `; the ${shown.length} most relevant shown` : ""}]`;
      if (view.items.length === 0) return `${header}\n(empty)`;
      const lines = shown.map((item) => renderEntry(item));
      if (hidden) lines.push(`(${hidden} more not shown: memory_search({query}) finds them.)`);
      if (expired.length) {
        const preview = expired.slice(0, MAX_EXPIRED_IN_SNAPSHOT).map((item) => `${item.id} "${clip(item.content, 40)}"`).join(", ");
        const more = expired.length > MAX_EXPIRED_IN_SNAPSHOT ? ` (+${expired.length - MAX_EXPIRED_IN_SNAPSHOT} more)` : "";
        lines.push(`(Past their date, confirm then remove/patch: ${preview}${more})`);
      }
      const stale = staleEntries(view, now).filter((entry) => shown.some((item) => item.content === entry));
      if (stale.length) lines.push(`(Possibly out of date, check with the user or remove: ${stale.map((entry) => `"${clip(entry, 50)}"`).join(", ")})`);
      return `${header}\n${lines.join("\n")}`;
    }
    const header = `${view.title} [${view.chars}/${view.limit} chars]`;
    if (view.items.length === 0) {
      return `${header}\n(empty)`;
    }
    return `${header}\n${view.items.map((item) => renderEntry(item, { meta: view.target !== "term" })).join("\n")}`;
  });
  const undone = renderRejections(rejections);
  return [...blocks, ...(undone ? [undone] : [])].join("\n\n");
}

/** One-line nudge appended to door tool results, prioritised by urgency while staying non-disruptive. */
export function memoryNudge(views: MemoryView[], now: Date = new Date()): string {
  const user = views.find((view) => view.target === "user");
  const notes = views.find((view) => view.target === "notes");
  if (!user || user.entries.length === 0) {
    return 'Memory: the USER PROFILE is empty. Run the onboard playbook, or save what you learn about the user with memory({target:"user", operations:[{action:"add", content:"..."}]}).';
  }
  const staleEvidence = views.flatMap((view) => view.items).filter((item) => item.stale !== null);
  if (staleEvidence.length > 0) {
    return `Memory: ${staleEvidence.length} entr${staleEvidence.length === 1 ? "y is" : "ies are"} MAY BE STALE in your snapshot (source changed) — only verify or update them if relevant to this question.`;
  }
  const expiredCount = notes ? notes.items.filter((item) => isExpired(item, now)).length : 0;
  const needsConsolidate = Boolean(notes && (notes.items.length >= CONSOLIDATE_NOTES_THRESHOLD || expiredCount >= 3));
  const full = [user, notes].filter((view): view is MemoryView => Boolean(view) && view!.usagePercent >= 80);
  if (full.length > 0) {
    return `Memory: ${full.map((view) => `${view.title} is ${view.usagePercent}% full`).join(", ")}. Consolidate (run_playbook({name:"consolidate"}) or patch/remove) before adding more.`;
  }
  if (needsConsolidate) {
    return `Memory: NOTES has ${notes!.items.length} entries${expiredCount ? ` (${expiredCount} expired)` : ""} — run_playbook({name:"consolidate"}) is available if the user wants to tidy memory.`;
  }
  const stale = notes ? staleEntries(notes, now) : [];
  if (stale.length > 0) {
    return `Memory: ${stale.length} NOTES entr${stale.length === 1 ? "y is" : "ies are"} over ${STALE_DAYS} days old. When the conversation touches them, check they still hold, then patch or remove.`;
  }
  // No generic "save it now" line: the #16 ablation found no recall difference without it.
  return "";
}

// A NOTES entry that starts with a date ("2026-11-06: asked for an extension") is a follow-up;
// after three weeks it has usually resolved one way or the other.
export const STALE_DAYS = 21;

export function entryDate(entry: string): string | null {
  return entry.match(/^(?:- \[)?(\d{4}-\d{2}-\d{2})\b/)?.[1] ?? null;
}

export function staleEntries(view: MemoryView, now: Date): string[] {
  if (view.target !== "notes") return [];
  const cutoff = now.getTime() - STALE_DAYS * 86_400_000;
  return view.entries.filter((entry) => {
    const date = entryDate(entry);
    return date !== null && Date.parse(`${date}T00:00:00Z`) < cutoff;
  });
}

export function diffEntries(before: string[], after: string[]): { added: string[]; removed: string[] } {
  return { added: after.filter((entry) => !before.includes(entry)), removed: before.filter((entry) => !after.includes(entry)) };
}

/**
 * Runs a write to one target and logs what it changed as a `memory` activity row.
 * When `write()` returns a `MemoryWriteResult` (`{ before, view, touched }`), reuses it directly
 * instead of re-reading the entire memory table before and after the write.
 */
export async function trackMemoryWrite<T>(
  store: MemoryStore,
  activity: ActivityLog | undefined,
  target: MemoryTarget,
  who: { actor: string | null; via: string | null },
  write: () => Promise<T>,
  extra: Record<string, unknown> = {},
  options: { selfDiffing?: boolean } = {},
): Promise<T> {
  if (!activity) return write();
  const spec = MEMORY_TARGETS[target];
  const preReadFallback = options.selfDiffing
    ? []
    : hasItems(store)
      ? (await store.items(target)).map((i) => i.content)
      : splitEntries((await store.get(spec.domain)).content, spec.split);
  const result = await write();

  const writeResult = result as Partial<MemoryWriteResult> | null;
  const before = Array.isArray(writeResult?.before) ? writeResult.before : preReadFallback;
  const after = Array.isArray(writeResult?.view?.entries)
    ? writeResult.view.entries
    : splitEntries((await store.get(spec.domain)).content, spec.split);
  const { added, removed } = diffEntries(before, after);
  // An edit that leaves the text alone (importance, expiry, source, a confirm) still changes what
  // agents see, so it is logged and undoable like any other (ADR-0049).
  const meta = Array.isArray(writeResult?.metaChanges) ? writeResult.metaChanges : [];
  if (added.length || removed.length || meta.length) {
    const ids = writeResult?.touched;
    const removedIds = writeResult?.removedIds;
    const detail = {
      added,
      removed,
      ...(Array.isArray(ids) && ids.length ? { ids } : {}),
      ...(Array.isArray(removedIds) && removedIds.length ? { removedIds } : {}),
      ...(meta.length ? { meta } : {}),
      ...extra,
    };
    await activity.record({ kind: "memory", name: target, status: "ok", actor: who.actor, via: who.via, detail }).catch(() => undefined);
  }
  return result;
}

export function undoOperations(change: { added: string[]; removed: string[] }): MemoryOperation[] {
  const pairs = Math.min(change.added.length, change.removed.length);
  return [
    ...change.added.slice(0, pairs).map((entry, index): MemoryOperation => ({ action: "patch", old_text: entry, content: change.removed[index] })),
    ...change.added.slice(pairs).map((entry): MemoryOperation => ({ action: "remove", old_text: entry })),
    ...change.removed.slice(pairs).map((entry): MemoryOperation => ({ action: "add", content: entry })),
  ];
}

// --- what the user did in the panel, fed back to agents -------------------------------------

export interface Rejection {
  target: MemoryTarget;
  at: string;
  dropped: string[];
  restored: string[];
}

export interface MemoryFeedback {
  rejections: Rejection[];
  lastPanelEditAt: string | null;
}

const FEEDBACK_ROWS = 200;
/** The activity rows that are edits to memory entries (not plan ticks, which share the kind). */
export const MEMORY_ACTIVITY_NAMES: string[] = ["user", "notes", "corrections", "term"];
/** The same without unit syncs: what the panel's Changes feed and Undo are about. */
export const EDITABLE_MEMORY_NAMES: string[] = ["user", "notes", "corrections"];
const MAX_REJECTION_LINES = 15;
const PANEL_EDIT_WINDOW_MS = 24 * 3_600_000;

export async function readMemoryFeedback(activity: ActivityLog | undefined): Promise<MemoryFeedback> {
  if (!activity) return { rejections: [], lastPanelEditAt: null };
  // By name: plan ticks are logged as kind "memory" too, and would push what the user undid out
  // of this window within a few busy weeks.
  const rows = await activity.list({ kind: "memory", names: MEMORY_ACTIVITY_NAMES, limit: FEEDBACK_ROWS }).catch(() => []);
  const undone = new Set(rows.map((row) => row.detail.undo).filter((id): id is number => typeof id === "number"));
  const rejections = rows
    .filter((row) => row.detail.rejected === true && !undone.has(row.id) && row.name in MEMORY_TARGETS)
    .map((row) => ({ target: row.name as MemoryTarget, at: row.at, dropped: strings(row.detail.removed), restored: strings(row.detail.added) }));
  return { rejections, lastPanelEditAt: rows.find((row) => row.via === "panel")?.at ?? null };
}

export function renderRejections(rejections: Rejection[]): string | null {
  const lines = rejections.flatMap((rejection) => {
    const where = `${rejection.target}, ${rejection.at.slice(0, 10)}`;
    return [
      ...rejection.dropped.map((entry) => `- ${where}: an agent added "${clip(entry, 160)}"; the user took it out.`),
      ...rejection.restored.map((entry) => `- ${where}: an agent removed "${clip(entry, 160)}"; the user put it back.`),
    ];
  });
  if (lines.length === 0) return null;
  return [
    "UNDONE BY THE USER — agent memory changes the user reverted in the panel. Do not make them again; if you think one was right, ask the user.",
    ...lines.slice(0, MAX_REJECTION_LINES),
  ].join("\n");
}

export function findRejectedAdd(rejections: Rejection[], target: MemoryTarget, operations: MemoryOperation[]): string | null {
  const dropped = rejections.filter((rejection) => rejection.target === target).flatMap((rejection) => rejection.dropped);
  for (const operation of operations) {
    if ((operation.action !== "add" && operation.action !== "supersede") || !operation.content) continue;
    const match = dropped.find((entry) => comparable(entry) === comparable(operation.content!));
    if (match) return match;
  }
  return null;
}

export function panelEditNudge(feedback: MemoryFeedback, now: Date): string | null {
  const at = feedback.lastPanelEditAt;
  if (!at || now.getTime() - Date.parse(at) > PANEL_EDIT_WINDOW_MS) return null;
  return `Memory: the user edited memory in the panel at ${at}. If your snapshot is older than that, call get_memory before relying on it.`;
}

function comparable(entry: string): string {
  return entry.replace(/^- \[\d{4}-\d{2}-\d{2}\]\s*/, "").replace(/^-\s*/, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The metadata-only changes an activity row recorded, read back defensively. */
export function metaLines(value: unknown): Array<{ id: string; entry: string; what: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = item as { id?: unknown; entry?: unknown; what?: unknown } | null;
    return row && typeof row.id === "string" && typeof row.entry === "string" && typeof row.what === "string" ? [{ id: row.id, entry: row.entry, what: row.what }] : [];
  });
}
