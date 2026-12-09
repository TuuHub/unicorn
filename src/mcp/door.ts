// Door v2 (ADR-0035): the client-facing MCP server. unicorn does no reasoning
// itself (ADR-0034) — every tool here returns structured data plus a complete
// text rendering, so a client's own model can act on either. Text always ends
// with a deterministic "Next:" line suggesting concrete follow-up calls.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { BriefStore } from "../briefs";
import { routineBriefId } from "../briefs";
import { CORRECTIONS_DOMAIN, type CorrectionResult, recordCorrection } from "../corrections";
import { localDateParts } from "../digest";
import { ASSESSMENT_KINDS } from "../kernel/courses";
import type { JsonValue } from "../kernel/types";
import { clusterSimilarItems, courseParts, isExpired, matchesCourse, type MemoryItem, type MemoryItemStore, type MemoryStore } from "../memory";
import { PLAYBOOKS, type Playbook, type PlaybookArgument } from "../playbooks";
import { toJson } from "../plugins/source-values";
import type { SettingsRepository } from "../settings";
import {
  type Brief,
  type BriefList,
  type Bucket,
  type BucketGroup,
  type ChangeEvent,
  type ChangesPage,
  type CourseView,
  type ItemList,
  type ItemSummary,
  type LabeledBy,
  type LifeView,
  type Plan,
  type PlanResult,
  type PlaybookName,
  type PlaybookRun,
  type SourceStatus,
  type StatusView,
} from "./door-contracts";
import type { DoorRepository, LabelItemInput } from "./door-repository";
import { registerWidgetResources, widgetToolMeta } from "../widgets";
import { registerUserTools } from "../tools/user-tools";
import {
  findRejectedAdd,
  MEMORY_TARGETS,
  type MemoryFeedback,
  type MemoryOperation,
  MemoryOperationError,
  type MemoryTarget,
  type MemoryView,
  memoryNudge,
  panelEditNudge,
  readAllMemory,
  readMemoryFeedback,
  type Rejection,
  renderEntry,
  renderMemorySnapshot,
  renderRejections,
  trackMemoryWrite,
  writeMemory,
} from "../agent-memory";
import type { ActivityLog, CallerInfo } from "../activity";
import { SOUL } from "../soul.generated";
import { PLAYBOOK_NAMES } from "./door-contracts";

const READ_ONLY = { destructiveHint: false, readOnlyHint: true } as const;
const WRITE = { destructiveHint: false, readOnlyHint: false } as const;

export interface DoorDeps {
  briefs: BriefStore;
  memory: MemoryStore;
  repo: DoorRepository;
  settings: SettingsRepository;
  schedulerStatus: () => Promise<{ running: boolean }>;
  // The built-in sources (Ed, Moodle, Canvas, Gmail) and whether each has usable
  // credentials, so `status` can name a source that is set up but has not synced
  // yet. Optional: without it, every source seen in a cycle counts as configured.
  sourcePresets?: () => Promise<Array<{ id: string; label: string; configured: boolean }>>;
  now?: () => Date;
  // D1 handle for the ADR-0035 user-defined tools registered below. Optional
  // so existing callers/tests that don't touch D1 keep working unchanged;
  // production always supplies it (see src/index.ts).
  db?: D1Database;
  // ADR-0048: every door tool call is written to the activity log the panel shows, with who
  // called it. Optional so unit tests that don't care stay unchanged.
  activity?: ActivityLog;
  caller?: CallerInfo;
}

// ADR-0047: the door's system prompt is prompts/SOUL.md (compiled to src/soul.generated.ts)
// followed by a frozen snapshot of the agent memory, read once when the session's MCP server
// is built — the same shape as Hermes Agent's MEMORY.md/USER.md injection. The door is
// stateless (one server per request), so "session start" is whenever a client initializes.
export function buildInstructions(views: MemoryView[], now: Date, rejections: Rejection[] = [], focus: string[] = []): string {
  // Date-only stamp (not minute-level) keeps the system prompt prefix KV-cache stable across turns.
  return [
    SOUL,
    "---",
    `# Memory snapshot (as of ${now.toISOString().slice(0, 10)}; already live for this session — use memory_search for notes not shown below)`,
    renderMemorySnapshot(views, now, rejections, { focus }),
  ].join("\n\n");
}

// Memory-Enriched Tool Responses: surfaces relevant/stale working notes directly inside course()
// and upcoming() outputs so agents never miss critical course conventions when they forget to call
// memory_search. Omits bracketed [source:itemId] refs to keep tool item-ref lists unambiguous.
function renderCompactCourseMemory(items: MemoryItem[], courses: string[], now: Date, options: { onlyCriticalOrStale?: boolean; limit?: number } = {}): string | null {
  if (items.length === 0 || courses.length === 0) return null;
  const targets = courses.map((c) => c.toUpperCase());
  const allMatched = items
    .filter((item) => {
      if (item.store !== "notes" || isExpired(item, now)) return false;
      const inCourse = targets.some((code) => matchesCourse(item, code));
      if (!inCourse) return false;
      if (options.onlyCriticalOrStale && !item.stale && item.importance < 4) return false;
      return true;
    })
    .sort((a, b) => Number(Boolean(b.stale)) - Number(Boolean(a.stale)) || b.importance - a.importance || b.updatedAt.localeCompare(a.updatedAt));
  if (allMatched.length === 0) return null;
  const limit = options.limit ?? 3;
  const shown = allMatched.slice(0, limit);
  const lines = shown.map((item) => {
    const text = item.content.replace(/^-\s*/, "").replace(/\n/g, " ");
    const stale = item.stale ? ` — MAY BE STALE (${item.stale.type.replace(".", " ")} ${item.stale.at.slice(0, 10)}; verify then patch/confirm)` : "";
    return `- [${item.id}] ${text}${item.importance >= 4 ? ` (importance ${item.importance})` : ""}${stale}`;
  });
  const scope = targets.length === 1 ? ` for ${targets[0]}` : "";
  const header =
    allMatched.length <= shown.length
      ? `## Relevant memory (all ${allMatched.length}${scope})`
      : `## Relevant memory (top ${shown.length} of ${allMatched.length}${scope}; memory_search for rest)`;
  return [header, ...lines].join("\n");
}

// ADR-0057: notes about a unit with something due in the next week rank first in the snapshot.
async function focusCourses(repo: DoorRepository, now: Date): Promise<string[]> {
  const upcoming = await repo.upcoming({ days: 7, includeOverdue: false, now }).catch(() => []);
  return [...new Set(upcoming.map((item) => item.course).filter((code): code is string => Boolean(code)))];
}

// Tools whose own output is memory — no nudge appended to them.
const NO_NUDGE = new Set(["get_memory", "memory", "memory_search", "remember"]);

// Async because registering ADR-0035 user tools means re-listing user_tools
// from D1 before the server starts handling requests — see the marked call
// below. Every caller already awaits somewhere in the same async function
// (src/index.ts's fetch handler, tests/mcp-door.test.ts's connectClient), so
// this stays a one-line ripple, not a redesign.
export async function createDoorMcpServer(deps: DoorDeps): Promise<McpServer> {
  const now = () => (deps.now ? deps.now() : new Date());
  const [initialMemoryViews, feedback, focus] = await Promise.all([
    readAllMemory(deps.memory).catch((): MemoryView[] => []),
    readMemoryFeedback(deps.activity),
    focusCourses(deps.repo, now()),
  ]);
  let memoryViews = initialMemoryViews;
  const server = new McpServer(
    { name: "unicorn-door", version: "0.4.0" },
    { instructions: buildInstructions(memoryViews, now(), feedback.rejections, focus) },
  );
  instrumentTools(server, deps, panelEditNudge(feedback, now()) ?? memoryNudge(memoryViews, now()));
  const who = { actor: deps.caller?.actor ?? null, via: deps.caller?.via ?? null };

  registerWidgetResources(server);

  server.registerTool(
    "get_briefs",
    {
      annotations: READ_ONLY,
      description:
        "List briefs — durable output written by write_brief, from playbooks or the scheduler (digests, weekly plans, forum summaries, triage notes). Defaults to unread only. Call at the start of a session and whenever the user asks what is new. Do not use for live course data — use course/life/upcoming for that.",
      inputSchema: {
        unreadOnly: z.boolean().optional().default(true).describe("false to also see already-read briefs."),
        limit: z.number().int().positive().max(100).optional().default(20),
      },
      _meta: widgetToolMeta("briefCard"),
    },
    async ({ unreadOnly, limit }) => {
      const [briefs, unread] = await Promise.all([
        deps.briefs.list({ unreadOnly, limit }),
        deps.briefs.list({ unreadOnly: true, limit: 10000 }),
      ]);
      const list: BriefList = { briefs, unread: unread.length };
      return toolResult(list, renderBriefList(list));
    },
  );

  server.registerTool(
    "ack_briefs",
    {
      annotations: WRITE,
      description: "Mark briefs as read by id, so get_briefs stops returning them by default. Call after showing a brief to the user. Never deletes anything.",
      inputSchema: { ids: z.array(z.string().trim().min(1)).min(1).max(100).describe("Brief ids, as returned by get_briefs.") },
    },
    async ({ ids }) => {
      const acknowledged = await deps.briefs.markRead(ids);
      const text = [`Marked ${acknowledged} of ${ids.length} brief${ids.length === 1 ? "" : "s"} as read.`, nextLine(["get_briefs({})"])].join("\n\n");
      return toolResult({ acknowledged }, text);
    },
  );

  server.registerTool(
    "write_brief",
    {
      annotations: WRITE,
      description:
        "Record a routine's finished output as a durable brief that get_briefs will surface. Idempotent on idempotencyKey — a retried call with the same key is a no-op, so always call it even when unsure if this is a repeat. Use this to file playbook output, not for ad-hoc notes (use remember for those).",
      inputSchema: {
        kind: z
          .string()
          .trim()
          .max(40)
          .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "kind must be a kebab-case slug, e.g. \"forum-brief\".")
          .describe("Kebab-case label for what wrote this, e.g. \"weekly-plan\" or \"forum-brief\"."),
        subject: z.string().trim().min(1).max(200).describe("What this brief is about, e.g. an ISO week or a course code."),
        title: z.string().trim().min(1).max(200),
        body: z.string().min(1).max(20000).describe("Markdown body, shown in full by get_briefs."),
        idempotencyKey: z.string().trim().min(1).max(200).describe("Stable across retries of the same run (e.g. the ISO week or a cursor value). A repeat is a no-op."),
      },
    },
    async ({ kind, subject, title, body, idempotencyKey }) => {
      const brief = await deps.briefs.insert({ id: routineBriefId(kind, idempotencyKey), kind, subject, title, body });
      const text = [`Filed brief [${brief.id}] "${brief.title}" (created ${brief.createdAt}).`, nextLine(["get_briefs({unreadOnly:false})"])].join("\n\n");
      return toolResult(brief, text);
    },
  );

  server.registerTool(
    "changes_since",
    {
      annotations: READ_ONLY,
      description:
        "Page through what changed since a cursor: new items, deadline/state/grade/content changes, staff notices. Omit cursor for the latest 20 changes. Pass the returned nextCursor back to page forward. Do not use for current state — use course/life/upcoming for that.",
      inputSchema: {
        cursor: z.string().trim().regex(/^\d+$/).optional().describe("The nextCursor from a previous call. Omit on the first call."),
        limit: z.number().int().positive().max(500).optional().default(100),
        course: z.string().trim().min(1).optional().describe("Unit code, e.g. \"FIT3175\", to only see that course's changes."),
        types: z.array(z.string().trim().min(1)).optional().describe("Restrict to these change types, e.g. [\"deadline.changed\",\"notice.posted\"]. Legacy type names also work."),
      },
      _meta: widgetToolMeta("changesFeed"),
    },
    async ({ cursor, limit, course, types }) => {
      const page = await deps.repo.changesSince({ cursor, limit, course, types });
      const tz = await timezoneOf(deps);
      return toolResult(page, renderChangesPage(page, tz));
    },
  );

  server.registerTool(
    "course",
    {
      annotations: READ_ONLY,
      description:
        "Get one course's assignment buckets (with due dates, submission state, staff answers) and general notices, resolved from a unit code. Returns ambiguous:true with every match when more than one offering fits — never guesses. Do not use for non-course items — use life() for those.",
      inputSchema: { code: z.string().trim().min(1).max(20).describe("A unit code, e.g. \"FIT3175\".") },
      _meta: widgetToolMeta("courseView"),
    },
    async ({ code }) => {
      const view = await deps.repo.course(code);
      const tz = await timezoneOf(deps);
      let text = renderCourseView(view, tz);
      if (view.code && !view.ambiguous) {
        const memBlock = renderCompactCourseMemory(memoryViews.flatMap((v) => v.items), [view.code], now(), { limit: 3 });
        if (memBlock) text = insertBeforeNext(text, `\n${memBlock}`);
      }
      return toolResult(view, text);
    },
  );

  server.registerTool(
    "life",
    {
      annotations: READ_ONLY,
      description: "Get non-course items grouped into life/events, life/admin, life/other, plus anything not yet labelled. Do not use for course work — use course(code) for that.",
      inputSchema: {},
    },
    async () => {
      const view = await deps.repo.life();
      const tz = await timezoneOf(deps);
      return toolResult(view, renderLifeView(view, tz));
    },
  );

  server.registerTool(
    "search_items",
    {
      annotations: READ_ONLY,
      description:
        "Full-text search item titles and bodies across every source, with automatic cross-lingual expansion (Chinese/Japanese/Korean/synonym queries match English Moodle/Ed items). Use to find a specific item by name when you don't already have its course or a due-date window. For deadlines use upcoming instead.",
      inputSchema: {
        query: z.string().trim().min(1).max(200),
        kind: z.string().trim().min(1).optional().describe("Restrict to one kind, e.g. \"assessment\" or \"thread\"."),
        course: z.string().trim().min(1).optional(),
        since: z.string().trim().min(1).optional().describe("ISO timestamp; only items at or after this."),
        limit: z.number().int().positive().max(100).optional().default(20),
      },
      _meta: widgetToolMeta("deadlineTimeline"),
    },
    async ({ query, kind, course, since, limit }) => {
      const items = await deps.repo.searchItems({ query, kind, course, since, limit });
      const tz = await timezoneOf(deps);
      const list: ItemList = { query, items };
      return toolResult(list, renderItemList(items, tz, `No items match "${query}".`, searchNextSuggestions(items, query)));
    },
  );

  server.registerTool(
    "upcoming",
    {
      annotations: READ_ONLY,
      description:
        "List items with a deadline in the next N days across every course, ordered by due date. Set includeOverdue to also see missed deadlines from the last 90 days. Use this for \"what's due\" questions rather than searching each course individually.",
      inputSchema: {
        days: z.number().int().positive().max(180).optional().default(14),
        course: z.string().trim().min(1).optional(),
        includeOverdue: z.boolean().optional().default(false),
      },
      _meta: widgetToolMeta("deadlineTimeline"),
    },
    async ({ days, course, includeOverdue }) => {
      const currentNow = deps.now ? deps.now() : new Date();
      const items = await deps.repo.upcoming({ days, course, includeOverdue, now: currentNow });
      const tz = await timezoneOf(deps);
      const list: ItemList = { query: null, items };
      let text = renderItemList(items, tz, `Nothing due in the next ${days} days.`, upcomingNextSuggestions(items));
      const courses = [...new Set(items.map((item) => item.course).filter((c): c is string => Boolean(c)))];
      const memBlock = renderCompactCourseMemory(memoryViews.flatMap((v) => v.items), courses, currentNow, { onlyCriticalOrStale: true, limit: 3 });
      if (memBlock) text = insertBeforeNext(text, `\n${memBlock}`);
      return toolResult(list, text);
    },
  );

  server.registerTool(
    "get_plan",
    {
      annotations: READ_ONLY,
      description:
        'Read the saved plan for a week or one assignment. subject is an ISO week like "2026-W39" for kind "weekly", or exactly "<source>:<itemId>" for kind "assignment" (matching what upcoming/search_items return). A null plan means none exists yet — not an error.',
      inputSchema: { kind: z.enum(["weekly", "assignment"]), subject: z.string().trim().min(1).max(200) },
      _meta: widgetToolMeta("planChecklist"),
    },
    async ({ kind, subject }) => {
      const plan = await deps.repo.getPlan(kind, subject);
      const result: PlanResult = { plan };
      return toolResult(result, renderPlanResult(result, kind, subject));
    },
  );

  server.registerTool(
    "save_plan",
    {
      annotations: WRITE,
      description:
        "Save or overwrite the plan for a week or one assignment. Replaces the whole content — call get_plan first if you want to edit rather than replace. content is markdown; use GitHub task syntax (\"- [ ] text\") for checklist lines.",
      inputSchema: {
        kind: z.enum(["weekly", "assignment"]),
        subject: z.string().trim().min(1).max(200),
        content: z.string().min(1).max(20000),
      },
      _meta: widgetToolMeta("planChecklist"),
    },
    async ({ kind, subject, content }) => {
      const plan = await deps.repo.savePlan(kind, subject, content);
      const result: PlanResult = { plan };
      const text = [`Saved ${kind} plan for "${subject}" (updated ${plan.updatedAt}).`, plan.content, nextLine([`get_plan({kind:"${kind}", subject:"${subject}"})`])].join("\n\n");
      return toolResult(result, text);
    },
  );

  server.registerTool(
    "remember",
    {
      annotations: WRITE,
      description:
        'Save a verbatim correction or standing preference for future structured output (e.g. "FIT2099 quizzes don\'t count toward the final grade"). Stored zero-LLM, exactly as written, and surfaced back via run_playbook\'s corrections. Not for one-off facts — only durable rules.',
      inputSchema: { text: z.string().trim().min(1).max(500) },
    },
    async ({ text }) => {
      const rejected = rejectedAddError(feedback, "corrections", [{ action: "add", content: text }]);
      if (rejected) return rejected;
      try {
        const result = await trackMemoryWrite(deps.memory, deps.activity, "corrections", who, () => recordCorrection(deps.memory, text, now()));
        memoryViews = await readAllMemory(deps.memory).catch(() => memoryViews);
        return toolResult({ result }, renderRememberResult(result, text));
      } catch (error) {
        return errorResult("memory_write_failed", messageOf(error), "The correction was not saved. Retry remember with a shorter note, or ask the user to drop an older one first.");
      }
    },
  );

  server.registerTool(
    "label_items",
    {
      annotations: WRITE,
      description:
        'Assign items to buckets: "course/<CODE>/<assignment-slug>", "course/<CODE>/general", "life/events", "life/admin", or "life/other". Use for items course() or life() returned as unlabeled. Never guess a course for something ambiguous — leave it out of the batch instead.',
      inputSchema: {
        items: z
          .array(
            z.object({
              source: z.string().trim().min(1),
              itemId: z.string().trim().min(1),
              bucket: z.string().trim().min(1),
              topic: z.string().trim().min(1).max(40).optional(),
            }),
          )
          .min(1)
          .max(200),
        by: z.enum(["client", "triage"]).optional().default("client"),
      },
    },
    async ({ items, by }) => {
      const result = await deps.repo.labelItems(items as LabelItemInput[], by as LabeledBy);
      return toolResult(result, renderLabelItemsResult(result));
    },
  );

  server.registerTool(
    "status",
    {
      annotations: READ_ONLY,
      description: "Report each source's last sync time and error, whether the scheduler is running, the latest changes_since cursor, and the configured timezone. Use to explain stale or missing data.",
      inputSchema: {},
      _meta: widgetToolMeta("connectionStatus"),
    },
    async () => {
      const [repoStatus, scheduler, settings, presets] = await Promise.all([
        deps.repo.sourceStatus(),
        deps.schedulerStatus(),
        deps.settings.get(),
        deps.sourcePresets ? deps.sourcePresets() : Promise.resolve([]),
      ]);
      const presetById = new Map(presets.map((preset) => [preset.id, preset]));
      const sources: SourceStatus[] = repoStatus.sources.map((source) => ({
        id: source.id,
        label: source.label,
        configured: presetById.get(source.id)?.configured ?? true,
        lastSyncAt: source.lastSyncAt,
        lastError: source.lastError,
        items: source.items,
      }));
      for (const preset of presets) {
        if (preset.configured && !sources.some((source) => source.id === preset.id)) {
          sources.push({ id: preset.id, label: preset.label, configured: true, lastSyncAt: null, lastError: null, items: 0 });
        }
      }
      const view: StatusView = {
        sources,
        scheduler: { running: scheduler.running, lastCycleAt: repoStatus.lastCycleAt },
        latestCursor: repoStatus.latestCursor,
        timezone: settings.timezone,
      };
      return toolResult(view, renderStatusView(view));
    },
  );

  server.registerTool(
    "get_memory",
    {
      annotations: READ_ONLY,
      description:
        "Read live memory entries with their ids: USER PROFILE, NOTES, TERM and CORRECTIONS. Supports optional filtering (target, course, staleOnly, expiredOnly, summaryOnly) to keep responses compact. Entries marked MAY BE STALE rest on a synced item that changed since: check them with the user or the source, then patch or confirm.",
      inputSchema: {
        target: z.enum(["user", "notes", "term", "corrections"]).optional().describe("Limit to one store."),
        course: z.string().max(24).optional().describe("Limit to entries about this unit code."),
        staleOnly: z.boolean().optional().default(false).describe("Only return entries marked MAY BE STALE."),
        expiredOnly: z.boolean().optional().default(false).describe("Only return entries past their expiry date."),
        summaryOnly: z.boolean().optional().default(false).describe("Return counts and stale/expired summaries instead of every entry."),
      },
    },
    async ({ target, course, staleOnly, expiredOnly, summaryOnly }) => {
      const currentNow = now();
      const [allViews, live] = await Promise.all([readAllMemory(deps.memory), readMemoryFeedback(deps.activity)]);
      const courseUpper = course?.trim().toUpperCase() || null;
      const views = allViews
        .filter((view) => !target || view.target === target)
        .map((view) => {
          let filtered = view.items;
          if (courseUpper) {
            filtered = filtered.filter((item) => matchesCourse(item, courseUpper));
          }
          if (staleOnly) filtered = filtered.filter((item) => item.stale !== null);
          if (expiredOnly) filtered = filtered.filter((item) => isExpired(item, currentNow));
          return { ...view, items: filtered, entries: filtered.map((item) => item.content) };
        });
      const undone = renderRejections(live.rejections);
      const body = summaryOnly
        ? views
            .map((view) => {
              const staleCount = view.items.filter((i) => i.stale).length;
              const expCount = view.items.filter((i) => isExpired(i, currentNow)).length;
              return `- **${view.title}**: ${view.items.length} entr${view.items.length === 1 ? "y" : "ies"}${staleCount ? `, ${staleCount} MAY BE STALE` : ""}${expCount ? `, ${expCount} expired` : ""}`;
            })
            .join("\n")
        : renderMemoryViews(views);
      const hasStale = views.some((v) => v.items.some((i) => i.stale));
      const next = hasStale
        ? ['memory({target:"notes", operations:[{action:"confirm", id:"m_..."}]})', 'run_playbook({name:"consolidate"})']
        : ['memory_search({query:"..."})', 'memory({target:"notes", operations:[{action:"add", content:"..."}]})'];
      return toolResult(
        { memory: views, undoneByUser: live.rejections },
        [body, ...(undone ? [`## ${undone}`] : []), nextLine(next)].join("\n\n"),
      );
    },
  );

  server.registerTool(
    "memory",
    {
      annotations: WRITE,
      description:
        'Update agent memory so future sessions on any device know this user. Every entry has a stable id (m_xxxxxxxx). target "user" = facts about the user; "notes" = working notes, follow-ups, course conventions; "corrections" = verbatim rules. Atomic operations: add {content, course?, importance?, expires?, evidence?, evidences?, tags?}; patch {id, content?, ...}; remove {id}; confirm {id} (verifies a MAY BE STALE entry); merge {id, drop_ids, content?, ...} (folds duplicates into id in one step); supersede {id, content, ...} (replaces an outdated fact while keeping bi-temporal history). Attach 2-5 bilingual/synonym tags when helpful (e.g. ["exam","closed-book","闭卷"]). After an add, unicorn lists similar existing entries: merge them rather than leaving duplicates.',
      inputSchema: {
        target: z.enum(["user", "notes", "corrections"]),
        operations: z
          .array(
            z.object({
              action: z.enum(["add", "patch", "remove", "confirm", "merge", "supersede"]).optional().describe("Operation: add, patch, remove, confirm, merge, or supersede."),
              op: z.enum(["add", "patch", "remove", "confirm", "merge", "supersede"]).optional().describe("Alias for action."),
              id: z.string().regex(/^m_[0-9a-f]{8}$/).optional().describe("patch/remove/confirm/merge/supersede: the target entry's id."),
              drop_ids: z.array(z.string().regex(/^m_[0-9a-f]{8}$/)).min(1).max(20).optional().describe("merge: duplicate entry ids to retire into `id`."),
              content: z.string().max(1000).optional().describe("add/supersede: the new entry. patch/merge: replacement text (or span for old_text)."),
              old_text: z.string().max(400).optional().describe("patch/remove without id: a substring that identifies exactly one entry."),
              course: z.string().max(24).nullable().optional().describe("Unit code the entry is about, e.g. FIT3171, CS101, or FIT1008/FIT2085."),
              importance: z.number().int().min(1).max(5).optional().describe("1 trivia … 5 never forget (pinned in snapshot). Default 3."),
              expires: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe("YYYY-MM-DD after which the entry no longer holds."),
              evidence: z.string().max(200).nullable().optional().describe("Primary [source:item_id] of the synced item the entry rests on."),
              evidences: z.array(z.string().max(200)).max(8).nullable().optional().describe("Multiple [source:item_id] references the entry rests on."),
              tags: z.array(z.string().trim().min(1).max(40)).max(12).nullable().optional().describe("Optional bilingual/synonym tags to improve search recall."),
            }),
          )
          .min(1)
          .max(100),
        reason: z.string().trim().max(160).optional().describe("Why, in a few words (e.g. \"user said so\", \"consolidate\")."),
      },
    },
    async ({ target, operations: rawOperations, reason }) => {
      const operations: MemoryOperation[] = [];
      for (const item of rawOperations) {
        const action = item.action ?? item.op;
        if (!action) {
          return errorResult("memory_invalid", "Each operation needs `action` (add, patch, remove, confirm, merge, or supersede).", 'Example: {action:"add", content:"..."}');
        }
        const { op: _ignoredOp, ...rest } = item;
        operations.push({ ...rest, action });
      }
      const rejected = rejectedAddError(feedback, target, operations);
      if (rejected) return rejected;
      try {
        const writer = { author: "agent" as const, actor: who.actor, via: who.via, reason: reason ?? null };
        const { view, applied, touched, touchedItems = [], similar = [] } = await trackMemoryWrite(
          deps.memory,
          deps.activity,
          target,
          who,
          () => writeMemory(deps.memory, target, operations, { now: now(), writer }),
          reason ? { reason } : {},
          { selfDiffing: true },
        );
        memoryViews = memoryViews.map((existing) => (existing.target === target ? view : existing));
        const similarText = similar.length
          ? [
              "Similar entries already in memory. If a new entry restates or updates one of these, merge with action:\"merge\" (keep the older id, drop the new one):",
              ...similar.map((entry) => `- new ${entry.added} resembles ${renderEntry(entry.existing).slice(2)} (similarity ${entry.relevance.toFixed(2)})`),
            ].join("\n")
          : null;
        // Compact delta response: show only touched entries instead of echoing up to 200 rows.
        const changedLines = touchedItems.length > 0 ? touchedItems.map((item) => renderEntry(item)).join("\n") : null;
        const size = target === "notes" ? `${view.items.length} entr${view.items.length === 1 ? "y" : "ies"}` : `${view.usagePercent}% (${view.chars}/${view.limit} chars)`;
        const next = similar.length
          ? [`memory({target:"${target}", operations:[{action:"merge", id:"${similar[0]!.existing.id}", drop_ids:["${similar[0]!.added}"]}]})`]
          : ['No verification read needed — write confirmed above.'];
        const text = [
          `Applied ${applied} operation${applied === 1 ? "" : "s"} to ${view.title} (${size}).${touched.length ? ` Changed: ${touched.join(", ")}.` : ""}`,
          ...(changedLines ? [changedLines] : []),
          ...(similarText ? [similarText] : []),
          nextLine(next),
        ].join("\n\n");
        return toolResult({ memory: view, applied, touched, similar }, text);
      } catch (error) {
        if (error instanceof MemoryOperationError) {
          const hint =
            error.code === "over_limit"
              ? `Call run_playbook({name:"consolidate"}) or get_memory, then retry with merge/remove operations before adding.`
              : error.code === "readonly_target"
                ? 'Write to target "notes" instead.'
                : "Call get_memory to see the live entries, then retry with a corrected operation.";
          return errorResult(`memory_${error.code}`, error.message, hint);
        }
        return errorResult("memory_write_failed", messageOf(error), "Retry once; if it keeps failing, tell the user memory could not be saved.");
      }
    },
  );

  server.registerTool(
    "memory_search",
    {
      annotations: READ_ONLY,
      description:
        "Search memory before answering about a unit, a person, a decision or a past follow-up. Ranks entries with relevance-first multilingual scoring (0.72 relevance + 0.14 recency + 0.14 importance, plus hybrid vector RRF when configured). Matches English, Chinese, Japanese, Korean, cross-lingual academic concepts (e.g. Chinese/Japanese/Korean queries find English facts), and tags. Only high-confidence hits refresh recency.",
      inputSchema: {
        query: z.string().trim().max(200).describe("Words or a phrase to look for. Empty with course set lists that unit's entries."),
        course: z.string().max(24).optional().describe("Boost entries about this unit (or restrict when courseFilter is true), e.g. FIT3171 or FIT1008/FIT2085."),
        courseFilter: z
          .union([z.boolean(), z.string().trim().min(1).max(24)])
          .optional()
          .default(false)
          .describe("When true, restrict results strictly to `course` (or pass a unit code string directly to filter to that unit)."),
        target: z.enum(["user", "notes", "term", "corrections"]).optional(),
        limit: z.number().int().positive().max(30).optional().default(8),
      },
    },
    async ({ query, course, courseFilter, target, limit }) => {
      const store = deps.memory as Partial<MemoryItemStore>;
      if (typeof store.search !== "function") {
        return errorResult("memory_search_unavailable", "This deployment's memory store cannot search.", "Call get_memory instead.");
      }
      const effectiveCourse = course ?? (typeof courseFilter === "string" ? courseFilter : undefined);
      const strictCourse = typeof courseFilter === "string" ? true : courseFilter;
      if (!query && !effectiveCourse) {
        return errorResult("memory_search_empty", "Give a query, a course, or both.", "Call get_memory to read everything.");
      }
      const results = await store.search(query, { course: effectiveCourse ?? null, courseFilter: strictCourse, store: target, limit });
      // Selective rehearsal: reinforce only high-confidence top hits (>=0.65 relevance, max 2) to prevent Hebbian runaway.
      const toTouch = results
        .filter((result) => result.relevance >= 0.65)
        .slice(0, 2)
        .map((result) => result.item.id);
      if (toTouch.length > 0) {
        await store.touch?.(toTouch).catch(() => undefined);
      }
      const next = results.length
        ? [`memory({target:"${results[0]!.item.store === "term" ? "notes" : results[0]!.item.store}", operations:[{action:"patch", id:"${results[0]!.item.id}", content:"..."}]})`]
        : ['get_memory({summaryOnly:true})'];
      const text = results.length
        ? [
            `${results.length} entr${results.length === 1 ? "y" : "ies"}, best first (score = 0.72*rel + 0.14*rec + 0.14*imp):`,
            ...results.map(
              (result) =>
                `${renderEntry(result.item)} [${result.item.store}; score ${result.score.toFixed(2)} = 0.72*${result.relevance.toFixed(2)} + 0.14*${result.recency.toFixed(2)} + 0.14*${result.importance.toFixed(2)}]`,
            ),
            nextLine(next),
          ].join("\n")
        : [`Nothing in memory matches "${query}"${effectiveCourse ? ` for ${effectiveCourse}` : ""}.`, nextLine(next)].join("\n");
      return toolResult({ results }, text);
    },
  );

  server.registerTool(
    "run_playbook",
    {
      annotations: READ_ONLY,
      description:
        "Fetch a playbook's procedure text plus the data it needs, already queried. Follow the returned instructions yourself, then call write_brief/save_plan/label_items/memory as the procedure says — unicorn runs no model and takes no further action on its own. Playbooks: weekly-plan, decompose-assignment, forum-brief, triage, onboard (cold start: get to know the user), catch-up (what they missed while away; optional since), exam-prep (revision plan for one unit; needs course), consolidate (tidy memory: merge duplicates, retire stale and finished entries).",
      inputSchema: {
        name: z.enum(PLAYBOOK_NAMES as [PlaybookName, ...PlaybookName[]]),
        course: z.string().trim().min(1).max(20).optional().describe("exam-prep: the unit code, e.g. \"FIT2004\"."),
        since: z.string().trim().min(1).max(40).optional().describe("catch-up: ISO date the user was away from."),
      },
    },
    async ({ name, course, since }) => {
      const playbook = PLAYBOOKS.find((candidate) => candidate.id === name);
      if (!playbook) {
        return errorResult("unknown_playbook", `No playbook named "${name}".`, `Call prompts/list, or use one of: ${PLAYBOOK_NAMES.join(", ")}.`);
      }
      if (name === "exam-prep" && !course) {
        return errorResult("missing_argument", "exam-prep needs a course.", 'run_playbook({name:"exam-prep", course:"FIT2004"})');
      }
      const now = deps.now ? deps.now() : new Date();
      const data = await playbookData(name, deps.repo, deps.briefs, now, await timezoneOf(deps), { course, since, memory: deps.memory });
      const corrections = await correctionLines(deps.memory);
      const run: PlaybookRun = { name, instructions: playbook.procedure, data, corrections };
      return toolResult(run, renderPlaybookRun(run, playbook));
    },
  );

  for (const playbook of PLAYBOOKS) {
    server.registerPrompt(
      playbook.id,
      { title: playbook.title, description: playbook.description, argsSchema: promptArgsShape(playbook) },
      async () => ({
        messages: [{ role: "user" as const, content: { type: "text" as const, text: playbook.procedure } }],
      }),
    );
  }

  // user-defined tools (ADR-0035) are registered here
  if (deps.db) {
    await registerUserTools(server, { db: deps.db });
  }

  return server;
}

// --- shared result/error helpers --------------------------------------------

function rejectedAddError(feedback: MemoryFeedback, target: MemoryTarget, operations: Array<{ action: string; content?: string }>) {
  const entry = findRejectedAdd(feedback.rejections, target, operations as Parameters<typeof findRejectedAdd>[2]);
  if (!entry) return null;
  return errorResult(
    "memory_undone_by_user",
    `The user removed "${entry}" from ${MEMORY_TARGETS[target].title} in the panel, so it was not added back.`,
    "Leave it out. If the user tells you in this conversation that it is true after all, ask them to add it on the panel's Memory page.",
  );
}

function toolResult(structuredContent: unknown, text: string) {
  return { content: [{ type: "text" as const, text }], structuredContent: structuredContent as Record<string, unknown> };
}

function errorResult(code: string, message: string, hint: string) {
  return {
    content: [{ type: "text" as const, text: `Error (${code}): ${message}\nNext: ${hint}` }],
    structuredContent: { error: { code, message, hint } },
    isError: true,
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nextLine(suggestions: string[]): string {
  return `Next: ${suggestions.join(" · ")}`;
}

async function timezoneOf(deps: DoorDeps): Promise<string> {
  return (await deps.settings.get()).timezone;
}

function withLocal(iso: string | null, tz: string): string {
  if (!iso) {
    return "none";
  }
  try {
    const local = new Intl.DateTimeFormat("en-AU", { timeZone: tz, dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
    return `${iso} (${local})`;
  } catch {
    return iso;
  }
}

// --- item / bucket rendering -------------------------------------------------

function itemLine(item: ItemSummary, tz: string): string {
  const bits = [`[${item.source}:${item.itemId}] ${item.title}`];
  if (item.dueAt) {
    bits.push(`due ${withLocal(item.dueAt, tz)}`);
  }
  if (item.state) {
    bits.push(`state: ${item.state}`);
  }
  if (item.bucket) {
    bits.push(item.bucket);
  } else if (item.unlabeled) {
    bits.push("unlabeled");
  }
  if (item.staff) {
    bits.push("staff");
  }
  if (item.url) {
    bits.push(item.url);
  }
  const line = `- ${bits.join(" — ")}`;
  return item.snippet ? `${line}\n  ${item.snippet}` : line;
}

function renderItemList(items: ItemSummary[], tz: string, emptyMessage: string, next: string[]): string {
  const lines: string[] = [];
  if (items.length === 0) {
    lines.push(emptyMessage);
  } else {
    lines.push(`${items.length} item${items.length === 1 ? "" : "s"}:`);
    for (const item of items) {
      lines.push(itemLine(item, tz));
    }
  }
  lines.push(nextLine(next));
  return lines.join("\n");
}

function searchNextSuggestions(items: ItemSummary[], query: string): string[] {
  const course = items.find((item) => item.course)?.course;
  if (course) {
    return [`course({code:"${course}"})`];
  }
  return items.length === 0 ? [`upcoming({days:14})`] : [`upcoming({days:14})`];
}

function upcomingNextSuggestions(items: ItemSummary[]): string[] {
  if (items.length === 0) {
    return [`upcoming({days:30})`];
  }
  const due = items.find((item) => item.kind && ASSESSMENT_KINDS.has(item.kind));
  return due ? [`run_playbook({name:"decompose-assignment"})`, `course({code:"${due.course ?? ""}"})`].filter((s) => !s.includes('""')) : [`course({code:"${items[0]!.course ?? ""}"})`];
}

function renderBucketGroup(group: BucketGroup, tz: string): string[] {
  const header = [`## ${group.label}`];
  if (group.dueAt) {
    header.push(`due ${withLocal(group.dueAt, tz)}`);
  }
  if (group.state) {
    header.push(`(${group.state})`);
  }
  const lines = [header.join(" — ")];
  if (group.items.length === 0) {
    lines.push("Nothing here.");
  } else {
    for (const item of group.items) {
      lines.push(itemLine(item, tz));
    }
  }
  return lines;
}

function renderCourseView(view: CourseView, tz: string): string {
  if (!view.code && !view.ambiguous) {
    return [`No course matches "${view.query}".`, nextLine([`search_items({query:"${view.query}"})`])].join("\n");
  }
  if (view.ambiguous) {
    const lines = [`"${view.query}" is ambiguous — ${view.matches.length} offerings matched, none resolved as current:`];
    for (const match of view.matches) {
      lines.push(`- [${match.source}:${match.itemId}] ${match.title}${match.term ? ` (${match.term})` : ""}`);
    }
    lines.push(nextLine([`search_items({query:"${view.code ?? view.query}"})`]));
    return lines.join("\n");
  }
  const lines = [`# ${view.code}${view.term ? ` (${view.term})` : ""} — ${view.title}`, `Sources: ${view.sources.join(", ")}`];
  if (view.buckets.length === 0) {
    lines.push("No labelled items yet.");
  }
  for (const group of view.buckets) {
    lines.push(...renderBucketGroup(group, tz));
  }
  if (view.unlabeled.length > 0) {
    lines.push(`## Unlabeled (${view.unlabeled.length})`);
    for (const item of view.unlabeled) {
      lines.push(itemLine(item, tz));
    }
  }
  const next = [`upcoming({course:"${view.code}"})`];
  if (view.unlabeled.length > 0) {
    next.push(`label_items({items:[{source:"...", itemId:"...", bucket:"course/${view.code}/general"}]})`);
  }
  lines.push(nextLine(next));
  return lines.join("\n");
}

function renderLifeView(view: LifeView, tz: string): string {
  const lines = ["# Life"];
  for (const group of view.buckets) {
    lines.push(...renderBucketGroup(group, tz));
  }
  if (view.unlabeled.length > 0) {
    lines.push(`## Unlabeled (${view.unlabeled.length})`);
    for (const item of view.unlabeled) {
      lines.push(itemLine(item, tz));
    }
  }
  const next = view.unlabeled.length > 0 ? [`run_playbook({name:"triage"})`, `label_items({items:[...]})`] : [`changes_since({})`];
  lines.push(nextLine(next));
  return lines.join("\n");
}

// --- changes_since rendering -------------------------------------------------

function changeLine(event: ChangeEvent, tz: string): string {
  const bits = [`[${event.source}:${event.itemId}] ${event.type}: ${event.title}`];
  if (event.course) {
    bits.push(event.course);
  }
  bits.push(withLocal(event.at, tz));
  if (event.field) {
    bits.push(`field: ${event.field}`);
  }
  if (event.url) {
    bits.push(event.url);
  }
  let line = `- ${bits.join(" — ")}`;
  if (event.before !== null || event.after !== null) {
    line += `\n  before: ${JSON.stringify(event.before)} → after: ${JSON.stringify(event.after)}`;
  }
  return line;
}

function renderChangesPage(page: ChangesPage, tz: string): string {
  const lines: string[] = [];
  if (page.events.length === 0) {
    lines.push(`No changes since cursor ${page.nextCursor}.`);
  } else {
    lines.push(`${page.events.length} change${page.events.length === 1 ? "" : "s"} up to cursor ${page.nextCursor}:`);
    for (const event of page.events) {
      lines.push(changeLine(event, tz));
    }
  }
  const next: string[] = [];
  if (page.hasMore) {
    next.push(`changes_since({cursor:"${page.nextCursor}"})`);
  } else {
    const course = page.events.find((event) => event.course)?.course;
    next.push(course ? `course({code:"${course}"})` : `get_briefs({})`);
  }
  lines.push(nextLine(next));
  return lines.join("\n");
}

// --- briefs rendering ---------------------------------------------------------

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}

function renderBriefLine(brief: Brief): string {
  const status = brief.readAt ? `read ${brief.readAt}` : "unread";
  return `- [${brief.id}] ${brief.title} (${brief.kind}/${brief.subject}, ${status}, created ${brief.createdAt})\n${indent(brief.body)}`;
}

function renderBriefList(list: BriefList): string {
  if (list.briefs.length === 0) {
    return [`No briefs (${list.unread} unread overall).`, nextLine([`run_playbook({name:"triage"})`])].join("\n");
  }
  const lines = [`${list.briefs.length} brief${list.briefs.length === 1 ? "" : "s"} shown (${list.unread} unread overall):`];
  for (const brief of list.briefs) {
    lines.push(renderBriefLine(brief));
  }
  lines.push(nextLine([`ack_briefs({ids:["${list.briefs[0]!.id}"]})`]));
  return lines.join("\n");
}

function renderRememberResult(result: CorrectionResult, text: string): string {
  const line = { saved: `Saved: "${text}"`, duplicate: `Already remembered: "${text}"`, empty: "Nothing to remember — text was empty." }[result];
  return [line, nextLine([`get_briefs({})`])].join("\n");
}

// --- plan rendering -----------------------------------------------------------

function renderPlanResult(result: PlanResult, kind: string, subject: string): string {
  if (!result.plan) {
    return [`No ${kind} plan for "${subject}" yet.`, nextLine([`save_plan({kind:"${kind}", subject:"${subject}", content:"..."})`])].join("\n");
  }
  return [`# ${kind} plan — ${subject} (updated ${result.plan.updatedAt})`, result.plan.content, nextLine([`save_plan({kind:"${kind}", subject:"${subject}", content:"..."})`])].join("\n\n");
}

// --- label_items rendering -----------------------------------------------------

function renderLabelItemsResult(result: { updated: number; unknownItems: string[]; invalid: Array<{ source: string; itemId: string; bucket: string; reason: string }> }): string {
  const lines = [`Labelled ${result.updated} item${result.updated === 1 ? "" : "s"}.`];
  if (result.unknownItems.length > 0) {
    lines.push(`Unknown (not found): ${result.unknownItems.join(", ")}`);
  }
  for (const item of result.invalid) {
    lines.push(`Invalid bucket "${item.bucket}" for [${item.source}:${item.itemId}]: ${item.reason}`);
  }
  lines.push(nextLine([`life()`, `changes_since({})`]));
  return lines.join("\n");
}

// --- status rendering ----------------------------------------------------------

function renderStatusView(view: StatusView): string {
  const lines = ["# Status"];
  if (view.sources.length === 0) {
    lines.push("No sources are configured. The user adds them in /settings on their unicorn Worker.");
  }
  for (const source of view.sources) {
    const bits = [`${source.label} (${source.id})`, `${source.items} item${source.items === 1 ? "" : "s"}`];
    if (!source.configured) {
      bits.push("not configured");
    } else if (source.lastSyncAt) {
      bits.push(`last sync ${source.lastSyncAt}`);
    } else {
      bits.push("configured, waiting for its first sync");
    }
    if (source.lastError) {
      bits.push(`error: ${source.lastError}`);
    }
    lines.push(`- ${bits.join(" — ")}`);
  }
  lines.push(`Scheduler: ${view.scheduler.running ? "running" : "stopped"}${view.scheduler.lastCycleAt ? `, last cycle ${view.scheduler.lastCycleAt}` : ""}.`);
  lines.push(`Latest cursor: ${view.latestCursor}. Timezone: ${view.timezone}.`);
  lines.push(nextLine([`changes_since({})`]));
  return lines.join("\n");
}

// --- run_playbook ----------------------------------------------------------

// The ISO week of the user's local date: a Monday-morning run in Melbourne is still
// Sunday in UTC, and the UTC week would be last week.
function isoWeekOf(now: Date, timeZone: string): string {
  const [year, month, day] = localDateParts(now, timeZone).date.split("-").map(Number);
  const truncated = new Date(Date.UTC(year!, month! - 1, day!));
  const dayNumber = truncated.getUTCDay() || 7;
  truncated.setUTCDate(truncated.getUTCDate() + 4 - dayNumber);
  const yearStart = new Date(Date.UTC(truncated.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((truncated.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${truncated.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function subjectOf(item: ItemSummary): string {
  return `${item.source}:${item.itemId}`;
}

// The forum-brief's cursor lives in its previous brief body, on a trailing
// machine line `cursor: <n>` (see playbooks/forum-brief.md step 9) — never a
// separate table, so a fresh unicorn deploy needs no migration to keep paging.
function parseTrailingCursor(body: string | undefined | null): string | null {
  const match = body?.match(/cursor:\s*(\d+)\s*$/m);
  return match ? match[1]! : null;
}

async function correctionLines(memory: MemoryStore): Promise<string[]> {
  const note = await memory.get(CORRECTIONS_DOMAIN);
  return note.content
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^-\s*/, ""));
}

async function playbookData(
  name: PlaybookName,
  repo: DoorRepository,
  briefs: BriefStore,
  now: Date,
  timeZone: string,
  extra: { course?: string; since?: string; memory?: MemoryStore } = {},
): Promise<Record<string, JsonValue>> {
  const record = (value: Record<string, unknown>): Record<string, JsonValue> => toJson(value) as Record<string, JsonValue>;
  switch (name) {
    case "weekly-plan": {
      const isoWeek = isoWeekOf(now, timeZone);
      const [items, plan] = await Promise.all([
        repo.upcoming({ days: 14, includeOverdue: false, now }),
        repo.getPlan("weekly", isoWeek),
      ]);
      const courses = [...new Set(items.map((item) => item.course).filter((code): code is string => code !== null))].sort();
      return record({ isoWeek, upcoming: items, courses, plan });
    }
    case "decompose-assignment": {
      const items = (await repo.upcoming({ days: 21, includeOverdue: false, now })).filter((item) => ASSESSMENT_KINDS.has(item.kind));
      const planned = await repo.plannedSubjects("assignment", items.map(subjectOf));
      const candidates = items.filter((item) => !planned.has(subjectOf(item)));
      return record({ candidates });
    }
    case "forum-brief": {
      const latest = await briefs.latestByKind("forum-brief");
      const cursor = parseTrailingCursor(latest?.body) ?? "0";
      const page = await repo.changesSince({ cursor, limit: 200 });
      return record({ cursor, events: page.events, nextCursor: page.nextCursor, hasMore: page.hasMore });
    }
    case "triage": {
      const [items, courses] = await Promise.all([repo.unlabeledItems(100), repo.listKnownCourseCodes()]);
      return record({
        items,
        courses,
        bucketShapes: ["course/<CODE>/<assignment-slug>", "course/<CODE>/general", "life/events", "life/admin", "life/other"],
      });
    }
    case "onboard": {
      const [views, status, upcoming] = await Promise.all([
        extra.memory ? readAllMemory(extra.memory) : Promise.resolve([] as MemoryView[]),
        repo.sourceStatus(),
        repo.upcoming({ days: 21, includeOverdue: false, now }),
      ]);
      const term = views.find((view) => view.target === "term")?.entries ?? [];
      const memory = Object.fromEntries(views.map((view) => [view.target, view.entries]));
      return record({ memory, term, status, upcoming, today: localDateParts(now, timeZone) });
    }
    case "catch-up": {
      const latest = await briefs.latestByKind("catch-up");
      const cursor = parseTrailingCursor(latest?.body);
      const page = cursor ? await repo.changesSince({ cursor, limit: 300 }) : await repo.changesSince({ limit: 300 });
      const sinceIso = extra.since ? new Date(extra.since).toISOString() : cursor ? null : new Date(now.getTime() - 14 * 86_400_000).toISOString();
      const events = sinceIso ? page.events.filter((event) => event.at >= sinceIso) : page.events;
      const [overdue, upcoming] = await Promise.all([
        repo.upcoming({ days: 1, includeOverdue: true, now }).then((items) => items.filter((item) => item.dueAt !== null && item.dueAt < now.toISOString())),
        repo.upcoming({ days: 10, includeOverdue: false, now }),
      ]);
      return record({ since: sinceIso ?? `cursor ${cursor}`, events, nextCursor: page.nextCursor, hasMore: page.hasMore, overdue, upcoming });
    }
    case "exam-prep": {
      const code = extra.course ?? "";
      const queries = ["exam", "final", "test", "revision", "past paper"];
      const [course, upcoming, ...matches] = await Promise.all([
        repo.course(code),
        repo.upcoming({ days: 120, course: code, includeOverdue: false, now }),
        ...queries.map((query) => repo.searchItems({ query, course: code, limit: 20 }).catch((): ItemSummary[] => [])),
      ]);
      const seen = new Set<string>();
      const examItems = matches.flat().filter((item) => {
        const key = `${item.source}:${item.itemId}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      return record({ course, examItems, upcoming });
    }
    case "consolidate": {
      const store = extra.memory as Partial<MemoryItemStore> | undefined;
      if (!store || typeof store.items !== "function") {
        return record({ entries: [], term: [], stale: [], expired: [], clusters: [], endedUnits: [], unusedLowImportance: [] });
      }
      // Single DB read; clustering runs in memory (O(1) SQL queries instead of N sequential searches).
      const items = await store.items();
      const term = items.filter((item) => item.store === "term" && item.course).map((item) => item.course!);
      const termSet = new Set(term.flatMap((code) => courseParts(code)));
      const editable = items.filter((item) => item.store === "user" || item.store === "notes");
      const compact = (item: MemoryItem) => ({
        id: item.id,
        store: item.store,
        content: item.content,
        course: item.course,
        importance: item.importance,
        expires: item.expiresAt,
        evidence: item.evidence,
        tags: item.tags?.length ? item.tags : undefined,
        lastUsed: item.lastUsedAt ?? item.updatedAt,
        uses: item.useCount,
      });
      const clusterGroups = clusterSimilarItems(editable, 0.5);
      const thirtyDaysAgo = now.getTime() - 30 * 86_400_000;
      const endedUnits =
        termSet.size > 0
          ? editable.filter((item) => item.store === "notes" && item.course && !courseParts(item.course).some((p) => termSet.has(p))).map(compact)
          : [];
      const unusedLowImportanceAll = editable.filter((item) => {
        if (item.store !== "notes" || item.importance > 2 || item.useCount > 0) return false;
        const last = Date.parse(item.lastUsedAt && item.lastUsedAt > item.updatedAt ? item.lastUsedAt : item.updatedAt);
        return last < thirtyDaysAgo;
      });
      const unusedLowImportance = unusedLowImportanceAll.slice(0, 20).map(compact);
      // Keep payload compact on large stores: send full entries when <=40, otherwise send actionable lists + summary.
      const entriesPayload = editable.length <= 40 ? editable.map(compact) : [];
      return record({
        summary: {
          totalEditable: editable.length,
          entriesIncluded: entriesPayload.length,
          staleCount: items.filter((item) => item.stale).length,
          expiredCount: editable.filter((item) => isExpired(item, now)).length,
          clusterCount: clusterGroups.length,
          endedUnitCount: endedUnits.length,
          unusedLowImportanceCount: unusedLowImportanceAll.length,
        },
        entries: entriesPayload,
        term,
        stale: items.filter((item) => item.stale).map((item) => ({ ...compact(item), changed: item.stale })),
        expired: editable.filter((item) => isExpired(item, now)).slice(0, 25).map(compact),
        clusters: clusterGroups.map((group) => group.map((item) => item.id)),
        clusterDetails: clusterGroups.map((group) => group.map((item) => ({ id: item.id, store: item.store, content: item.content }))),
        endedUnits: endedUnits.slice(0, 25),
        unusedLowImportance,
        today: localDateParts(now, timeZone),
      });
    }
  }
}

function renderPlaybookRun(run: PlaybookRun, playbook: Playbook): string {
  const lines = [`# Playbook: ${playbook.title}`, playbook.procedure, "## Prefetched data", "```json", JSON.stringify(run.data, null, 2), "```"];
  lines.push(run.corrections.length > 0 ? `## Corrections\n${run.corrections.map((line) => `- ${line}`).join("\n")}` : "No corrections recorded.");
  lines.push(nextLine([`write_brief({kind:"${run.name}", subject:"...", title:"...", body:"...", idempotencyKey:"..."})`, `save_plan({kind:"weekly", subject:"...", content:"..."})`]));
  return lines.join("\n\n");
}

// --- prompts (ADR-0035): the same four playbooks, as MCP prompts ---------------

function promptArgsShape(playbook: Playbook): Record<string, z.ZodTypeAny> {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const argument of playbook.arguments) {
    shape[argument.name] = promptArgSchema(argument);
  }
  return shape;
}

function promptArgSchema(argument: PlaybookArgument): z.ZodTypeAny {
  // .describe() must come after .optional(): it attaches metadata to the
  // exact schema instance, and the SDK reads it off the outermost one when
  // building prompts/list's PromptArgument[].
  return argument.required ? z.string().describe(argument.description) : z.string().optional().describe(argument.description);
}

// --- instrumentation (ADR-0048) + memory nudge (ADR-0047) ---------------------
//
// Wraps every tool registered on this server — the fixed door tools and the user-defined ones
// registerUserTools adds later — so each call is timed and written to the activity log, and so a
// successful result's text carries a one-line memory nudge just above its closing `Next:` line.
// Patched on the instance (not per registration site) so no tool can forget either.
function instrumentTools(server: McpServer, deps: DoorDeps, nudge: string): void {
  const original = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  (server as unknown as { registerTool: (...args: unknown[]) => unknown }).registerTool = (name: unknown, config: unknown, handler: unknown) => {
    const toolName = String(name);
    const wrapped = async (...callArgs: unknown[]) => {
      const started = Date.now();
      let result: unknown;
      let thrown: unknown;
      try {
        result = await (handler as (...a: unknown[]) => Promise<unknown>)(...callArgs);
      } catch (error) {
        thrown = error;
      }
      const typed = result as { isError?: boolean; structuredContent?: { error?: { code?: string } }; content?: Array<{ type: string; text?: string }> } | undefined;
      if (deps.activity) {
        const args = callArgs.length > 1 ? callArgs[0] : undefined;
        await deps.activity
          .record({
            kind: "tool",
            name: toolName,
            status: thrown || typed?.isError ? "error" : "ok",
            errorCode: thrown ? "exception" : (typed?.structuredContent?.error?.code ?? null),
            durationMs: Date.now() - started,
            actor: deps.caller?.actor ?? null,
            via: deps.caller?.via ?? null,
            detail: { args: args ?? {}, results: countResults(typed?.structuredContent), userAgent: deps.caller?.userAgent ?? undefined },
          })
          .catch(() => undefined);
      }
      if (thrown) {
        throw thrown;
      }
      if (typed && !typed.isError && !NO_NUDGE.has(toolName) && Array.isArray(typed.content)) {
        const first = typed.content.find((entry) => entry.type === "text" && typeof entry.text === "string");
        if (first) {
          first.text = insertBeforeNext(first.text!, nudge);
        }
      }
      return result;
    };
    return original(name, config, wrapped);
  };
}

function insertBeforeNext(text: string, line: string): string {
  const index = text.lastIndexOf("\nNext: ");
  if (index === -1) {
    return text.startsWith("Next: ") ? `${line}\n${text}` : `${text}\n\n${line}`;
  }
  return `${text.slice(0, index)}\n${line}${text.slice(index)}`;
}

function countResults(structured: unknown): number | undefined {
  if (!structured || typeof structured !== "object") {
    return undefined;
  }
  for (const key of ["items", "events", "briefs", "rows", "sources", "candidates"]) {
    const value = (structured as Record<string, unknown>)[key];
    if (Array.isArray(value)) {
      return value.length;
    }
  }
  return undefined;
}

function renderMemoryViews(views: MemoryView[]): string {
  return views
    .map((view) => {
      const size = view.target === "notes" ? `${view.items.length} entries` : `${view.usagePercent}% (${view.chars}/${view.limit} chars)`;
      const header = `## ${view.title} — ${size}${view.writable ? "" : " · read-only, maintained by unicorn"}`;
      const body = view.items.length ? view.items.map((item) => renderEntry(item, { meta: view.target !== "term" })).join("\n") : "(empty)";
      return `${header}\n${body}`;
    })
    .join("\n\n");
}
