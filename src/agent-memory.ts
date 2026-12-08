// Agent memory (ADR-0047, entries since ADR-0057): the agent-facing model over the D1 memory
// store in src/memory.ts.
//
// Four named stores of short entries. Every entry is a row with a stable id, so the client agent
// edits and forgets exactly the entry it means: `memory` takes add / patch / remove operations
// addressed by id (or, as before, by a unique substring). Operations apply atomically and retry
// on the store's version check.
//
// The stores, and who writes each:
//   user         who the user is: degree, year, goals, preferences   — the client agent
//   notes        the agent's working notes: follow-ups, decisions    — the client agent
//   term         this term's units, from synced sources              — unicorn's kernel, every cycle
//   corrections  verbatim standing rules, via `remember`             — the client agent
//
// What goes into context is no longer "everything": user, term and corrections are small and
// pinned in full, while notes can grow and are ranked (src/memory.ts: relevance + recency +
// importance), with the snapshot taking the best ones that fit a budget and `memory_search`
// finding the rest.

import type { ActivityLog } from "./activity";
import {
  detectCourse,
  isExpired,
  joinNote,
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
  // Hard cap in characters for pinned stores; for notes, the snapshot budget (notes are ranked).
  limit: number;
  // Hard cap on the number of entries (notes only: the other stores are bounded by `limit`).
  maxEntries?: number;
  title: string;
  purpose: string;
  // "section": entries separated by a line holding only "§" (multi-line entries allowed).
  // "line":    one entry per line — the format `remember` has always written.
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
    limit: 2200,
    maxEntries: 200,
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

export interface MemoryOperation {
  action: "add" | "patch" | "remove" | "confirm";
  /** patch/remove: the entry's id (m_…). Preferred over old_text. */
  id?: string;
  content?: string;
  old_text?: string;
  /** add/patch: the unit code the entry is about; null clears it. Detected from the text when omitted. */
  course?: string | null;
  /** add/patch: 1 (trivia) … 5 (never forget). */
  importance?: number;
  /** add/patch: YYYY-MM-DD after which the entry no longer holds (a follow-up); null clears it. */
  expires?: string | null;
  /** add/patch: "source:item_id" of the synced item the entry rests on (as tools print it in [..]). */
  evidence?: string | null;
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

// A store that only speaks notes (a test double, an older adapter) still gets entry views; its
// entries get positional ids that are only stable within one read.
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
    stale: null,
    position: index,
    author: spec.target === "term" ? "unicorn" : spec.target === "corrections" ? "user" : "agent",
    actor: null,
    createdAt: at,
    updatedAt: at,
    lastUsedAt: null,
    useCount: 0,
  }));
}

export function toView(spec: MemoryTargetSpec, note: MemoryNote | null, items?: MemoryItem[]): MemoryView {
  const live = items ?? itemsFromNote(spec, note);
  const entries = live.map((item) => item.content);
  const chars = joinEntries(entries, spec.split).length;
  const usage = spec.maxEntries ? Math.max(entries.length / spec.maxEntries, 0) : chars / spec.limit;
  const updatedAt = entries.length ? (note && note.content ? note.updatedAt : live.reduce((latest, item) => (item.updatedAt > latest ? item.updatedAt : latest), "")) || null : null;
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
    if (typeof store.itemsAndVersions === "function") {
      const { items, versions } = await store.itemsAndVersions();
      return MEMORY_TARGET_ORDER.map((target) => {
        const spec = MEMORY_TARGETS[target];
        const subset = items.filter((item) => item.store === target);
        const ver = versions.get(target);
        const note: MemoryNote | null =
          subset.length > 0
            ? { domain: spec.domain, content: joinEntries(subset.map((entry) => entry.content), spec.split), updatedAt: ver ?? subset[0]!.updatedAt }
            : null;
        return toView(spec, note, subset);
      });
    }
    const [items, notes] = await Promise.all([store.items(), store.list()]);
    const byDomain = new Map(notes.map((note) => [note.domain, note]));
    return MEMORY_TARGET_ORDER.map((target) => {
      const spec = MEMORY_TARGETS[target];
      return toView(
        spec,
        byDomain.get(spec.domain) ?? null,
        items.filter((item) => item.store === target),
      );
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
const INVISIBLE = /[​-‏‪-‮⁠-⁤﻿]|[\u{E0000}-\u{E007F}]/u;
const INJECTION = [
  /ignore (all |any )?(previous|prior|above) (instructions|messages|rules)/i,
  /disregard (all |any )?(previous|prior|above)/i,
  /you are now (?!a student)/i,
  /<\/?(system|instructions?)>/i,
  /\b(exfiltrate|send (this|the|all) (data|memory|tokens?) to)\b/i,
];

export function screenEntry(content: string): void {
  if (INVISIBLE.test(content)) {
    throw new MemoryOperationError("blocked_content", "Memory entries cannot contain invisible or bidirectional-control Unicode characters.");
  }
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
  // A literal "§" line inside an entry would split it in two on the next read.
  return trimmed.replace(/^§$/gm, "§ ");
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const COURSE = /^[A-Za-z]{3,4}\d{4}[A-Za-z]?$/;

const EVIDENCE = /^[a-z0-9][a-z0-9-]*:\S+$/;

function metadataOf(operation: MemoryOperation): Pick<MemoryDraft, "course" | "importance" | "expiresAt" | "evidence"> {
  const meta: Pick<MemoryDraft, "course" | "importance" | "expiresAt" | "evidence"> = {};
  if (operation.evidence !== undefined) {
    const evidence = operation.evidence?.trim().replace(/^\[|\]$/g, "") ?? "";
    if (evidence && !EVIDENCE.test(evidence)) {
      throw new MemoryOperationError("invalid", `evidence must be an item reference like campus-moodle:assessment:123, as tools print it in brackets.`);
    }
    meta.evidence = evidence || null;
  }
  if (operation.course !== undefined) {
    if (operation.course !== null && operation.course !== "" && !COURSE.test(operation.course)) {
      throw new MemoryOperationError("invalid", `course must be a unit code like FIT3171, not "${clip(operation.course, 30)}".`);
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
  return meta;
}

/**
 * Applies operations in order to a copy of `drafts`; throws MemoryOperationError on the first bad
 * one. Drafts keep their ids, so the store can tell an edit from a delete plus an add.
 */
export function applyDraftOperations(spec: MemoryTargetSpec, drafts: MemoryDraft[], operations: MemoryOperation[], today: string): MemoryDraft[] {
  const next = drafts.map((draft) => ({ ...draft }));
  for (const operation of operations) {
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
      const duplicate = next.find((existing) => existing.content === entry || existing.content.includes(raw));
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
    // Without an explicit course, an entry that had none gets one detected from its new text.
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
  // An exact whole-entry match wins over substring matches, so the panel (which sends the
  // full entry) and an agent quoting a whole short entry never hit "ambiguous".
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
export function applyOperations(spec: MemoryTargetSpec, entries: string[], operations: MemoryOperation[], today: string): string[] {
  return applyDraftOperations(
    spec,
    entries.map((content) => ({ content })),
    operations,
    today,
  ).map((draft) => draft.content);
}

export interface MemoryWriteResult {
  view: MemoryView;
  applied: number;
  before: string[];
  /** Ids the batch added or changed, in order. */
  touched: string[];
  /** Older entries that look like they say the same thing as a new one (mem0's update-vs-add question). */
  similar?: SimilarEntry[];
}

export interface SimilarEntry {
  added: string;
  existing: MemoryItem;
  relevance: number;
}

// The write-time decision mem0 makes with a model ("add, update, or no-op?") is left to the client
// agent, which is a stronger model than anything unicorn would run: unicorn only finds the
// candidates. An entry counts as similar when it shares most of the new entry's trigrams.
const SIMILAR_THRESHOLD = 0.6;

async function similarTo(store: MemoryItemStore, target: MemoryTarget, added: MemoryItem[]): Promise<SimilarEntry[]> {
  const found: SimilarEntry[] = [];
  for (const item of added.slice(0, 5)) {
    const hits = await store.search(item.content, { store: target, limit: 4, includeExpired: true }).catch(() => []);
    for (const hit of hits) {
      if (hit.item.id === item.id || added.some((other) => other.id === hit.item.id)) continue;
      if (hit.relevance >= SIMILAR_THRESHOLD) found.push({ added: item.id, existing: hit.item, relevance: hit.relevance });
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

/**
 * Applies a batch of operations to one target, atomically: either every operation lands or
 * none does. Over-limit batches are rejected (never silently trimmed) so the agent consolidates
 * deliberately — except `corrections`, whose writer (`remember`) has always dropped the oldest
 * line to make room, and keeps doing so via recordCorrection.
 */
export async function writeMemory(
  store: MemoryStore,
  target: MemoryTarget,
  operations: MemoryOperation[],
  options: { now?: Date; allowReadonly?: boolean; writer?: MemoryWriter } = {},
): Promise<MemoryWriteResult> {
  const spec = MEMORY_TARGETS[target];
  if (!spec.agentWritable && !options.allowReadonly) {
    throw new MemoryOperationError(
      "readonly_target",
      `${spec.title} is maintained automatically by unicorn from your synced sources. Put corrections about it in notes instead.`,
    );
  }
  const today = (options.now ?? new Date()).toISOString().slice(0, 10);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (hasItems(store)) {
      const [items, version] = await Promise.all([store.items(target), store.version(target)]);
      const drafts: MemoryDraft[] = items.map((item) => ({ id: item.id, content: item.content, course: item.course, importance: item.importance, expiresAt: item.expiresAt, evidence: item.evidence }));
      const next = applyDraftOperations(spec, drafts, operations, today);
      checkLimits(spec, next);
      try {
        const { items: saved, changes } = await store.commit(target, next, { writer: options.writer ?? { author: "agent" }, expectedVersion: version });
        return {
          view: toView(spec, null, saved),
          applied: operations.length,
          before: items.map((item) => item.content),
          touched: changes.filter((change) => change.after).map((change) => change.id),
          similar: await similarTo(store, target, changes.filter((change) => change.op === "add").map((change) => change.after!)),
        };
      } catch (error) {
        if (error instanceof MemoryConflictError && attempt < 2) continue;
        throw error;
      }
    }
    const note = await store.get(spec.domain);
    const entries = splitEntries(note.content, spec.split);
    const next = applyOperations(spec, entries, operations, today);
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

/**
 * Picks the notes a session starts with: live ones ranked by focus + recency + importance (the
 * same three terms as search, with "relevance" being "about a unit that is due soon"), taken in
 * order until the store's budget is spent. Expired follow-ups are held back and listed.
 */
export function rankNotes(items: MemoryItem[], now: Date, budget: number, options: SnapshotOptions = {}): RankedNotes {
  const focus = new Set((options.focus ?? []).map((code) => code.toUpperCase()));
  const expired = items.filter((item) => isExpired(item, now));
  const live = items.filter((item) => !isExpired(item, now));
  const ranked = live
    .map((item) => ({ item, score: (item.course && focus.has(item.course) ? 1 : 0) + recencyOf(item, now) + item.importance / 5 }))
    .sort((left, right) => right.score - left.score || left.item.position - right.item.position);
  const shown: MemoryItem[] = [];
  let used = 0;
  for (const { item } of ranked) {
    const cost = item.content.length + 16;
    if (shown.length > 0 && used + cost > budget) continue;
    shown.push(item);
    used += cost;
  }
  // Read in the order the agent wrote them, not by score: the ranking decides what, not where.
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
  }
  if (options.meta !== false && item.evidence) meta.push(`from [${item.evidence}]`);
  const text = item.content.replace(/^-\s*/, "").replace(/\n/g, "\n  ");
  const stale = item.stale ? ` — MAY BE STALE: its source changed (${item.stale.type.replace(".", " ")}, ${item.stale.at.slice(0, 10)}: "${clip(item.stale.title, 60)}"). Check it, then patch it or confirm it.` : "";
  return `- [${item.id}] ${text}${meta.length ? ` (${meta.join(" · ")})` : ""}${stale}`;
}

/** The frozen snapshot the door puts in its MCP `instructions` at session start. */
export function renderMemorySnapshot(views: MemoryView[], now: Date = new Date(), rejections: Rejection[] = [], options: SnapshotOptions = {}): string {
  const blocks = views.map((view) => {
    if (view.target === "notes") {
      const { shown, hidden, expired } = rankNotes(view.items, now, view.limit, options);
      const header = `${view.title} — ${view.purpose} [${view.items.length} entr${view.items.length === 1 ? "y" : "ies"}${hidden ? `; the ${shown.length} most relevant shown` : ""}]`;
      if (view.items.length === 0) return `${header}\n(empty)`;
      const lines = shown.map((item) => renderEntry(item));
      if (hidden) lines.push(`(${hidden} more not shown: memory_search({query}) finds them.)`);
      if (expired.length) lines.push(`(Past their date, confirm with the user then remove or patch: ${expired.map((item) => `${item.id} "${clip(item.content, 50)}"`).join(", ")})`);
      const stale = staleEntries(view, now).filter((entry) => shown.some((item) => item.content === entry));
      if (stale.length) lines.push(`(Possibly out of date, check with the user or remove: ${stale.map((entry) => `"${clip(entry, 50)}"`).join(", ")})`);
      return `${header}\n${lines.join("\n")}`;
    }
    const header = `${view.title} — ${view.purpose} [${view.chars}/${view.limit} chars]`;
    if (view.items.length === 0) {
      return `${header}\n(empty)`;
    }
    return `${header}\n${view.items.map((item) => renderEntry(item, { meta: view.target !== "term" })).join("\n")}`;
  });
  const undone = renderRejections(rejections);
  return [...blocks, ...(undone ? [undone] : [])].join("\n\n");
}

/** One-line nudge appended to door tool results, so memory upkeep is never more than a glance away. */
export function memoryNudge(views: MemoryView[], now: Date = new Date()): string {
  const user = views.find((view) => view.target === "user");
  const notes = views.find((view) => view.target === "notes");
  if (!user || user.entries.length === 0) {
    return 'Memory: the USER PROFILE is empty. Run the onboard playbook, or save what you learn about the user with memory({target:"user", operations:[{action:"add", content:"..."}]}).';
  }
  const full = [user, notes].filter((view): view is MemoryView => Boolean(view) && view!.usagePercent >= 80);
  if (full.length > 0) {
    return `Memory: ${full.map((view) => `${view.title} is ${view.usagePercent}% full`).join(", ")}. Consolidate (patch/remove) before adding more.`;
  }
  const stale = notes ? staleEntries(notes, now) : [];
  if (stale.length > 0) {
    return `Memory: ${stale.length} NOTES entr${stale.length === 1 ? "y is" : "ies are"} over ${STALE_DAYS} days old. When the conversation touches them, check they still hold, then patch or remove.`;
  }
  return 'Memory: if this turn taught you something durable (a preference, a follow-up, a decision), save it now with memory({target:"user"|"notes", ...}).';
}

// A NOTES entry that starts with a date ("2026-11-06: asked for an extension") is a follow-up;
// after three weeks it has usually resolved one way or the other.
export const STALE_DAYS = 21;

/** The date an entry opens with, as in "2026-11-06: ..." or a correction's "- [2026-11-06] ...". */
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
 * Runs a write to one target and logs what it changed as a `memory` activity row, so the panel
 * can show who changed which entries and undo it. A write that changed nothing logs nothing.
 */
export async function trackMemoryWrite<T>(
  store: MemoryStore,
  activity: ActivityLog | undefined,
  target: MemoryTarget,
  who: { actor: string | null; via: string | null },
  write: () => Promise<T>,
  extra: Record<string, unknown> = {},
): Promise<T> {
  const spec = MEMORY_TARGETS[target];
  const before = splitEntries((await store.get(spec.domain)).content, spec.split);
  const result = await write();
  if (activity) {
    const after = splitEntries((await store.get(spec.domain)).content, spec.split);
    const { added, removed } = diffEntries(before, after);
    if (added.length || removed.length) {
      const ids = (result as { touched?: unknown } | null)?.touched;
      const detail = { added, removed, ...(Array.isArray(ids) && ids.length ? { ids } : {}), ...extra };
      await activity.record({ kind: "memory", name: target, status: "ok", actor: who.actor, via: who.via, detail }).catch(() => undefined);
    }
  }
  return result;
}

/**
 * The operations that put back what a logged change did. An edit (added and removed side by
 * side) is patched back in place, so the entry keeps its position; the rest is removed or re-added.
 */
export function undoOperations(change: { added: string[]; removed: string[] }): MemoryOperation[] {
  const pairs = Math.min(change.added.length, change.removed.length);
  return [
    ...change.added.slice(0, pairs).map((entry, index): MemoryOperation => ({ action: "patch", old_text: entry, content: change.removed[index] })),
    ...change.added.slice(pairs).map((entry): MemoryOperation => ({ action: "remove", old_text: entry })),
    ...change.removed.slice(pairs).map((entry): MemoryOperation => ({ action: "add", content: entry })),
  ];
}

// --- what the user did in the panel, fed back to agents -------------------------------------

/** One agent change the user undid in the panel. */
export interface Rejection {
  target: MemoryTarget;
  at: string;
  // What an agent wrote that the user took out, and what an agent removed that the user put back.
  dropped: string[];
  restored: string[];
}

export interface MemoryFeedback {
  rejections: Rejection[];
  // The newest panel edit, so a session whose snapshot predates it knows to re-read memory.
  lastPanelEditAt: string | null;
}

const FEEDBACK_ROWS = 200;
const MAX_REJECTION_LINES = 15;
const PANEL_EDIT_WINDOW_MS = 24 * 3_600_000;

/**
 * Reads the panel's undo history from the activity log. An undo of an agent's change is marked
 * `rejected` when it is written (see panel-memory.ts), so the rejection lives exactly as long as
 * the activity row: ACTIVITY_RETENTION_DAYS. Undoing the undo withdraws the rejection.
 */
export async function readMemoryFeedback(activity: ActivityLog | undefined): Promise<MemoryFeedback> {
  if (!activity) return { rejections: [], lastPanelEditAt: null };
  const rows = await activity.list({ kind: "memory", limit: FEEDBACK_ROWS }).catch(() => []);
  const undone = new Set(rows.map((row) => row.detail.undo).filter((id): id is number => typeof id === "number"));
  const rejections = rows
    .filter((row) => row.detail.rejected === true && !undone.has(row.id) && row.name in MEMORY_TARGETS)
    .map((row) => ({ target: row.name as MemoryTarget, at: row.at, dropped: strings(row.detail.removed), restored: strings(row.detail.added) }));
  return { rejections, lastPanelEditAt: rows.find((row) => row.via === "panel")?.at ?? null };
}

/** The block agents read in the snapshot and get_memory; null when nothing was undone. */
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

/** The entry an add would bring back after the user took it out, if any. */
export function findRejectedAdd(rejections: Rejection[], target: MemoryTarget, operations: MemoryOperation[]): string | null {
  const dropped = rejections.filter((rejection) => rejection.target === target).flatMap((rejection) => rejection.dropped);
  for (const operation of operations) {
    if (operation.action !== "add" || !operation.content) continue;
    const match = dropped.find((entry) => comparable(entry) === comparable(operation.content!));
    if (match) return match;
  }
  return null;
}

/** Tells a session whose frozen snapshot may predate a panel edit to re-read memory. */
export function panelEditNudge(feedback: MemoryFeedback, now: Date): string | null {
  const at = feedback.lastPanelEditAt;
  if (!at || now.getTime() - Date.parse(at) > PANEL_EDIT_WINDOW_MS) return null;
  return `Memory: the user edited memory in the panel at ${at}. If your snapshot is older than that, call get_memory before relying on it.`;
}

// A correction's date prefix and spacing don't make two entries different.
function comparable(entry: string): string {
  return entry.replace(/^- \[\d{4}-\d{2}-\d{2}\]\s*/, "").replace(/^-\s*/, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
