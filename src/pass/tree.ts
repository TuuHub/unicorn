// The campus pass as one tree (ADR-0069, amendment 1). Moodle, Ed and OnTrack are not tools or a
// `source` argument: they are a level of a path under each unit, because the student and their
// agent think in units ("FIT2004's assignment") and which site holds what differs per unit.
//
//   fetch(path)     read anything: a unit, a thread, a task sheet, a URL the student pasted. A path
//                   that has children lists them, so the agent can walk the tree.
//   search(query)   across the sources, optionally in one unit.
//   changes(cursor) what unicorn saw change while the agent was away (own-tools.ts).
//   act(action, path, ...)  hand in, post, reply, comment, set a status (act.ts).
//
// Underneath, every path runs the sources' own Operations (catalog-tools.ts), so their prose,
// safeguards and errors are unchanged. The shape follows the consolidation advice in Anthropic's
// "Writing tools for agents" and the search + fetch pair of ChatGPT connectors and Notion's MCP.

import { catalogTools, errorResult, failedRead, readData, runCatalogTool, shapeOutput, type CatalogTool, type ToolResult } from "./catalog-tools";
import type { ActMode, LogEntry } from "./agent-log";
import { decisionLine, type HeldAction } from "./approvals";
import { moment } from "./dates";
import { documentText, textPart } from "./file-text";
import { assessedLines, handbookText, handbookUrl, type Handbook } from "./handbook";
import { duePage, homePage } from "./home";
import { pageText } from "./pages";
import { CAMPUS_SKILL } from "./skill.generated";
import { quoteSourceText, SOURCE_TEXT_LEGEND } from "../provenance";
import { meText, type MeDeps } from "./me-page";
import { sizeLabel } from "./transfers";
import { PASS_SOURCE_LABEL, type PassSource, type Upstream } from "./upstream";

export type Params = Record<string, string>;
export type Fields = Record<string, unknown>;

export interface Call {
  source: PassSource;
  op: string;
  args: Fields;
  /** A heading when a path joins several calls. */
  label?: string;
}

interface ReadRoute {
  pattern: string;
  what: string;
  /** The Operations whose answers make up the page. */
  calls?(params: Params, options: Fields): Call[];
  /** A page no single Operation answers: it reads what it needs itself. */
  page?(params: Params, options: Fields, deps: TreeDeps): Promise<ToolResult>;
  /** What stands under the page and comes from somewhere else. Never fails the page. */
  also?(params: Params, deps: TreeDeps): Promise<string>;
  /** Named where it applies, not under every page of its kind. */
  unlisted?: boolean;
}

export const UNIT = /^[A-Za-z]{3,4}\d{4}$/;

const READS: ReadRoute[] = [
  { pattern: "/", what: "The student's units with the sites each one uses, and what is due this week.", page: (_p, _o, deps) => homePage(deps) },
  { pattern: "/me", what: "The student's own page: how they like to be helped, goals, teammates, this week's plan, notes. Also who they are on each site.", page: mePage },
  { pattern: "/due", what: "What is due, on every site: open work only (option: days, 14 unless you say).", page: (_p, o, deps) => duePage(deps, o, 14) },
  { pattern: "/guide", what: "How the student's units work and how to help them. Read it before you help with an assessment.", unlisted: true, page: async () => ({ content: [{ type: "text", text: CAMPUS_SKILL }] }) },
  { pattern: "/waiting/:id", what: "One action that needed the student's yes: still waiting, sent, or refused.", unlisted: true, page: waitingPage },
  { pattern: "/calendar", what: "Calendar events (options: days, unit).", calls: (_p, o) => [{ source: "moodle", op: "calendar", args: o }] },
  { pattern: "/messages", what: "Moodle direct messages.", calls: (_p, o) => [{ source: "moodle", op: "messages", args: o }] },
  { pattern: "/messages/:conversation", what: "One conversation.", calls: (p, o) => [{ source: "moodle", op: "conversation", args: { conversation_id: Number(p.conversation), ...o } }] },
  {
    pattern: "/:unit",
    what: "One unit across the sites: Moodle sections, OnTrack tasks, recent Ed threads.",
    calls: (p) => [
      { source: "moodle", op: "unit", args: { unit: p.unit }, label: "Moodle" },
      { source: "ontrack", op: "tasks", args: { unit: p.unit }, label: "OnTrack" },
      { source: "ed", op: "list_threads", args: { courseId: p.unit, limit: 10 }, label: "Ed, latest threads" },
    ],
  },
  { pattern: "/:unit/due", what: "What is due in this unit, on every site it uses (option: days).", page: (p, o, deps) => duePage(deps, o, 30, p.unit) },
  {
    pattern: "/:unit/grades",
    what: "The unit's marks from every site that has them.",
    calls: (p) => [
      { source: "moodle", op: "grades", args: { unit: p.unit, mode: "all", limit: 100, include_feedback: true }, label: "Moodle" },
      { source: "ontrack", op: "tasks", args: { unit: p.unit }, label: "OnTrack" },
      { source: "ed", op: "list_grades", args: { courseId: p.unit }, label: "Ed" },
    ],
    also: weights,
  },
  { pattern: "/:unit/handbook", what: "The university's handbook: what each assessment counts for, hurdles, learning outcomes, workload (option: year).", page: handbookPage },
  { pattern: "/:unit/moodle", what: "Moodle sections (option: section to open one).", calls: (p, o) => [{ source: "moodle", op: "unit", args: { unit: p.unit, ...o } }] },
  { pattern: "/:unit/moodle/sections/:section", what: "One section's activities and files.", page: sectionPage },
  { pattern: "/:unit/moodle/grades", what: "Moodle marks and feedback.", calls: (p, o) => [{ source: "moodle", op: "grades", args: { unit: p.unit, mode: "all", limit: 100, include_feedback: true, ...o } }], also: weights },
  { pattern: "/:unit/moodle/news", what: "Announcements.", calls: (p, o) => [{ source: "moodle", op: "news", args: { unit: p.unit, ...o } }] },
  { pattern: "/:unit/ed", what: "Ed threads (options: limit, offset, sort, category, answered, since).", calls: (p, o) => [{ source: "ed", op: "list_threads", args: { courseId: p.unit, ...o } }] },
  { pattern: "/:unit/ed/threads/:number", what: "One thread by its #number in the unit, as Markdown.", calls: (p) => [{ source: "ed", op: "read_thread", args: { courseId: p.unit, number: Number(p.number) } }] },
  { pattern: "/:unit/ed/lessons", what: "Lessons with progress.", calls: (p, o) => [{ source: "ed", op: "list_lessons", args: { courseId: p.unit, ...o } }] },
  { pattern: "/:unit/ed/modules", what: "Lesson modules.", calls: (p) => [{ source: "ed", op: "list_modules", args: { courseId: p.unit } }] },
  { pattern: "/:unit/ed/grades", what: "Marks on Ed lessons.", calls: (p, o) => [{ source: "ed", op: "list_grades", args: { courseId: p.unit, ...o } }] },
  { pattern: "/:unit/ed/activity", what: "The student's own recent posts.", calls: (p, o) => [{ source: "ed", op: "list_activity", args: { courseId: p.unit, ...o } }] },
  { pattern: "/:unit/ontrack", what: "OnTrack tasks with status, due dates and target grades.", calls: (p) => [{ source: "ontrack", op: "tasks", args: { unit: p.unit } }] },
  { pattern: "/:unit/ontrack/chats", what: "Unread tutor comments per task.", calls: (p) => [{ source: "ontrack", op: "chats", args: { unit: p.unit } }] },
  { pattern: "/:unit/ontrack/files", what: "Every task sheet and resource as one zip.", calls: (p) => [{ source: "ontrack", op: "unit_files", args: { unit: p.unit } }] },
  { pattern: "/:unit/ontrack/:task", what: "One task: status, dates, description, what to upload.", calls: (p) => [{ source: "ontrack", op: "task", args: { unit: p.unit, task: p.task } }] },
  { pattern: "/:unit/ontrack/:task/sheet", what: "The task sheet (PDF).", calls: (p) => [{ source: "ontrack", op: "task_sheet", args: { unit: p.unit, task: p.task } }] },
  { pattern: "/:unit/ontrack/:task/files", what: "Files staff attached to the task.", calls: (p) => [{ source: "ontrack", op: "task_files", args: { unit: p.unit, task: p.task } }] },
  { pattern: "/:unit/ontrack/:task/chat", what: "The task's comments with the tutor (reading marks them read).", calls: (p) => [{ source: "ontrack", op: "chat", args: { unit: p.unit, task: p.task } }] },
  { pattern: "/moodle/items/:ref", what: "One Moodle activity in full: brief, due date, status, grade, feedback, files.", calls: (p, o) => [{ source: "moodle", op: "item", args: { ref: refArg(p.ref), ...o } }] },
  { pattern: "/moodle/items/:ref/file", what: "The file of an item that is one: its text and a link.", unlisted: true, calls: (p) => [{ source: "moodle", op: "file", args: { ref: refArg(p.ref!) } }] },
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

export function refArg(ref: string): string | number {
  return /^\d+$/.test(ref) ? Number(ref) : ref;
}

// --- paths ---------------------------------------------------------------------------------------

export function normalizePath(input: string): string | null {
  // Copied out of a sentence or a list, an address brings the comma after it.
  const trimmed = input.trim().replace(/[;,.]+$/, "");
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

export function match(pattern: string, path: string): Params | null {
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

/** The paths one level below a pattern, with the known parts filled in. */
export function childrenOf(pattern: string, params: Params): string[] {
  const parent = pattern.split("/").filter(Boolean);
  const fill = (pattern: string) =>
    pattern
      .split("/")
      .map((segment) => (segment.startsWith(":") ? (params[segment.slice(1)] ?? `<${segment.slice(1)}>`) : segment))
      .join("/");
  return READS.filter((route) => {
    const segments = route.pattern.split("/").filter(Boolean);
    return !route.unlisted && segments.length === parent.length + 1 && parent.every((segment, index) => segment === segments[index]);
  }).map((route) => `${fill(route.pattern)} — ${route.what}`);
}

// --- running -------------------------------------------------------------------------------------

export interface TreeDeps {
  upstream: Upstream;
  active: readonly PassSource[];
  readStoredFile(id: string): Promise<ToolResult>;
  /** The student's rule for an action (agent-log.ts); absent means allow. */
  policy?: (action: string, source: PassSource, unit: string | null) => Promise<ActMode>;
  /** Keeps an action until the student says yes to it, and returns its id (approvals.ts). */
  hold?: (held: HeldAction) => Promise<string>;
  /** Where the student approves held actions. */
  approvalsUrl?: string;
  /** One of them, and what became of it. */
  waiting?: (id: string) => Promise<LogEntry | null>;
  /** The `unicorn` command is asking: it moves files itself, so pages name the command, not links. */
  terminal?: boolean;
  /** `unicorn pull` wants the file, not its text. */
  pulling?: boolean;
  /** What unicorn saw change on the thing a path opens (changes.ts). */
  history?: (path: string) => Promise<string[]>;
  /** Threads where staff posted or answered about the assessment a path opens (forum.ts). */
  staffOn?: (path: string) => Promise<string[]>;
  /** Threads the sync has kept, of all units, with these words (forum.ts). */
  keptThreads?: (query: string, limit: number) => Promise<string[]>;
  /** The staff posts of the last days, of every unit or one (changes.ts). */
  staffPosts?: (days: number, unit?: string) => Promise<string[]>;
  /** A unit in the university's handbook, in the year the student takes it unless one is given (handbook.ts). */
  handbook?: (unit: string, year?: string) => Promise<{ year: string; book: Handbook | null }>;
  /** Marks with what the marker left on each assignment (marks.ts). */
  markers?: (grades: unknown) => Promise<unknown>;
  /** The student's own page at /me (me-page.ts). */
  me?: MeDeps;
  now?: () => Date;
}

export function tool(source: PassSource, op: string): CatalogTool | undefined {
  return catalogTools().find((candidate) => candidate.source === source && candidate.operation.name === op);
}

export function textOf(result: ToolResult): string {
  return result.content.map((entry) => (entry.type === "text" ? String(entry.text) : entry.type === "resource" || entry.type === "image" ? `[${entry.type} attached]` : "")).join("\n");
}

export async function runCall(call: Call, deps: TreeDeps): Promise<ToolResult> {
  if (!deps.active.includes(call.source)) return errorResult(deps.upstream.fail(call.source, "not_set_up").message);
  const found = tool(call.source, call.op);
  if (!found) return errorResult(`${PASS_SOURCE_LABEL[call.source]} has no ${call.op}.`);
  return runCatalogTool(found, call.args, deps.upstream);
}

/** One Operation's answer as a page: files and Markdown as they are, data written out by pages.ts. */
async function readPage(call: Call, deps: TreeDeps, unit?: string): Promise<ToolResult> {
  if (!deps.active.includes(call.source)) return errorResult(deps.upstream.fail(call.source, "not_set_up").message);
  try {
    const read = await readData(call.source, call.op, call.args, deps.upstream);
    const data = call.source === "moodle" && call.op === "grades" && deps.markers ? await deps.markers(read).catch(() => read) : read;
    return shapeOutput(typeof data === "string" ? localTimes(data, deps.upstream.timeZone) : data, (value) => pageText(call.source, call.op, value, { timeZone: deps.upstream.timeZone, unit, ...(deps.upstream.moodleUrl ? { moodleUrl: deps.upstream.moodleUrl } : {}) }));
  } catch (error) {
    return failedRead(call.source, error, deps.upstream);
  }
}

async function waitingPage(params: Params, _options: Fields, deps: TreeDeps): Promise<ToolResult> {
  const entry = await deps.waiting?.(params.id!);
  if (!entry || entry.kind !== "act") return errorResult("Nothing with that id is waiting for the student.");
  // Whole, unlike the line in `changes`: this is the receipt of what was sent.
  const said = { approved: "The student said yes, and it was sent.", failed: "The student said yes, but it failed.", rejected: "The student said no. Nothing was sent." }[entry.status as string];
  return { content: [{ type: "text", text: said ? [said, entry.status === "rejected" ? "" : (entry.resultText ?? "")].filter(Boolean).join("\n") : decisionLine(entry) }], structuredContent: { decision: entry.status } };
}

/** /me: what the student wrote, and the name each site knows them by. */
async function mePage(_params: Params, _options: Fields, deps: TreeDeps): Promise<ToolResult> {
  const sites = ([["ed", "get_user"], ["ontrack", "whoami"]] as const).filter(([source]) => deps.active.includes(source));
  const [own, ...people] = await Promise.all([deps.me ? meText(deps.me, deps.upstream.timeZone) : "", ...sites.map(([source, op]) => readPage({ source, op, args: {} }, deps))]);
  const who = sites.map(([source], index) => `### ${PASS_SOURCE_LABEL[source]}\n${textOf(people[index]!)}`);
  return { content: [{ type: "text", text: [own, ...(who.length ? ["## Signed in as", ...who] : [])].filter(Boolean).join("\n\n") }] };
}

/** /<unit>/handbook, for the year the student takes the unit in, or another. */
async function handbookPage(params: Params, options: Fields, deps: TreeDeps): Promise<ToolResult> {
  const asked = options.year === undefined ? undefined : String(options.year);
  if (asked && !/^20\d\d$/.test(asked)) return errorResult(`${asked} is not a year. Use one like 2026.`);
  if (!deps.handbook) return errorResult("The handbook is not available here.");
  try {
    const { year, book } = await deps.handbook(params.unit!, asked);
    return book ? { content: [{ type: "text", text: handbookText(book) }] } : errorResult(`The ${year} handbook has no ${params.unit}. For another year, fetch the same path with options {"year": ${Number(year) - 1}}.`);
  } catch (error) {
    return errorResult(`The handbook could not be read just now (${error instanceof Error ? error.message : String(error)}). The student can open it: ${handbookUrl(params.unit!, asked ?? "current")}`);
  }
}

/** Under the marks: asked how a unit is going, an agent that had no weights made them up. */
async function weights(params: Params, deps: TreeDeps): Promise<string> {
  const { year, book } = (await deps.handbook?.(params.unit!)) ?? { year: "", book: null };
  if (!book) return year ? `The ${year} handbook has no ${params.unit}, so what each assessment counts for is not known from here.` : "";
  return [`## What each assessment counts for, from the ${book.year} handbook`, ...assessedLines(book)].join("\n");
}

/** One Moodle section, by the id the unit's list gives or by its name or week number. */
async function sectionPage(params: Params, options: Fields, deps: TreeDeps): Promise<ToolResult> {
  let section = refArg(params.section!);
  if (typeof section === "number" && section > 999 && deps.active.includes("moodle")) {
    // Moodle's driver finds a section by name or week, not by its id.
    const unit = (await readData("moodle", "unit", { unit: params.unit }, deps.upstream).catch(() => null)) as { sections?: Array<{ id?: number; name?: string }> } | null;
    section = unit?.sections?.find((candidate) => candidate.id === section)?.name ?? section;
  }
  return readPage({ source: "moodle", op: "unit", args: { unit: params.unit, section, ...options } }, deps, params.unit);
}

/** Ed's Markdown gives times as Ed does, on its own lines about a post: "**Created:** 2027-03-09T21:02:02+11:00". */
function localTimes(markdown: string, timeZone: string): string {
  return markdown.replace(/^( *- \*\*[^\n]*?(?:\*\* |\] |\*\* - |\] - ))(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d))$/gm, (_line, before: string, at: string) => `${before}${moment(at, timeZone, { year: true })}`);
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
  if (deps.terminal) return fileInTerminal(result, { name, mimeType, bytes }, call, path, options, deps);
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

/** Reads whose answer is a file. */
const FILE_READS = new Set(["moodle.file", "ontrack.task_sheet", "ontrack.task_files", "ontrack.unit_files"]);

function isFile(call: Call, deps: TreeDeps): boolean {
  return Boolean(deps.upstream.transfers) && deps.active.includes(call.source) && FILE_READS.has(`${call.source}.${call.op}`);
}

/** For `unicorn pull`: a link that only the command sees, without reading the file from its site twice. */
async function offerFile(call: Call, path: string, deps: TreeDeps, name = "the file"): Promise<ToolResult> {
  const { url } = await deps.upstream.transfers!.offerDownload(path, name, { source: call.source, op: call.op, args: call.args });
  return { content: [{ type: "text", text: `A file: ${path}` }], structuredContent: { file: { url } } };
}

/** The file's text to read. Getting the file itself is another command. */
async function fileInTerminal(result: ToolResult, file: { name: string; mimeType: string; bytes: number }, call: Call, path: string, options: Fields, deps: TreeDeps): Promise<ToolResult> {
  const what = `${file.name} (${file.mimeType}, ${sizeLabel(file.bytes)}).`;
  if (deps.pulling) return offerFile(call, path, deps, file.name);
  const save = `To save the file itself: unicorn pull ${path}`;
  const text = await documentText(result, file, deps.upstream.readText);
  if (!text) return { content: [{ type: "text", text: `${what} ${save}` }], structuredContent: { ...file } };
  const { part, from, to, total } = textPart(text, Number(options.from ?? 0));
  const span = from > 0 || to < total ? ` Its text, characters ${from} to ${to} of ${total}.${to < total ? ` For the rest, add --from ${to}.` : ""}` : " Its text:";
  return { content: [{ type: "text", text: `${what}${span}\n${quoteSourceText(part)}\n${SOURCE_TEXT_LEGEND}` }, { type: "text", text: `Pictures are not in the text, and formulas and tables can come out wrong. ${save}` }], structuredContent: { ...file } };
}

/** A file name from a site, made safe to paste into a shell. */
function shellName(name: string): string {
  const safe = name.replace(/[^\p{L}\p{N}._ -]/gu, "_").replace(/^[-.\s]+/, "");
  return safe || "file";
}

export function clock(iso: string, deps: TreeDeps): string {
  return new Intl.DateTimeFormat("en-AU", { hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "short", timeZone: deps.upstream.timeZone }).format(new Date(iso));
}

export async function fetchPath(input: { path: string; options?: Fields }, deps: TreeDeps): Promise<ToolResult> {
  const { fresh, pull, ...options } = input.options && typeof input.options === "object" ? input.options : {};
  const lists = deps.upstream.lists;
  lists?.open(fresh === true || fresh === "true");
  const result = await openPath(input.path, options, { ...deps, pulling: deps.terminal === true && pull !== undefined });
  const notes = lists?.notes(deps.upstream.timeZone) ?? [];
  return notes.length ? { ...result, content: [{ type: "text", text: notes.join("\n") }, ...result.content] } : result;
}

async function openPath(asked: string, options: Fields, deps: TreeDeps): Promise<ToolResult> {
  const path = normalizePath(asked);
  if (!path) return errorResult(`unicorn doesn't know that link. Paths start at /: fetch "/" to see the units.`);
  if (path.startsWith("/moodle/file?")) {
    const call: Call = { source: "moodle", op: "file", args: { ref: decodeURIComponent(path.slice("/moodle/file?".length)) } };
    if (deps.pulling && isFile(call, deps)) return offerFile(call, path, deps);
    return withFileLink(await readPage(call, deps), call, path, options, deps);
  }
  const stored = path.match(/^\/files\/(.+)$/);
  if (stored) {
    const result = await deps.readStoredFile(decodeURIComponent(stored[1]!));
    // The live file when Moodle still has it: its address there is what a link reads again.
    const uri = result.structuredContent?.uri;
    return typeof uri === "string" && /^https:/.test(uri) ? withFileLink(result, { source: "moodle", op: "file", args: { ref: uri } }, path, options, deps) : result;
  }
  const hit = findRead(path);
  if (!hit) {
    const parent = path.split("/").slice(0, -1).join("/") || "/";
    const near = findRead(parent);
    const children = near ? childrenOf(near.route.pattern, near.params) : [];
    return errorResult(`No path ${path}.${children.length ? ` Under ${parent}:\n${children.join("\n")}` : ' Fetch "/" to start.'}`);
  }
  const calls = hit.route.calls?.(hit.params, options) ?? [];
  if (deps.pulling && calls.length === 1 && isFile(calls[0]!, deps)) return offerFile(calls[0]!, path, deps);
  const [results, also = ""] = await Promise.all([
    hit.route.page ? hit.route.page(hit.params, options, deps).then((page) => [page]) : Promise.all(calls.map((call) => readPage(call, deps, hit.params.unit))),
    hit.route.also?.(hit.params, deps).catch(() => `The handbook could not be read just now, so what each assessment counts for is not known from here. Try /${hit.params.unit}/handbook.`),
  ]);
  const children = childrenOf(hit.route.pattern, hit.params);
  // The skill's text, for clients that don't load skills from a server.
  const guide = path !== "/" ? "" : deps.terminal ? "/guide — For an agent: how these units work and how much help to give. Read it before you help with an assessment." : CAMPUS_SKILL;

  if (results.length === 1) {
    const only = calls[0] ? await withFileLink(results[0]!, calls[0], path, options, deps) : results[0]!;
    if (only.isError) return only;
    if (also) only.content = [...only.content, { type: "text", text: also }];
    const seen = await (deps.history?.(path) ?? Promise.resolve([])).catch(() => []);
    if (seen.length) only.content = [...only.content, { type: "text", text: `Changed here since unicorn began watching:\n${seen.join("\n")}` }];
    const staff = await (deps.staffOn?.(path) ?? Promise.resolve([])).catch(() => []);
    if (staff.length) only.content = [...only.content, { type: "text", text: `Staff on Ed about this, newest first. A staff answer can change the brief, so open the ones that bear on the question:\n${staff.join("\n")}` }];
    const under = [children.length ? `Paths under ${path}:\n${children.join("\n")}` : "", guide].filter(Boolean);
    return under.length ? { ...only, content: [...only.content, { type: "text", text: under.join("\n\n") }] } : only;
  }
  // A path that joins several sources: one section per site, and a site the unit does not use says so.
  const sections = calls.map((call, index) => {
    const result = results[index]!;
    return `## ${call.label ?? PASS_SOURCE_LABEL[call.source]}\n${result.isError ? `(${textOf(result)})` : textOf(result)}`;
  });
  return {
    ...(results.every((result) => result.isError) ? { isError: true } : {}),
    content: [{ type: "text", text: [`# ${path}`, ...sections, also, children.length ? `Paths under ${path}:\n${children.join("\n")}` : ""].filter(Boolean).join("\n\n") }],
  };
}

/** Told "nothing found", an agent said that no thread mentions a thing a tutor had answered about. */
const ED_SEARCH_LIMIT = "Only titles and first posts were searched, not the answers under them. For a question about an assessment, its own page lists the threads staff answered: open the likely ones.";
const ED_ALL_UNITS = "Those are each unit's newest threads since it was first read. To search all of a unit's threads, give the unit.";

export async function searchAll(input: { query: string; unit?: string; limit?: number }, deps: TreeDeps): Promise<ToolResult> {
  const unit = input.unit && UNIT.test(input.unit) ? input.unit.toUpperCase() : undefined;
  const limit = input.limit ?? 10;
  const calls: Call[] = [
    { source: "moodle", op: "find", args: { query: input.query, limit, ...(unit ? { unit } : {}) }, label: "Moodle" },
    ...(unit ? [{ source: "ed" as const, op: "search_threads", args: { query: input.query, courseId: unit, limit }, label: `Ed in ${unit}` }] : []),
  ];
  const active = calls.filter((call) => deps.active.includes(call.source));
  const ed = deps.active.includes("ed");
  if (!active.length && !ed) return errorResult("No source that can search is connected.");
  const [results, kept] = await Promise.all([Promise.all(active.map((call) => readPage(call, deps, unit))), unit || !ed ? [] : (deps.keptThreads?.(input.query, limit) ?? Promise.resolve([])).catch(() => [])]);
  const sections = active.map((call, index) => `## ${call.label}\n${results[index]!.isError ? `(${textOf(results[index]!)})` : textOf(results[index]!)}`);
  if (ed && !unit) sections.push(["## Ed, the threads Unicorn has kept", ...(kept.length ? kept : ["Nothing found."]), ED_ALL_UNITS, ...(kept.length ? [SOURCE_TEXT_LEGEND] : [])].join("\n"));
  if (ed) sections[sections.length - 1] += `\n${ED_SEARCH_LIMIT}`;
  return {
    ...(results.length && results.every((result) => result.isError) && !kept.length ? { isError: true } : {}),
    content: [{ type: "text", text: sections.join("\n\n") }],
  };
}

// --- tool definitions ----------------------------------------------------------------------------

export const TREE_TOOL_DEFINITIONS = {
  fetch: {
    name: "fetch",
    title: "Read the student's campus",
    description: [
      "Read anything on Moodle, Ed or OnTrack by path, or by a Moodle or Ed link: one the student pasted, or a file's from a page. A path that has children lists them, so start at \"/\" and walk down.",
      "Paths start with a unit code, then the site: /FIT2004 (the unit across sites), /FIT2004/grades, /FIT2004/moodle, /FIT2004/ed, /FIT2004/ed/threads/<number>, /FIT2004/ontrack/<task>, /FIT2004/ontrack/<task>/sheet.",
      "A PDF, Word or Excel file comes back as its text, in parts when it is long (options: {from}), with a link to the file. Things with their own ids: /moodle/items/<id>, /moodle/discussions/<id>, /ed/threads/<id>, /ed/lessons/<id>, /ed/slides/<id>, /files/<id> (a spec file from changes). Also /, /due, /calendar, /messages, /me.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1, description: "A path like /FIT2004/ontrack/5.1P, or a Moodle or Ed URL." },
        options: { type: "object", description: "Rarely needed. fresh: true reads the lists on the page from the site now; without it they can be an hour old, and the page says so. The rest goes to the site: e.g. {limit, offset, days, section, since}.", additionalProperties: true },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: { title: "Read the student's campus", readOnlyHint: true, openWorldHint: true },
  },
  search: {
    name: "search",
    title: "Search the campus",
    description: "Search Moodle (activities, sections, forum subjects) and Ed threads. Give the unit when you know it: without one, only each unit's newest Ed threads are searched. Results carry paths you can fetch.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1 },
        unit: { type: "string", description: "A unit code like FIT2004, to search one unit." },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { title: "Search the campus", readOnlyHint: true, openWorldHint: true },
  },
} as const;
