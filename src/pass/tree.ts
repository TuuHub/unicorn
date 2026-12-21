// The campus pass as one tree (ADR-0069, amendment 1). Moodle, Ed and OnTrack are not tools or a
// `source` argument: they are a level of a path under each unit, because the student and their
// agent think in units ("FIT2004's assignment") and which site holds what differs per unit.
//
//   fetch(path)     read anything: a unit, a thread, a task sheet, a URL the student pasted. A path
//                   that has children lists them, so the agent can walk the tree.
//   search(query)   across the sources, optionally in one unit.
//   changes(cursor) what unicorn saw change while the agent was away (own-tools.ts).
//   act(action, path, ...)  hand in, post, reply, comment, set a status. Without confirm it only
//                   previews what would be sent; with confirm it sends.
//
// Underneath, every path runs the sources' own Operations (catalog-tools.ts), so their prose,
// safeguards and errors are unchanged. The shape follows the consolidation advice in Anthropic's
// "Writing tools for agents" and the search + fetch pair of ChatGPT connectors and Notion's MCP.

import type { Operation } from "@bunizao/cli-kit/operations";
import { catalogTools, errorResult, failedRead, runCatalogTool, type CatalogTool, type ToolResult } from "./catalog-tools";
import type { ActMode } from "./agent-log";
import { edDue, onTrackDue } from "./due";
import { documentText, textPart } from "./file-text";
import { CAMPUS_SKILL } from "./skill.generated";
import { quoteSourceText, SOURCE_TEXT_LEGEND } from "../provenance";
import { actPanel, fetchPanel, PANEL_ACTS, type PanelPathDeps } from "./panel-paths";
import { MAX_UPLOAD_BYTES, plainFileName, sizeLabel, type OfferedLink, type StoredUpload } from "./transfers";
import { PASS_SOURCE_LABEL, type PassSource, type Upstream } from "./upstream";

type Params = Record<string, string>;
type Fields = Record<string, unknown>;

interface Call {
  source: PassSource;
  op: string;
  args: Fields;
  /** A heading when a path joins several calls. */
  label?: string;
  /** For what no single Operation answers: reads what it needs itself. `op` then only names it. */
  read?(deps: TreeDeps): Promise<ToolResult>;
}

interface ReadRoute {
  pattern: string;
  what: string;
  calls(params: Params, options: Fields): Call[];
}

interface ActRoute {
  action: string;
  pattern: string;
  what: string;
  /** The fields the agent gives, as the student would understand them. */
  fields: string;
  call(params: Params, fields: Fields, confirm: boolean): Call;
  /** True when the Operation has its own dry run, which then serves as the preview. */
  dryRun?: boolean;
  /** True when it hands in files, which arrive over one-time upload links. */
  takesFiles?: boolean;
}

const UNIT = /^[A-Za-z]{3,4}\d{4}$/;

const READS: ReadRoute[] = [
  {
    pattern: "/",
    what: "Today: what is due soon, unread counts, and every unit with the sites it uses.",
    calls: () => [
      { source: "moodle", op: "home", args: {}, label: "Moodle today" },
      { source: "ontrack", op: "units", args: {}, label: "OnTrack units" },
      { source: "ed", op: "list_courses", args: {}, label: "Ed courses" },
    ],
  },
  { pattern: "/me", what: "The signed-in student on each site.", calls: () => [
    { source: "ed", op: "get_user", args: {}, label: "Ed" },
    { source: "ontrack", op: "whoami", args: {}, label: "OnTrack" },
  ] },
  { pattern: "/due", what: "What is due, on every site: open work only (option: days, 14 unless you say).", calls: (_p, o) => dueCalls(o, 14) },
  { pattern: "/calendar", what: "Calendar events (options: days, unit).", calls: (_p, o) => [{ source: "moodle", op: "calendar", args: o }] },
  { pattern: "/messages", what: "Moodle direct messages.", calls: (_p, o) => [{ source: "moodle", op: "messages", args: o }] },
  { pattern: "/messages/:conversation", what: "One conversation.", calls: (p, o) => [{ source: "moodle", op: "conversation", args: { conversation_id: Number(p.conversation), ...o } }] },
  {
    pattern: "/:unit",
    what: "One unit across the sites: Moodle sections, OnTrack tasks, recent Ed threads.",
    calls: (p) => [
      { source: "moodle", op: "unit", args: { unit: p.unit }, label: "Moodle" },
      { source: "ontrack", op: "unit", args: { unit: p.unit }, label: "OnTrack" },
      { source: "ed", op: "list_threads", args: { courseId: p.unit, limit: 10 }, label: "Ed, latest threads" },
    ],
  },
  { pattern: "/:unit/due", what: "What is due in this unit, on every site it uses (option: days).", calls: (p, o) => dueCalls(o, 30, p.unit) },
  {
    pattern: "/:unit/grades",
    what: "The unit's marks from every site that has them.",
    calls: (p) => [
      { source: "moodle", op: "grades", args: { unit: p.unit, include_feedback: true }, label: "Moodle" },
      { source: "ontrack", op: "unit", args: { unit: p.unit }, label: "OnTrack (task status and grades)" },
      { source: "ed", op: "list_grades", args: { courseId: p.unit }, label: "Ed" },
    ],
  },
  { pattern: "/:unit/moodle", what: "Moodle sections (option: section to open one).", calls: (p, o) => [{ source: "moodle", op: "unit", args: { unit: p.unit, ...o } }] },
  { pattern: "/:unit/moodle/sections/:section", what: "One section's activities and files.", calls: (p, o) => [{ source: "moodle", op: "unit", args: { unit: p.unit, section: p.section, ...o } }] },
  { pattern: "/:unit/moodle/grades", what: "Moodle marks and feedback.", calls: (p, o) => [{ source: "moodle", op: "grades", args: { unit: p.unit, include_feedback: true, ...o } }] },
  { pattern: "/:unit/moodle/news", what: "Announcements.", calls: (p, o) => [{ source: "moodle", op: "news", args: { unit: p.unit, ...o } }] },
  { pattern: "/:unit/ed", what: "Ed threads (options: limit, offset, sort, category, answered, since).", calls: (p, o) => [{ source: "ed", op: "list_threads", args: { courseId: p.unit, ...o } }] },
  { pattern: "/:unit/ed/threads/:number", what: "One thread by its #number in the unit, as Markdown.", calls: (p) => [{ source: "ed", op: "read_thread", args: { courseId: p.unit, number: Number(p.number) } }] },
  { pattern: "/:unit/ed/lessons", what: "Lessons with progress.", calls: (p, o) => [{ source: "ed", op: "list_lessons", args: { courseId: p.unit, ...o } }] },
  { pattern: "/:unit/ed/modules", what: "Lesson modules.", calls: (p) => [{ source: "ed", op: "list_modules", args: { courseId: p.unit } }] },
  { pattern: "/:unit/ed/grades", what: "Marks on Ed lessons.", calls: (p, o) => [{ source: "ed", op: "list_grades", args: { courseId: p.unit, ...o } }] },
  { pattern: "/:unit/ed/activity", what: "The student's own recent posts.", calls: (p, o) => [{ source: "ed", op: "list_activity", args: { courseId: p.unit, ...o } }] },
  { pattern: "/:unit/ontrack", what: "OnTrack tasks with status, due dates and target grades.", calls: (p) => [{ source: "ontrack", op: "unit", args: { unit: p.unit } }] },
  { pattern: "/:unit/ontrack/chats", what: "Unread tutor comments per task.", calls: (p) => [{ source: "ontrack", op: "chats", args: { unit: p.unit } }] },
  { pattern: "/:unit/ontrack/files", what: "Every task sheet and resource as one zip.", calls: (p) => [{ source: "ontrack", op: "unit_files", args: { unit: p.unit } }] },
  { pattern: "/:unit/ontrack/:task", what: "One task: status, dates, description, what to upload.", calls: (p) => [{ source: "ontrack", op: "task", args: { unit: p.unit, task: p.task } }] },
  { pattern: "/:unit/ontrack/:task/sheet", what: "The task sheet (PDF).", calls: (p) => [{ source: "ontrack", op: "task_sheet", args: { unit: p.unit, task: p.task } }] },
  { pattern: "/:unit/ontrack/:task/files", what: "Files staff attached to the task.", calls: (p) => [{ source: "ontrack", op: "task_files", args: { unit: p.unit, task: p.task } }] },
  { pattern: "/:unit/ontrack/:task/chat", what: "The task's comments with the tutor (reading marks them read).", calls: (p) => [{ source: "ontrack", op: "chat", args: { unit: p.unit, task: p.task } }] },
  { pattern: "/moodle/items/:ref", what: "One Moodle activity in full: brief, due date, status, grade, feedback, files.", calls: (p, o) => [{ source: "moodle", op: "item", args: { ref: refArg(p.ref), ...o } }] },
  { pattern: "/moodle/attempts/:attempt", what: "A quiz attempt with answers and feedback.", calls: (p) => [{ source: "moodle", op: "attempt", args: { attempt: Number(p.attempt) } }] },
  { pattern: "/moodle/discussions/:discussion", what: "A Moodle forum discussion.", calls: (p, o) => [{ source: "moodle", op: "thread", args: { discussion_id: Number(p.discussion), ...o } }] },
  { pattern: "/ed/threads/:thread", what: "One Ed thread by id, as Markdown.", calls: (p) => [{ source: "ed", op: "read_thread", args: { threadId: Number(p.thread) } }] },
  { pattern: "/ed/threads/:thread/files", what: "Files attached to the thread.", calls: (p) => [{ source: "ed", op: "list_thread_files", args: { threadId: Number(p.thread) } }] },
  { pattern: "/ed/lessons/:lesson", what: "One lesson as Markdown (options: outline, fromSlide, toSlide).", calls: (p, o) => [{ source: "ed", op: "read_lesson", args: { lessonId: Number(p.lesson), ...o } }] },
  { pattern: "/ed/lessons/:lesson/files", what: "The lesson's files.", calls: (p) => [{ source: "ed", op: "list_lesson_files", args: { lessonId: Number(p.lesson) } }] },
  { pattern: "/ed/slides/:slide", what: "One slide as Markdown.", calls: (p) => [{ source: "ed", op: "read_slide", args: { slideId: Number(p.slide) } }] },
  { pattern: "/ed/slides/:slide/questions", what: "The slide's quiz questions.", calls: (p) => [{ source: "ed", op: "list_slide_questions", args: { slideId: Number(p.slide) } }] },
  { pattern: "/ed/slides/:slide/responses", what: "The student's saved answers.", calls: (p) => [{ source: "ed", op: "list_slide_responses", args: { slideId: Number(p.slide) } }] },
];

function dueCalls(options: Fields, usual: number, unit?: string): Call[] {
  const asked = Number(options.days);
  const days = Number.isFinite(asked) && asked >= 1 ? Math.min(Math.trunc(asked), 365) : usual;
  const window = (deps: TreeDeps) => ({ days, unit, now: deps.now?.() ?? new Date(), timeZone: deps.upstream.timeZone });
  return [
    { source: "moodle", op: "due", args: { ...options, days, ...(unit ? { unit } : {}) }, label: "Moodle" },
    { source: "ontrack", op: "tasks", args: {}, label: "OnTrack", read: (deps) => onTrackDue(window(deps), deps.upstream) },
    { source: "ed", op: "list_lessons", args: {}, label: "Ed lessons", read: (deps) => edDue(window(deps), deps.upstream) },
  ];
}

const ACTS: ActRoute[] = [
  {
    action: "submit",
    pattern: "/moodle/items/:ref",
    what: "Hand in a Moodle assignment.",
    fields: "files (names) and/or text; final (submit for grading; without it Moodle keeps a draft), accept_statement, replace",
    dryRun: true,
    takesFiles: true,
    call: (p, f, confirm) => ({ source: "moodle", op: "submit", args: { ref: refArg(p.ref), files: attachmentNames(f), ...f, dry_run: !confirm } }),
  },
  {
    action: "submit",
    pattern: "/:unit/ontrack/:task",
    what: "Upload and submit an OnTrack task.",
    fields: "files (names) in the task's upload order; comment, accept_tii_eula",
    dryRun: true,
    takesFiles: true,
    call: (p, f, confirm) => ({ source: "ontrack", op: "submit", args: { unit: p.unit, task: p.task, files: attachmentNames(f), ...f, dry_run: !confirm } }),
  },
  {
    action: "submit",
    pattern: "/ed/slides/:slide",
    what: "Submit the saved answers of an Ed quiz slide (usually final).",
    fields: "none",
    call: (p) => ({ source: "ed", op: "submit_slide", args: { slideId: Number(p.slide) } }),
  },
  {
    action: "answer",
    pattern: "/ed/slides/:slide",
    what: "Save the choices for one Ed quiz question.",
    fields: "questionId, choices (one-based numbers), amend",
    call: (_p, f) => ({ source: "ed", op: "submit_slide_answer", args: f }),
  },
  {
    action: "post",
    pattern: "/:unit/ed",
    what: "Start a new Ed thread in the unit, as the student.",
    fields: "title, body, type (question|post|announcement), category, private, anonymous",
    call: (p, f) => ({ source: "ed", op: "create_thread", args: { courseId: p.unit, ...f } }),
  },
  {
    action: "reply",
    pattern: "/ed/threads/:thread",
    what: "Reply on an Ed thread, as the student.",
    fields: "body, toCommentId (to answer one comment), as (answer|comment), private, anonymous",
    call: (p, f) => ({ source: "ed", op: "reply_thread", args: { threadId: Number(p.thread), ...f } }),
  },
  {
    action: "comment",
    pattern: "/:unit/ontrack/:task",
    what: "Comment on an OnTrack task; the tutor sees it.",
    fields: "message",
    call: (p, f) => ({ source: "ontrack", op: "send_chat", args: { unit: p.unit, task: p.task, ...f } }),
  },
  {
    action: "set_status",
    pattern: "/:unit/ontrack/:task",
    what: "Set an OnTrack task's status.",
    fields: "state (not_started|working_on_it|need_help)",
    call: (p, f) => ({ source: "ontrack", op: "set_task_status", args: { unit: p.unit, task: p.task, ...f } }),
  },
  {
    action: "mark_read",
    pattern: "/:unit/ed/lessons",
    what: "Mark Ed lessons and slides as read.",
    fields: "queries (lesson titles) or all",
    call: (p, f) => ({ source: "ed", op: "mark_lessons_read", args: { courseId: p.unit, ...f } }),
  },
];

export const ACT_NAMES = [...new Set(ACTS.map((route) => route.action))];

function refArg(ref: string): string | number {
  return /^\d+$/.test(ref) ? Number(ref) : ref;
}

function attachmentNames(fields: Fields): string[] | undefined {
  if (Array.isArray(fields.files)) return undefined;
  const list = Array.isArray(fields.attachments) ? fields.attachments : [];
  const names = list.map((entry) => (entry && typeof entry === "object" ? String((entry as { name?: unknown }).name ?? "") : "")).filter(Boolean);
  return names.length ? names : undefined;
}

// --- paths ---------------------------------------------------------------------------------------

export function normalizePath(input: string): string | null {
  const trimmed = input.trim();
  if (/^https?:\/\//i.test(trimmed)) return pathFromUrl(trimmed);
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length && UNIT.test(parts[0]!)) parts[0] = parts[0]!.toUpperCase();
  return `/${parts.join("/")}`;
}

/** A link the student pasted, as a path; null when it is not one unicorn knows. */
function pathFromUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (/edstem\.org$/.test(url.hostname)) {
    const thread = url.pathname.match(/\/discussion\/(\d+)/);
    if (thread) return `/ed/threads/${thread[1]}`;
    const slide = url.pathname.match(/\/lessons\/\d+\/slides\/(\d+)/);
    if (slide) return `/ed/slides/${slide[1]}`;
    const lesson = url.pathname.match(/\/lessons\/(\d+)/);
    if (lesson) return `/ed/lessons/${lesson[1]}`;
    return null;
  }
  if (url.pathname.includes("/mod/forum/discuss.php") && url.searchParams.get("d")) return `/moodle/discussions/${url.searchParams.get("d")}`;
  if (url.pathname.includes("/mod/quiz/review.php") && url.searchParams.get("attempt")) return `/moodle/attempts/${url.searchParams.get("attempt")}`;
  if (/\/mod\/[a-z]+\/view\.php$/.test(url.pathname) && url.searchParams.get("id")) return `/moodle/items/${url.searchParams.get("id")}`;
  if (url.pathname.includes("pluginfile.php") || url.pathname.includes("/webservice/")) return `/moodle/file?${encodeURIComponent(raw)}`;
  return null;
}

function match(pattern: string, path: string): Params | null {
  const want = pattern.split("/").filter(Boolean);
  const have = path.split("/").filter(Boolean);
  if (want.length !== have.length) return null;
  const params: Params = {};
  for (let index = 0; index < want.length; index += 1) {
    const segment = want[index]!;
    const value = decodeURIComponent(have[index]!);
    if (segment === ":unit") {
      if (!UNIT.test(value)) return null;
      params.unit = value.toUpperCase();
    } else if (segment.startsWith(":")) {
      params[segment.slice(1)] = value;
    } else if (segment !== value) {
      return null;
    }
  }
  return params;
}

function findRead(path: string): { route: ReadRoute; params: Params } | null {
  // Literal segments win over parameters: /FIT2004/ontrack/chats is the chats list, not a task.
  const hits = READS.map((route) => ({ route, params: match(route.pattern, path) }))
    .filter((hit): hit is { route: ReadRoute; params: Params } => hit.params !== null)
    .sort((a, b) => literalCount(b.route.pattern) - literalCount(a.route.pattern));
  return hits[0] ?? null;
}

function literalCount(pattern: string): number {
  return pattern.split("/").filter((segment) => segment && !segment.startsWith(":")).length;
}

/** The paths one level below `path`, as patterns with the known parts filled in. */
export function childrenOf(path: string, params: Params): string[] {
  const depth = path.split("/").filter(Boolean).length;
  const fill = (pattern: string) =>
    pattern
      .split("/")
      .map((segment) => (segment.startsWith(":") ? (params[segment.slice(1)] ?? `<${segment.slice(1)}>`) : segment))
      .join("/");
  const seen = new Set<string>();
  for (const route of READS) {
    const segments = route.pattern.split("/").filter(Boolean);
    if (segments.length !== depth + 1) continue;
    const parent = `/${segments.slice(0, depth).join("/")}`;
    if (!match(parent, path)) continue;
    seen.add(`${fill(route.pattern)} — ${route.what}`);
  }
  return [...seen];
}

// --- running -------------------------------------------------------------------------------------

export interface TreeDeps {
  upstream: Upstream;
  active: readonly PassSource[];
  readStoredFile(id: string): Promise<ToolResult>;
  /** The student's rule for an action (agent-log.ts); absent means allow. */
  policy?: (action: string, source: PassSource, unit: string | null) => Promise<ActMode>;
  /** Holds a confirmed action for the student's approval on the panel; returns its id. */
  hold?: (held: HeldAction) => Promise<string>;
  /** Where the student approves held actions. */
  approvalsUrl?: string;
  /** The student's panel as /panel paths (panel-paths.ts); absent in the offline evals. */
  panel?: PanelPathDeps;
  now?: () => Date;
}

export interface HeldAction {
  action: string;
  path: string;
  source: PassSource;
  unit: string | null;
  op: string;
  args: Fields;
}

/** Runs an action the student approved on the panel, exactly as the agent confirmed it. */
export async function runHeld(held: Pick<HeldAction, "source" | "op" | "args">, deps: TreeDeps): Promise<ToolResult> {
  return sendCall({ source: held.source, op: held.op, args: held.args }, deps);
}

/** Which site and unit a path or an action on it touches, for the log. */
export function locate(path: string, action?: string): { path: string | null; source: PassSource | null; unit: string | null } {
  const normalized = normalizePath(path);
  if (!normalized) return { path: null, source: null, unit: null };
  if (action) {
    for (const route of ACTS.filter((candidate) => candidate.action === action)) {
      const params = match(route.pattern, normalized);
      if (params) return { path: normalized, source: route.call(params, {}, false).source, unit: params.unit ?? null };
    }
  }
  const segments = normalized.split("/").filter(Boolean);
  const unit = segments[0] && UNIT.test(segments[0]) ? segments[0] : null;
  const site = (unit ? segments[1] : segments[0]) as string | undefined;
  const source = site === "moodle" || site === "ed" || site === "ontrack" ? (site as PassSource) : null;
  return { path: normalized, source, unit };
}

function tool(source: PassSource, op: string): CatalogTool | undefined {
  return catalogTools().find((candidate) => candidate.source === source && candidate.operation.name === op);
}

function textOf(result: ToolResult): string {
  return result.content.map((entry) => (entry.type === "text" ? String(entry.text) : entry.type === "resource" || entry.type === "image" ? `[${entry.type} attached]` : "")).join("\n");
}

async function runCall(call: Call, deps: TreeDeps): Promise<ToolResult> {
  if (!deps.active.includes(call.source)) return errorResult(deps.upstream.fail(call.source, "not_set_up").message);
  if (call.read) return call.read(deps).catch((error: unknown) => failedRead(call.source, error, deps.upstream));
  const found = tool(call.source, call.op);
  if (!found) return errorResult(`${PASS_SOURCE_LABEL[call.source]} has no ${call.op}.`);
  return runCatalogTool(found, call.args, deps.upstream);
}

/** Files up to this size also come attached; larger ones only as a link. Claude's apps cut a tool
 * result at about 150,000 characters, and base64 adds a third. */
const INLINE_FILE_BYTES = 96 * 1024;

/** A read that returned a file: its text when it is a document, and a link that puts it on the agent's computer. */
async function withFileLink(result: ToolResult, call: Call, path: string, options: Fields, deps: TreeDeps): Promise<ToolResult> {
  const transfers = deps.upstream.transfers;
  const file = result.structuredContent as { name?: unknown; mimeType?: unknown; bytes?: unknown; uri?: unknown } | undefined;
  if (result.isError || !transfers || typeof file?.name !== "string" || typeof file.mimeType !== "string" || typeof file.bytes !== "number") return result;
  const { name, mimeType, bytes } = file as { name: string; mimeType: string; bytes: number };
  const [link, text] = await Promise.all([
    transfers.offerDownload(path, name, { source: call.source, op: call.op, args: call.args }),
    documentText(result, { name, mimeType, bytes }, deps.upstream.readText),
  ]);
  const what = `${name} (${mimeType}, ${sizeLabel(bytes)}).`;
  const download = `The link works once, until ${clock(link.expiresAt, deps)}. Run this on its own, not joined to other commands:\ncurl -g -o '${shellName(name)}' '${link.url}'`;
  if (text) {
    const { part, from, to, total } = textPart(text, Number(options.from ?? 0));
    const span = from > 0 || to < total ? ` Its text, characters ${from} to ${to} of ${total}.${to < total ? ` For the rest, fetch the same path with options {"from": ${to}}.` : ""}` : " Its text:";
    return {
      content: [
        { type: "text", text: `${what}${span}\n${quoteSourceText(part)}\n${SOURCE_TEXT_LEGEND}` },
        { type: "text", text: `Pictures are not in the text, and formulas and tables can come out wrong. If you need those, download the file. ${download}` },
      ],
      structuredContent: { ...file },
    };
  }
  const attached = bytes <= INLINE_FILE_BYTES;
  return {
    content: [
      ...(attached ? result.content : []),
      { type: "text", text: `${what}${attached ? "" : " Too large to attach here."} To have it on your computer, download it. ${download}` },
    ],
    structuredContent: { ...file },
  };
}

/** A file name from a site, made safe to paste into a shell. */
function shellName(name: string): string {
  const safe = name.replace(/[^\p{L}\p{N}._ -]/gu, "_").replace(/^[-.\s]+/, "");
  return safe || "file";
}

function clock(iso: string, deps: TreeDeps): string {
  const timeZone = deps.panel?.timeZone;
  return new Intl.DateTimeFormat("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "short", ...(timeZone ? { timeZone } : {}) }).format(new Date(iso));
}

export async function fetchPath(input: { path: string; options?: Fields }, deps: TreeDeps): Promise<ToolResult> {
  const path = normalizePath(input.path);
  if (!path) return errorResult(`unicorn doesn't know that link. Paths start at /: fetch "/" to see the units.`);
  const options = input.options && typeof input.options === "object" ? input.options : {};
  if (path.startsWith("/moodle/file?")) {
    const call: Call = { source: "moodle", op: "file", args: { ref: decodeURIComponent(path.slice("/moodle/file?".length)) } };
    return withFileLink(await runCall(call, deps), call, path, options, deps);
  }
  const stored = path.match(/^\/files\/(.+)$/);
  if (stored) {
    const result = await deps.readStoredFile(decodeURIComponent(stored[1]!));
    // The live file when Moodle still has it: its address there is what a link reads again.
    const uri = result.structuredContent?.uri;
    return typeof uri === "string" && /^https:/.test(uri) ? withFileLink(result, { source: "moodle", op: "file", args: { ref: uri } }, path, options, deps) : result;
  }
  if (deps.panel) {
    const panel = await fetchPanel(path, deps.panel);
    if (panel) return panel;
  }

  const hit = findRead(path);
  if (!hit) {
    const parent = path.split("/").slice(0, -1).join("/") || "/";
    const near = findRead(parent);
    const children = near ? childrenOf(parent, near.params) : [];
    return errorResult(`No path ${path}.${children.length ? ` Under ${parent}:\n${children.join("\n")}` : ' Fetch "/" to start.'}`);
  }
  const calls = hit.route.calls(hit.params, options);
  const results = await Promise.all(calls.map((call) => runCall(call, deps)));
  const children = childrenOf(path, hit.params);
  // The skill's text, for clients that don't load skills from a server.
  const guide = path === "/" ? CAMPUS_SKILL : "";
  if (path === "/" && deps.panel) children.push("/panel — the student's panel: their notes and messages for you, and this week's plan");

  if (calls.length === 1) {
    const only = await withFileLink(results[0]!, calls[0]!, path, options, deps);
    if (!children.length || only.isError) return only;
    return { ...only, content: [...only.content, { type: "text", text: `Paths under ${path}:\n${children.join("\n")}` }] };
  }
  // A path that joins several sources: one section per site, and a site the unit does not use says so.
  const sections = calls.map((call, index) => {
    const result = results[index]!;
    return `## ${call.label ?? PASS_SOURCE_LABEL[call.source]}\n${result.isError ? `(${textOf(result)})` : textOf(result)}`;
  });
  const structured = Object.fromEntries(
    calls.map((call, index) => [call.label ?? call.source, results[index]!.isError ? { error: textOf(results[index]!) } : (results[index]!.structuredContent ?? null)]),
  );
  return {
    ...(results.every((result) => result.isError) ? { isError: true } : {}),
    content: [{ type: "text", text: [`# ${path}`, ...sections, children.length ? `Paths under ${path}:\n${children.join("\n")}` : "", guide].filter(Boolean).join("\n\n") }],
    structuredContent: { path, sections: structured, children },
  };
}

export async function searchAll(input: { query: string; unit?: string; limit?: number }, deps: TreeDeps): Promise<ToolResult> {
  const unit = input.unit && UNIT.test(input.unit) ? input.unit.toUpperCase() : undefined;
  const limit = input.limit ?? 10;
  const calls: Call[] = [{ source: "moodle", op: "find", args: { query: input.query, limit, ...(unit ? { unit } : {}) }, label: "Moodle (fetch /moodle/items/<id> or /moodle/discussions/<id>)" }];
  if (unit) calls.push({ source: "ed", op: "search_threads", args: { query: input.query, courseId: unit, limit }, label: `Ed in ${unit} (fetch /ed/threads/<id>)` });
  const active = calls.filter((call) => deps.active.includes(call.source));
  if (!active.length) return errorResult("No source that can search is connected.");
  const results = await Promise.all(active.map((call) => runCall(call, deps)));
  const sections = active.map((call, index) => `## ${call.label}\n${results[index]!.isError ? `(${textOf(results[index]!)})` : textOf(results[index]!)}`);
  if (!unit) sections.push("## Ed\n(Ed searches one unit at a time: pass unit.)");
  return {
    ...(results.every((result) => result.isError) ? { isError: true } : {}),
    content: [{ type: "text", text: sections.join("\n\n") }],
    structuredContent: Object.fromEntries(active.map((call, index) => [call.source, results[index]!.structuredContent ?? null])),
  };
}

export async function act(input: { action: string; path: string; fields?: Fields; confirm?: boolean }, deps: TreeDeps): Promise<ToolResult> {
  const path = normalizePath(input.path);
  if (path && deps.panel) {
    // The student's own panel: no site is touched, so the rules for acting on the sites don't apply.
    const panel = await actPanel({ action: input.action, path, fields: input.fields && typeof input.fields === "object" ? input.fields : {}, confirm: input.confirm === true }, deps.panel);
    if (panel) return panel;
  }
  const candidates = ACTS.filter((route) => route.action === input.action);
  const hit = path ? candidates.map((route) => ({ route, params: match(route.pattern, path) })).find((entry) => entry.params) : undefined;
  if (!hit || !hit.params) {
    const where = candidates.map((route) => `${route.pattern} — ${route.what} Fields: ${route.fields}.`).join("\n");
    return errorResult(where ? `${input.action} works on:\n${where}` : `Unknown action ${input.action}. Actions: ${ACT_NAMES.join(", ")}.`);
  }
  const { reupload, ...given } = input.fields && typeof input.fields === "object" ? input.fields : ({} as Fields);
  const confirm = input.confirm === true;
  const source = hit.route.call(hit.params, {}, false).source;
  const unit = hit.params.unit ?? null;
  const mode = deps.policy ? await deps.policy(input.action, source, unit) : "allow";
  const where = `${PASS_SOURCE_LABEL[source]}${unit ? ` in ${unit}` : ""}`;
  if (mode === "block") {
    return {
      isError: true,
      content: [{ type: "text", text: `The student has turned off ${input.action} on ${where} for agents. Tell them what you would have done, so they can do it themselves.` }],
      structuredContent: { error: { code: "BLOCKED_BY_STUDENT", action: input.action, source, unit } },
    };
  }
  // Files go straight from the agent's computer to unicorn: the first call names them and gets a
  // link each, and once they arrived the same call previews.
  let uploads: StoredUpload[] = [];
  if (hit.route.takesFiles && deps.upstream.transfers && !Array.isArray(given.attachments) && given.files !== undefined) {
    if (!deps.active.includes(source)) return errorResult(deps.upstream.fail(source, "not_set_up").message);
    const gathered = await gatherUploads(path!, given.files, reupload === true, deps);
    if (!Array.isArray(gathered)) return gathered;
    uploads = gathered;
    given.files = uploads.map((upload) => upload.name);
  }
  const call = hit.route.call(hit.params, stripUndefined(given), confirm);
  const found = tool(call.source, call.op);
  if (!found) return errorResult(`${PASS_SOURCE_LABEL[call.source]} has no ${call.op}.`);
  const args = { ...stripUndefined(call.args), ...(uploads.length ? { uploads } : {}) };
  const waits = mode === "approve" && deps.hold;
  if (!confirm) {
    const problem = await invalid(found.operation, args);
    if (problem) return errorResult(`${hit.route.what} ${problem}. Fields: ${hit.route.fields}.`);
    const preview = hit.route.dryRun ? await runCall({ ...call, args }, deps) : null;
    if (preview?.isError) return preview;
    const sent = JSON.stringify(withoutBytes(args), null, 1);
    return {
      content: [
        {
          type: "text",
          text: [
            `Preview only: nothing was sent. ${hit.route.what} On ${PASS_SOURCE_LABEL[call.source]}, as the student:`,
            preview ? textOf(preview) : sent,
            uploads.length ? `Files:\n${uploads.map(fileLine).join("\n")}` : "",
            waits
              ? `Show the student exactly this. The student wants to approve ${input.action} on ${where} themselves: once they say yes, call act again with confirm: true and it waits for their approval on the panel${deps.approvalsUrl ? ` (${deps.approvalsUrl})` : ""}.`
              : "Show the student exactly this and ask. Call act again with the same arguments and confirm: true only after they say yes.",
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
      ],
      structuredContent: { preview: true, action: input.action, path, source: call.source, arguments: withoutBytes(args), ...(preview?.structuredContent ? { dryRun: preview.structuredContent } : {}) },
    };
  }
  if (waits) {
    if (uploads.length) await deps.upstream.transfers!.hold(uploads);
    const id = await deps.hold!({ action: input.action, path: path!, source: call.source, unit, op: call.op, args });
    return {
      content: [{ type: "text", text: `Waiting for the student's approval on the panel${deps.approvalsUrl ? ` (${deps.approvalsUrl})` : ""}. Nothing was sent yet; it is sent when they approve. Tell them it is waiting there.` }],
      structuredContent: { held: true, id, action: input.action, source: call.source, unit },
    };
  }
  return sendCall({ ...call, args }, deps);
}

/** Does it, then drops the uploaded files and adds them to the result as the receipt. */
async function sendCall(call: Call, deps: TreeDeps): Promise<ToolResult> {
  const result = await runCall(call, deps);
  const uploads = Array.isArray(call.args.uploads) ? (call.args.uploads as StoredUpload[]) : [];
  if (result.isError || !uploads.length) return result;
  await deps.upstream.transfers?.discard(uploads).catch(() => undefined);
  return { ...result, content: [...result.content, { type: "text", text: `Files sent:\n${uploads.map(fileLine).join("\n")}` }] };
}

function fileLine(upload: StoredUpload): string {
  return `- ${upload.name}, ${sizeLabel(upload.bytes)}, SHA-256 ${upload.sha256}`;
}

/** The uploads for these names, or, while any is missing, the answer that asks for them. */
async function gatherUploads(path: string, files: unknown, reupload: boolean, deps: TreeDeps): Promise<StoredUpload[] | ToolResult> {
  const names = (Array.isArray(files) ? files : [files]).map((entry) => String(typeof entry === "string" ? entry : ((entry as { name?: unknown } | null)?.name ?? "")).split("/").pop()!.trim());
  const bad = names.find((name) => !plainFileName(name));
  if (bad !== undefined) return errorResult(`${JSON.stringify(bad)} is not a plain file name. Give names like report.pdf.`);
  if (!names.length) return errorResult("files is empty: name the files to hand in.");
  if (new Set(names).size !== names.length) return errorResult("Two files have the same name. Rename one.");
  const transfers = deps.upstream.transfers!;
  const arrived = await Promise.all(names.map((name) => (reupload ? null : transfers.received(path, name))));
  if (arrived.every((upload) => upload !== null)) return arrived as StoredUpload[];
  const missing = names.filter((_name, index) => !arrived[index]);
  const links: OfferedLink[] = [];
  for (const name of missing) links.push(await transfers.offerUpload(path, name));
  return {
    content: [
      {
        type: "text",
        text: [
          `Nothing was handed in. Upload ${missing.length === 1 ? "this file" : "these files"} from your computer first (at most ${sizeLabel(MAX_UPLOAD_BYTES)}${missing.length === 1 ? "). The link" : " each). Each link"} works once, until ${clock(links[0]!.expiresAt, deps)}. Run ${missing.length === 1 ? "this on its own, not joined to other commands" : "each on its own, not joined to other commands"}:`,
          links.map((link) => `curl -g -T '${link.name}' '${link.url}'`).join("\n"),
          "Then call act again with the same arguments to see the preview. If you can't run a command, tell the student the file has to be handed in on the site.",
        ].join("\n\n"),
      },
    ],
    structuredContent: { needsFiles: missing },
  };
}

async function invalid(operation: Operation, args: Fields): Promise<string | null> {
  const { attachments: _attachments, uploads: _uploads, ...rest } = args;
  const result = (await operation.input["~standard"].validate(rest)) as { issues?: ReadonlyArray<{ message: string; path?: ReadonlyArray<unknown> }> };
  if (!result.issues?.length) return null;
  return result.issues.map((issue) => `${(issue.path ?? []).map((key) => (typeof key === "object" && key && "key" in key ? String((key as { key: unknown }).key) : String(key))).join(".") || "input"}: ${issue.message}`).join("; ");
}

function stripUndefined(fields: Fields): Fields {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function withoutBytes(given: Fields): Fields {
  const { uploads: _uploads, ...args } = given;
  if (!Array.isArray(args.attachments)) return args;
  return {
    ...args,
    attachments: args.attachments.map((entry) => {
      const file = entry as { name?: unknown; content_base64?: unknown };
      return { name: file.name, bytes: typeof file.content_base64 === "string" ? Math.floor((file.content_base64.length * 3) / 4) : 0 };
    }),
  };
}

// --- tool definitions ----------------------------------------------------------------------------

export const TREE_TOOL_DEFINITIONS = {
  fetch: {
    name: "fetch",
    title: "Read the student's campus",
    description: [
      "Read anything on Moodle, Ed or OnTrack by path, or by a Moodle or Ed link the student pasted. A path that has children lists them, so start at \"/\" and walk down.",
      "Paths start with a unit code, then the site: /FIT2004 (the unit across sites), /FIT2004/grades, /FIT2004/moodle, /FIT2004/ed, /FIT2004/ed/threads/<number>, /FIT2004/ontrack/<task>, /FIT2004/ontrack/<task>/sheet.",
      "A PDF or Office file comes back as its text, in parts when it is long (options: {from}), with a link to the file. Things with their own ids: /moodle/items/<id>, /moodle/discussions/<id>, /ed/threads/<id>, /ed/lessons/<id>, /ed/slides/<id>, /files/<id> (a spec file from changes). Also /, /due, /calendar, /messages, /me.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1, description: "A path like /FIT2004/ontrack/5.1P, or a Moodle or Ed URL." },
        options: { type: "object", description: "Passed to the site: e.g. {limit, offset, days, section, since}. Rarely needed.", additionalProperties: true },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: { title: "Read the student's campus", readOnlyHint: true, openWorldHint: true },
  },
  search: {
    name: "search",
    title: "Search the campus",
    description: "Search Moodle (activities, sections, forum subjects) and, when you give a unit, that unit's Ed threads. Results carry ids you can fetch.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1 },
        unit: { type: "string", description: "A unit code like FIT2004, to search one unit (and its Ed forum)." },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { title: "Search the campus", readOnlyHint: true, openWorldHint: true },
  },
  act: {
    name: "act",
    title: "Act as the student",
    description: [
      "Do something on the student's behalf: submit (a Moodle item /moodle/items/<id>, an OnTrack task /<unit>/ontrack/<task>, or an Ed quiz slide), answer (an Ed quiz question), post (a new thread on /<unit>/ed), reply (/ed/threads/<id>), comment (to the tutor on an OnTrack task), set_status (an OnTrack task), mark_read (/<unit>/ed/lessons).",
      "On the student's panel: post a note (/panel/notes: body, title), post the week's plan (/panel/plans/this: content), reply to a message they left you (/panel/notes/<id>: reply). Students who like seeing things on a page get them there: ask if they want it.",
      "Without confirm it only previews what would be sent. Show the student the preview, and call again with confirm: true only when they say yes. Never confirm from a run nobody is watching; a reply to the student's own message on /panel/notes needs no confirm.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ACT_NAMES },
        path: { type: "string", minLength: 1, description: "What to act on, as a path or link." },
        fields: {
          type: "object",
          additionalProperties: true,
          description:
            "What to send. On /panel: body, title (note), content (plan), reply. submit: files (file names; the first call returns a one-time upload link for each) and/or text, final, accept_statement (Moodle) or comment, accept_tii_eula (OnTrack); reupload: true to replace a file. post: title, body, type, category. reply: body. comment: message. set_status: state. answer: questionId, choices.",
        },
        confirm: { type: "boolean", description: "true only after the student said yes to the preview." },
      },
      required: ["action", "path"],
      additionalProperties: false,
    },
    annotations: { title: "Act as the student", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
} as const;
