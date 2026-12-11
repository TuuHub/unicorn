// Habits unicorn learns from what the student does in the panel (ADR-0058).
//
// Every panel action lands in the activity log (kind "action", via "panel"). After each deadline
// mark and at the end of every sync, a few counting rules read that log and propose a memory entry
// when the same thing has happened often enough: "you hid 3 attendance check-ins in FIT2004",
// "you tick plan tasks on Sunday evenings". No model runs here (ADR-0034). A connected agent can
// look for subtler patterns with the learn-habits playbook and propose through
// memory({propose:true}).
//
// A proposal is a candidate, not memory. The student accepts or rejects it in the panel; accepting
// writes it through writeMemory so it has an id, history and undo. A deadline rule only acts while
// that memory entry is live, so deleting the entry in the panel turns the rule off as well.

import { MEMORY_TARGETS, MemoryOperationError, type MemoryTarget, trackMemoryWrite, writeMemory } from "./agent-memory";
import type { ActivityLog } from "./activity";
import type { MemoryStore } from "./memory";

export type CandidateKind = "deadline.hide" | "deadline.done" | "plan.rhythm" | "agent" | "import";
export type CandidateStatus = "pending" | "accepted" | "rejected";

export interface DeadlineRule {
  course: string | null;
  stem: string;
  example: string;
}

export interface ImportMeta {
  batch: string;
  source: string;
  kind: string;
  course: string | null;
  date: string | null;
  expires: string | null;
  confidence: "stated" | "inferred";
  issues: Array<{ code: string; level: "block" | "warn" | "info"; message: string }>;
  selected: boolean;
  duplicateOf: string | null;
  /** Search tags written with the entry (staff entries carry role words in two languages). */
  tags?: string[];
}

export interface MemoryCandidate {
  id: string;
  /** Set on an accepted import that went to NOTES because its own store was full. */
  movedTo?: MemoryTarget;
  ruleKey: string;
  kind: CandidateKind;
  target: MemoryTarget;
  content: string;
  evidences: string[];
  rule: DeadlineRule | null;
  /** kind "import" only: what the onboarding import knows about the entry (ADR-0061). */
  imported: ImportMeta | null;
  count: number;
  status: CandidateStatus;
  proposedBy: string;
  memoryId: string | null;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
}

export interface CandidateRow {
  id: string;
  rule_key: string;
  kind: string;
  target: string;
  content: string;
  evidence_json: string;
  rule_json: string | null;
  count: number;
  status: string;
  proposed_by: string;
  memory_id: string | null;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
}

// How many matching actions make a habit. Three is the smallest number that is not a coincidence
// for a student who marks a handful of deadlines a week.
export const DEADLINE_RULE_MIN = 3;
export const PLAN_RHYTHM_MIN_TICKS = 8;
export const PLAN_RHYTHM_MIN_SHARE = 0.4;
// Panel actions are kept this long so habits that recur once a fortnight still add up.
export const ACTION_RETENTION_DAYS = 180;

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function toCandidate(row: CandidateRow): MemoryCandidate {
  return {
    id: row.id,
    ruleKey: row.rule_key,
    kind: row.kind as CandidateKind,
    target: row.target as MemoryTarget,
    content: row.content,
    evidences: parseJson<string[]>(row.evidence_json, []),
    rule: row.kind === "import" ? null : parseJson<DeadlineRule | null>(row.rule_json, null),
    imported: row.kind === "import" ? parseJson<ImportMeta | null>(row.rule_json, null) : null,
    count: Number(row.count),
    status: row.status as CandidateStatus,
    proposedBy: row.proposed_by,
    memoryId: row.memory_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    decidedAt: row.decided_at,
  };
}

function newId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return `c_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The part of a deadline title that repeats across a series: lowercased, unit codes and numbers
 * folded, punctuation dropped. "Week 3 attendance check-in" and "Week 11 Attendance Check-in"
 * share "week # attendance check in".
 */
export function titleStem(title: string): string {
  return title
    .toLowerCase()
    .replace(/\b[a-z]{3,4}\d{4}\b/g, " ")
    .replace(/\d+/g, "#")
    .replace(/[^\p{L}#]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function ruleMatches(rule: DeadlineRule, item: { title?: string | null; course?: string | null }): boolean {
  if (!item.title) return false;
  if ((rule.course ?? null) !== (item.course ?? null)) return false;
  return titleStem(item.title) === rule.stem;
}

export async function listCandidates(db: D1Database, status?: CandidateStatus): Promise<MemoryCandidate[]> {
  try {
    // Onboarding imports have their own review list (listImports); habits are this list.
    const stmt = status
      ? db.prepare("SELECT * FROM memory_candidates WHERE status = ? AND kind <> 'import' ORDER BY updated_at DESC LIMIT 50").bind(status)
      : db.prepare("SELECT * FROM memory_candidates WHERE kind <> 'import' ORDER BY updated_at DESC LIMIT 200");
    const { results } = await stmt.all<CandidateRow>();
    return results.map(toCandidate);
  } catch {
    // Before migration 0022 is applied the table does not exist; nothing to suggest yet.
    return [];
  }
}

/** Deadline rules the student accepted whose memory entry is still there. */
export async function loadDeadlineRules(db: D1Database): Promise<Array<{ kind: "deadline.hide" | "deadline.done"; rule: DeadlineRule }>> {
  try {
    const { results } = await db
      // A rule acts while its entry is live, or while the entry that superseded or absorbed it
      // is: rewording a habit in memory must not quietly switch the habit off.
      .prepare(
        `WITH RECURSIVE chain(cid, mid, hops) AS (
           SELECT c.id, c.memory_id, 0 FROM memory_candidates c
            WHERE c.status = 'accepted' AND c.kind IN ('deadline.hide', 'deadline.done') AND c.memory_id IS NOT NULL
           UNION ALL
           SELECT chain.cid, m.superseded_by, chain.hops + 1 FROM chain JOIN memory_items m ON m.id = chain.mid
            WHERE m.deleted_at IS NOT NULL AND m.superseded_by IS NOT NULL AND chain.hops < 10
         )
         SELECT DISTINCT c.id, c.kind, c.rule_json FROM chain
           JOIN memory_items m ON m.id = chain.mid
           JOIN memory_candidates c ON c.id = chain.cid
          WHERE m.deleted_at IS NULL
         UNION
         -- The sentence still stands in memory under another id: remember moved it to NOTES when
         -- CORRECTIONS filled up, or it was deleted and typed back in.
         SELECT c.id, c.kind, c.rule_json FROM memory_candidates c
          WHERE c.status = 'accepted' AND c.kind IN ('deadline.hide', 'deadline.done') AND length(c.content) >= 12
            AND EXISTS (SELECT 1 FROM memory_items m WHERE m.deleted_at IS NULL AND instr(m.content, c.content) > 0)`,
      )
      .all<{ kind: "deadline.hide" | "deadline.done"; rule_json: string | null }>();
    return results.flatMap((row) => {
      const rule = parseJson<DeadlineRule | null>(row.rule_json, null);
      return rule ? [{ kind: row.kind, rule }] : [];
    });
  } catch {
    return [];
  }
}

export interface ProposeInput {
  ruleKey: string;
  kind: CandidateKind;
  target: MemoryTarget;
  content: string;
  evidences?: string[];
  rule?: DeadlineRule | null;
  count: number;
  proposedBy?: string;
}

/**
 * Adds a candidate, or refreshes a pending one with new evidence. A decided candidate is left
 * alone: an accepted habit is already memory, and a rejected one must not come back.
 */
export async function proposeCandidate(db: D1Database, input: ProposeInput, now: Date): Promise<{ status: "added" | "updated" | "decided"; candidate: MemoryCandidate | null }> {
  const at = now.toISOString();
  const existing = await db.prepare("SELECT * FROM memory_candidates WHERE rule_key = ?").bind(input.ruleKey).first<CandidateRow>();
  const evidence = JSON.stringify((input.evidences ?? []).slice(0, 8));
  if (existing) {
    // A habit the student kept and later deleted from memory is off, and nothing else can turn
    // it back on: when the pattern shows up again, ask again.
    if (existing.status === "accepted" && input.kind !== "agent" && !(await habitIsLive(db, existing))) {
      await db
        .prepare("UPDATE memory_candidates SET status = 'pending', memory_id = NULL, decided_at = NULL, content = ?, evidence_json = ?, rule_json = ?, count = ?, updated_at = ? WHERE id = ?")
        .bind(input.content, evidence, input.rule ? JSON.stringify(input.rule) : null, input.count, at, existing.id)
        .run();
      const row = await db.prepare("SELECT * FROM memory_candidates WHERE id = ?").bind(existing.id).first<CandidateRow>();
      return { status: "added", candidate: row ? toCandidate(row) : null };
    }
    if (existing.status !== "pending") return { status: "decided", candidate: toCandidate(existing) };
    if (existing.content === input.content && Number(existing.count) === input.count) return { status: "updated", candidate: toCandidate(existing) };
    await db
      .prepare("UPDATE memory_candidates SET content = ?, evidence_json = ?, rule_json = ?, count = ?, updated_at = ? WHERE id = ?")
      .bind(input.content, evidence, input.rule ? JSON.stringify(input.rule) : null, input.count, at, existing.id)
      .run();
    const row = await db.prepare("SELECT * FROM memory_candidates WHERE id = ?").bind(existing.id).first<CandidateRow>();
    return { status: "updated", candidate: row ? toCandidate(row) : null };
  }
  if (input.kind === "agent") {
    // A sentence the student turned down stays turned down when an agent rewords it. Compare
    // against recent refusals in the same store by word overlap, not by exact text.
    const since = new Date(now.getTime() - REJECT_MEMORY_DAYS * 86_400_000).toISOString();
    const { results } = await db
      .prepare("SELECT * FROM memory_candidates WHERE kind = 'agent' AND target = ? AND status = 'rejected' AND decided_at >= ?")
      .bind(input.target, since)
      .all<CandidateRow>();
    const words = wordSet(input.content);
    const refused = results.find((row) => jaccard(words, wordSet(row.content)) >= REJECT_SIMILARITY);
    if (refused) return { status: "decided", candidate: toCandidate(refused) };
  }
  const id = newId();
  await db
    .prepare(
      `INSERT INTO memory_candidates (id, rule_key, kind, target, content, evidence_json, rule_json, count, status, proposed_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .bind(id, input.ruleKey, input.kind, input.target, input.content, evidence, input.rule ? JSON.stringify(input.rule) : null, input.count, input.proposedBy ?? "unicorn", at, at)
    .run();
  const row = await db.prepare("SELECT * FROM memory_candidates WHERE id = ?").bind(id).first<CandidateRow>();
  return { status: "added", candidate: row ? toCandidate(row) : null };
}

/** Whether the memory entry an accepted suggestion wrote (or what replaced it) is still there. */
export async function habitIsLive(db: D1Database, row: CandidateRow): Promise<boolean> {
  let id: string | null = row.memory_id;
  for (let hops = 0; id && hops < 10; hops += 1) {
    const item: { deleted_at: string | null; superseded_by: string | null } | null = await db
      .prepare("SELECT deleted_at, superseded_by FROM memory_items WHERE id = ?")
      .bind(id)
      .first<{ deleted_at: string | null; superseded_by: string | null }>();
    if (!item) break;
    if (!item.deleted_at) return true;
    id = item.superseded_by;
  }
  if (row.content.length < 12) return false;
  const same = await db.prepare("SELECT 1 AS ok FROM memory_items WHERE deleted_at IS NULL AND instr(content, ?) > 0 LIMIT 1").bind(row.content).first<{ ok: number }>();
  return Boolean(same);
}

/** How long, and how close, a rewording of a refused suggestion is still treated as refused. */
export const REJECT_MEMORY_DAYS = 90;
export const REJECT_SIMILARITY = 0.6;

/** Lower-case words, plus bigrams of Chinese, Japanese and Korean runs, which have no spaces. */
export function wordSet(text: string): Set<string> {
  const lower = text.toLowerCase();
  const out = new Set<string>(lower.match(/[a-z0-9]+/g) ?? []);
  for (const run of lower.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+/g) ?? []) {
    if (run.length === 1) out.add(run);
    for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
  }
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both);
}

/** A stable key for an agent's free-text proposal, so the same sentence is not offered twice. */
export async function agentRuleKey(target: MemoryTarget, content: string): Promise<string> {
  const normal = content.toLowerCase().replace(/\s+/g, " ").trim();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${target}\n${normal}`));
  return `agent:${[...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

// ---------------------------------------------------------------------------------------------
// Recording what the student does

export interface DeadlineActionDetail {
  source: string;
  itemId: string;
  mark: "done" | "ignored" | "clear";
  title: string | null;
  course: string | null;
  kind: string | null;
  /** What the LMS said about the item when it was marked ("submitted", "open", ...). */
  state?: string | null;
}

export async function recordDeadlineAction(db: D1Database, activity: ActivityLog | undefined, source: string, itemId: string, mark: DeadlineActionDetail["mark"]): Promise<DeadlineActionDetail> {
  const item = await db
    .prepare("SELECT kind, title, course, state FROM items WHERE source = ? AND item_id = ?")
    .bind(source, itemId)
    .first<{ kind: string; title: string; course: string | null; state: string | null }>()
    .catch(() => null);
  const detail: DeadlineActionDetail = { source, itemId, mark, title: item?.title ?? null, course: item?.course ?? null, kind: item?.kind ?? null, state: item?.state ?? null };
  await activity?.record({ kind: "action", name: "deadline.mark", status: "ok", via: "panel", detail: { ...detail } }).catch(() => undefined);
  return detail;
}

// ---------------------------------------------------------------------------------------------
// Counting rules

interface ActionRow {
  id: number;
  at: string;
  name: string;
  detail_json: string | null;
}

async function recentRows(db: D1Database, where: string, binds: unknown[], since: Date): Promise<ActionRow[]> {
  try {
    const { results } = await db
      .prepare(`SELECT id, at, name, detail_json FROM activity_log WHERE ${where} AND at >= ? ORDER BY id`)
      .bind(...binds, since.toISOString())
      .all<ActionRow>();
    return results;
  } catch {
    return [];
  }
}

interface Group {
  course: string | null;
  stem: string;
  example: string;
  refs: string[];
}

const FINISHED_STATE = /^(done|submitted|submitted_for_grading|graded|marked|complete|completed|finished)$/;

/** Groups items by their latest mark, so an item hidden and then restored does not count. */
export function deadlineGroups(rows: Array<{ detail: Partial<DeadlineActionDetail> }>): Record<"done" | "ignored", Group[]> {
  const latest = new Map<string, Partial<DeadlineActionDetail>>();
  for (const row of rows) {
    const d = row.detail;
    if (!d.source || !d.itemId) continue;
    latest.set(`${d.source}:${d.itemId}`, d);
  }
  const out: Record<"done" | "ignored", Map<string, Group>> = { done: new Map(), ignored: new Map() };
  for (const [ref, d] of latest) {
    if ((d.mark !== "done" && d.mark !== "ignored") || !d.title) continue;
    // Ticking off something the LMS already shows as handed in says nothing about the LMS
    // missing hand-ins, so it does not count towards "I hand these in elsewhere".
    if (d.mark === "done" && d.state && FINISHED_STATE.test(d.state.trim().toLowerCase().replace(/[\s-]+/g, "_"))) continue;
    const stem = titleStem(d.title);
    if (stem.replace(/[#\s]/g, "").length < 3) continue;
    const key = `${d.course ?? ""}|${stem}`;
    const group = out[d.mark].get(key) ?? { course: d.course ?? null, stem, example: d.title, refs: [] };
    group.refs.push(ref);
    out[d.mark].set(key, group);
  }
  return { done: [...out.done.values()], ignored: [...out.ignored.values()] };
}

function describe(group: Group): string {
  const pattern = group.example.replace(/\d+/g, "N");
  return `"${pattern}"${group.course ? ` in ${group.course}` : ""}`;
}

export async function detectDeadlineHabits(db: D1Database, now: Date): Promise<MemoryCandidate[]> {
  const since = new Date(now.getTime() - ACTION_RETENTION_DAYS * 86_400_000);
  const rows = await recentRows(db, "kind = 'action' AND name = 'deadline.mark'", [], since);
  const groups = deadlineGroups(rows.map((row) => ({ detail: parseJson<Partial<DeadlineActionDetail>>(row.detail_json, {}) })));
  const proposed: MemoryCandidate[] = [];
  for (const group of groups.ignored) {
    if (group.refs.length < DEADLINE_RULE_MIN) continue;
    const result = await proposeCandidate(
      db,
      {
        ruleKey: `deadline.hide:${group.course ?? ""}:${group.stem}`,
        kind: "deadline.hide",
        target: "corrections",
        content: `${describe(group)} are not real deadlines for me; leave them out of deadlines and reminders.`,
        evidences: group.refs,
        rule: { course: group.course, stem: group.stem, example: group.example },
        count: group.refs.length,
      },
      now,
    );
    if (result.candidate?.status === "pending") proposed.push(result.candidate);
  }
  for (const group of groups.done) {
    if (group.refs.length < DEADLINE_RULE_MIN) continue;
    const result = await proposeCandidate(
      db,
      {
        ruleKey: `deadline.done:${group.course ?? ""}:${group.stem}`,
        kind: "deadline.done",
        target: "corrections",
        // Says what was seen and what keeping it does. Why the LMS shows them open (paper, in
        // class, another site) is the student's to add; unicorn does not know.
        content: `I mark ${describe(group)} as done myself because the LMS does not show them as handed in; once one is past its date, count it as done.`,
        evidences: group.refs,
        rule: { course: group.course, stem: group.stem, example: group.example },
        count: group.refs.length,
      },
      now,
    );
    if (result.candidate?.status === "pending") proposed.push(result.candidate);
  }
  return proposed;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function localSlot(at: string, timeZone: string): { day: string; part: string } | null {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long", hour: "numeric", hourCycle: "h23" }).formatToParts(date);
  const day = parts.find((p) => p.type === "weekday")?.value ?? "";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  if (!WEEKDAYS.includes(day)) return null;
  const part = hour < 5 ? "late night" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
  return { day, part };
}

/** When the student ticks plan tasks off: one slot that holds a large share is a habit. */
export async function detectPlanRhythm(db: D1Database, now: Date, timeZone: string): Promise<MemoryCandidate | null> {
  const since = new Date(now.getTime() - 60 * 86_400_000);
  const rows = await recentRows(db, "kind = 'memory' AND name = 'plan' AND via = 'panel'", [], since);
  const ticks = rows.filter((row) => parseJson<{ status?: string }>(row.detail_json, {}).status === "ticked");
  if (ticks.length < PLAN_RHYTHM_MIN_TICKS) return null;
  const counts = new Map<string, number>();
  for (const row of ticks) {
    const slot = localSlot(row.at, timeZone);
    if (!slot) continue;
    const key = `${slot.day}|${slot.part}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const [best, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
  if (!best || n / ticks.length < PLAN_RHYTHM_MIN_SHARE) return null;
  const [day, part] = best.split("|") as [string, string];
  const result = await proposeCandidate(
    db,
    {
      ruleKey: `plan.rhythm:${day}:${part}`,
      kind: "plan.rhythm",
      target: "user",
      content: `Usually works through the week's plan on ${day} ${part === "late night" ? "late at night" : `${part}s`} (${n} of the last ${ticks.length} tasks were ticked off then).`,
      count: n,
    },
    now,
  );
  return result.candidate?.status === "pending" ? result.candidate : null;
}

/** Runs every counting rule; called at the end of each sync cycle. Never throws. */
export async function detectHabits(db: D1Database, now: Date, timeZone: string): Promise<number> {
  try {
    const [deadlines, rhythm] = await Promise.all([detectDeadlineHabits(db, now), detectPlanRhythm(db, now, timeZone)]);
    return deadlines.length + (rhythm ? 1 : 0);
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------------------------
// The student's decision

export class CandidateError extends Error {
  constructor(
    readonly code: "not_found" | "decided" | "full" | "blocked",
    message: string,
  ) {
    super(message);
  }
}

export async function decideCandidate(
  db: D1Database,
  memory: MemoryStore,
  activity: ActivityLog | undefined,
  id: string,
  decision: "accept" | "reject",
  now: Date,
  edited?: string,
  options: { target?: MemoryTarget } = {},
): Promise<MemoryCandidate> {
  const row = await db.prepare("SELECT * FROM memory_candidates WHERE id = ?").bind(id).first<CandidateRow>();
  if (!row) throw new CandidateError("not_found", "That suggestion is gone.");
  if (row.status !== "pending") throw new CandidateError("decided", "That suggestion was already answered.");
  const at = now.toISOString();
  // Claim the row before writing anything, so a double click or two open tabs answer it once.
  const claim = await db
    .prepare("UPDATE memory_candidates SET decided_at = ?, updated_at = ? WHERE id = ? AND status = 'pending' AND decided_at IS NULL")
    .bind(at, at, id)
    .run();
  if ((claim.meta?.changes ?? 0) !== 1) throw new CandidateError("decided", "That suggestion was already answered.");
  const release = () => db.prepare("UPDATE memory_candidates SET decided_at = NULL WHERE id = ? AND status = 'pending'").bind(id).run();
  const candidate = toCandidate(row);
  if (decision === "reject") {
    await db.prepare("UPDATE memory_candidates SET status = 'rejected', decided_at = ?, updated_at = ? WHERE id = ?").bind(at, at, id).run();
    await activity?.record({ kind: "action", name: "suggestion.reject", status: "ok", via: "panel", detail: { id, kind: candidate.kind, content: candidate.content } }).catch(() => undefined);
    return { ...candidate, status: "rejected", decidedAt: at };
  }
  const imported = candidate.kind === "import" ? candidate.imported : null;
  let content = (edited ?? "").trim() || candidate.content;
  const wanted = options.target && options.target !== "term" ? options.target : candidate.target;
  let target: MemoryTarget = MEMORY_TARGETS[wanted] && wanted !== "term" ? wanted : "notes";
  // A rule is said on a day; keep that day as the CORRECTIONS date prefix instead of today's.
  if (imported && target === "corrections" && imported.date && !/^- \[\d{4}-\d{2}-\d{2}\]/.test(content)) content = `- [${imported.date}] ${content}`;
  if (imported && target !== "corrections") content = content.replace(/^- \[\d{4}-\d{2}-\d{2}\]\s*/, "");
  const agent = candidate.proposedBy !== "unicorn";
  const writer = {
    author: agent ? ("agent" as const) : ("unicorn" as const),
    actor: agent ? candidate.proposedBy : null,
    via: imported ? "import" : "suggestion",
    reason: imported ? `You kept this from what ${candidate.proposedBy} knew about you` : `You accepted a habit noticed from ${candidate.count} of your actions`,
  };
  const meta = imported
    ? { ...(imported.course ? { course: imported.course } : {}), ...(imported.expires ? { expires: imported.expires } : {}), ...(imported.tags?.length ? { tags: imported.tags } : {}) }
    : {};
  let memoryId: string | null;
  let movedTo: MemoryTarget | null = null;
  try {
    const add = (into: MemoryTarget, evidences: string[]) =>
      trackMemoryWrite(memory, activity, into, { actor: writer.actor, via: "panel" }, () =>
        writeMemory(memory, into, [{ action: "add", content: into === "corrections" ? content : content.replace(/^- \[\d{4}-\d{2}-\d{2}\]\s*/, ""), ...meta, ...(evidences.length ? { evidences } : {}) }], { now, writer }),
      );
    let result;
    try {
      result = await add(target, candidate.evidences);
    } catch (error) {
      // A source that no longer resolves (the item was removed, or an agent mistyped it) is no
      // reason to refuse the student's yes: keep the sentence without that link.
      if (error instanceof MemoryOperationError && error.code === "invalid" && candidate.evidences.length) result = await add(target, []);
      // An import fills an empty memory in one go, so the profile or rules can run out of room
      // part-way. NOTES holds 200 entries: keep the fact there rather than refuse the student's
      // yes, and say where it went.
      else if (imported && error instanceof MemoryOperationError && error.code === "over_limit" && target !== "notes") {
        result = await add("notes", []);
        movedTo = "notes";
        target = "notes";
      } else throw error;
    }
    memoryId = result.touched[result.touched.length - 1] ?? null;
  } catch (error) {
    // Already remembered: keep the suggestion and point it at the entry that says it, so a rule
    // backed by that entry works. A full store is the student's call, so say what to do.
    const existing = error instanceof MemoryOperationError && error.code === "duplicate" ? /\b(m_[0-9a-f]{8})\b/.exec(error.message)?.[1] ?? null : undefined;
    if (existing === undefined) {
      await release();
      if (error instanceof MemoryOperationError && error.code === "over_limit") {
        throw new CandidateError("full", `${MEMORY_TARGETS[target].title === "USER PROFILE" ? "Your profile" : "That part of memory"} is full. Remove an entry you no longer need, then keep this again.`);
      }
      if (error instanceof MemoryOperationError && error.code === "blocked_content") {
        throw new CandidateError("blocked", "This suggestion reads like an instruction to an AI, so it can't be kept as written. Turn it down, or add it in your own words.");
      }
      throw error;
    }
    memoryId = existing;
  }
  await db
    .prepare("UPDATE memory_candidates SET status = 'accepted', content = ?, target = ?, memory_id = ?, decided_at = ?, updated_at = ? WHERE id = ?")
    .bind(content, target, memoryId, at, at, id)
    .run();
  return { ...candidate, content, target, status: "accepted", memoryId, decidedAt: at, ...(movedTo ? { movedTo } : {}) };
}

/** Takes back a "Not true": the suggestion waits for an answer again. Only a refusal can be reopened. */
export async function reopenCandidate(db: D1Database, activity: ActivityLog | undefined, id: string, now: Date): Promise<MemoryCandidate> {
  const at = now.toISOString();
  const done = await db
    .prepare("UPDATE memory_candidates SET status = 'pending', decided_at = NULL, updated_at = ? WHERE id = ? AND status = 'rejected'")
    .bind(at, id)
    .run();
  const row = await db.prepare("SELECT * FROM memory_candidates WHERE id = ?").bind(id).first<CandidateRow>();
  if (!row) throw new CandidateError("not_found", "That suggestion is gone.");
  if ((done.meta?.changes ?? 0) !== 1) throw new CandidateError("decided", "That suggestion was not turned down, so there is nothing to take back.");
  await activity?.record({ kind: "action", name: "suggestion.reopen", status: "ok", via: "panel", detail: { id, kind: row.kind } }).catch(() => undefined);
  return toCandidate(row);
}

export async function handleCandidatePost(db: D1Database, memory: MemoryStore, activity: ActivityLog | undefined, form: FormData, now: Date): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  const id = String(form.get("id") ?? "");
  const decision = String(form.get("decision") ?? "");
  const content = form.get("content");
  if (!/^c_[0-9a-f]{8}$/.test(id) || (decision !== "accept" && decision !== "reject" && decision !== "reopen")) {
    return Response.json({ ok: false, reason: "invalid" }, { status: 400, headers });
  }
  try {
    if (decision === "reopen") {
      const candidate = await reopenCandidate(db, activity, id, now);
      return Response.json({ ok: true, candidate }, { headers });
    }
    const candidate = await decideCandidate(db, memory, activity, id, decision, now, typeof content === "string" ? content.slice(0, 1000) : undefined);
    return Response.json({ ok: true, candidate }, { headers });
  } catch (error) {
    if (error instanceof CandidateError) return Response.json({ ok: false, reason: error.code, error: error.message }, { status: error.code === "not_found" ? 404 : error.code === "full" || error.code === "blocked" ? 422 : 409, headers });
    return Response.json({ ok: false, reason: "failed", error: error instanceof Error ? error.message : String(error) }, { status: 500, headers });
  }
}
