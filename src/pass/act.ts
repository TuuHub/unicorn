// act(action, path, fields): doing something on Moodle, Ed or OnTrack as the student, and writing
// on their own page, /me (ADR-0069; confirmation by the student's rules since ADR-0071).
//
// Whether the student is asked first is their rule, not the agent's argument. An action that needs
// their yes is kept exactly as it would be sent and put to them in words (question()); see
// approvals.ts for where they answer. Everything else is done at once and lands in their log.

import type { Operation } from "@bunizao/cli-kit/operations";
import type { HeldAction } from "./approvals";
import { waitingLine } from "./approvals";
import { errorResult, failedRead, fitInput, readData, type ToolResult } from "./catalog-tools";
import { moment } from "./dates";
import { actMe, ME_ACTS } from "./me-page";
import { pageText } from "./pages";
import { clock, match, normalizePath, refArg, runCall, textOf, tool, UNIT, type Call, type Fields, type Params, type TreeDeps } from "./tree";
import { fieldsInTerminal, placeInTerminal } from "./terminal";
import { MAX_UPLOAD_BYTES, plainFileName, sizeLabel, type OfferedLink, type StoredUpload } from "./transfers";
import { PASS_SOURCE_LABEL, type PassSource, type Upstream } from "./upstream";

interface ActRoute {
  action: string;
  pattern: string;
  what: string;
  /** The fields the agent gives, as the student would understand them. */
  fields: string;
  /** What comes from the path is set last: a field can't point the action somewhere else. */
  call(params: Params, fields: Fields, dryRun: boolean): Call;
  /** True when the Operation has its own dry run, which then checks it before anyone is asked. */
  dryRun?: boolean;
  /** True when it hands in files, which arrive over one-time upload links. */
  takesFiles?: boolean;
  /** False when these fields make it something the student can still take back. */
  asks?(fields: Fields): boolean;
  /** Reads the name and the unit of what the path points at, when the path itself doesn't say. */
  about?(params: Params, fields: Fields, upstream: Upstream): Promise<About>;
  /** What happens if the student says yes, in one or two sentences they would use. */
  says(params: Params, args: Fields, about: About): string;
}

interface About {
  title: string | null;
  unit: string | null;
}

const ACTS: ActRoute[] = [
  {
    action: "submit",
    pattern: "/moodle/items/:ref",
    what: "Hand in a Moodle assignment.",
    fields: "files (names) and/or text; final (submit for grading; without it Moodle keeps a draft), accept_statement, replace",
    dryRun: true,
    takesFiles: true,
    call: (p, f, dryRun) => ({ source: "moodle", op: "submit", args: { files: attachmentNames(f), ...f, ref: refArg(p.ref!), dry_run: dryRun } }),
    asks: (f) => f.final === true,
    about: (p, _f, upstream) => moodleItem(p.ref!, upstream),
    says: (p, args, about) =>
      `${args.final ? "Hand in" : "Save a draft of"} ${named(about, `item ${p.ref}`)} on Moodle${about.unit ? ` (${about.unit})` : ""}${args.final ? ", for marking. You may not be able to change it afterwards" : ""}.${args.replace ? " This replaces the files that are there now." : ""}`,
  },
  {
    action: "submit",
    pattern: "/:unit/ontrack/:task",
    what: "Upload and submit an OnTrack task.",
    fields: "files (names) in the task's upload order; comment, accept_tii_eula",
    dryRun: true,
    takesFiles: true,
    call: (p, f, dryRun) => ({ source: "ontrack", op: "submit", args: { files: attachmentNames(f), ...f, unit: p.unit, task: p.task, dry_run: dryRun } }),
    says: (p) => `Hand in task ${p.task} of ${p.unit} on OnTrack.`,
  },
  {
    action: "submit",
    pattern: "/ed/slides/:slide",
    what: "Submit the saved answers of an Ed quiz slide (usually final).",
    fields: "none",
    call: (p) => ({ source: "ed", op: "submit_slide", args: { slideId: Number(p.slide) } }),
    about: (p, _f, upstream) => edSlide(p.slide!, upstream),
    says: (p, _args, about) => `Submit your saved answers to the quiz ${named(about, `slide ${p.slide}`)} on Ed${about.unit ? ` (${about.unit})` : ""}. You usually can't change them afterwards.`,
  },
  {
    action: "answer",
    pattern: "/ed/slides/:slide",
    what: "Save the choices for one Ed quiz question.",
    fields: "questionId, choices (one-based numbers), amend",
    call: (_p, f) => ({ source: "ed", op: "submit_slide_answer", args: f }),
    about: async (p, f, upstream) => {
      const [slide, questions] = await Promise.all([edSlide(p.slide!, upstream), readData("ed", "list_slide_questions", { slideId: Number(p.slide) }, upstream) as Promise<Array<{ id?: number }>>]);
      if (!questions.some((question) => question.id === Number(f.questionId))) throw new Error(`Question ${String(f.questionId ?? "(none given)")} is not on slide ${p.slide}. fetch /ed/slides/${p.slide}/questions lists them.`);
      return slide;
    },
    says: (p, args, about) => `Save choice ${list(args.choices)} for question ${String(args.questionId)} of the quiz ${named(about, `slide ${p.slide}`)} on Ed${about.unit ? ` (${about.unit})` : ""}.`,
  },
  {
    action: "post",
    pattern: "/:unit/ed",
    what: "Start a new Ed thread in the unit, as the student.",
    fields: "title, body, type (question|post|announcement), category, private, anonymous",
    call: (p, f) => ({ source: "ed", op: "create_thread", args: { ...f, courseId: p.unit } }),
    says: (p, args) => `Post a new thread in ${p.unit} on Ed. ${audience(args)}`,
  },
  {
    action: "reply",
    pattern: "/ed/threads/:thread",
    what: "Reply on an Ed thread, as the student.",
    fields: "body, toCommentId (to answer one comment), as (answer|comment), private, anonymous",
    call: (p, f) => ({ source: "ed", op: "reply_thread", args: { ...f, threadId: Number(p.thread) } }),
    about: (p, _f, upstream) => edThread(p.thread!, upstream),
    says: (p, args, about) => `Reply to ${named(about, `thread ${p.thread}`)} on Ed${about.unit ? ` (${about.unit})` : ""}. ${audience(args)}`,
  },
  {
    action: "comment",
    pattern: "/:unit/ontrack/:task",
    what: "Comment on an OnTrack task; the tutor sees it.",
    fields: "message",
    call: (p, f) => ({ source: "ontrack", op: "send_chat", args: { ...f, unit: p.unit, task: p.task } }),
    says: (p) => `Send your tutor a message on task ${p.task} of ${p.unit}, on OnTrack.`,
  },
  {
    action: "set_status",
    pattern: "/:unit/ontrack/:task",
    what: "Set an OnTrack task's status.",
    fields: "state (not_started|working_on_it|need_help)",
    call: (p, f) => ({ source: "ontrack", op: "set_task_status", args: { ...f, unit: p.unit, task: p.task } }),
    says: (p, args) => `Set task ${p.task} of ${p.unit} on OnTrack to "${String(args.state ?? "").replaceAll("_", " ")}".`,
  },
  {
    action: "mark_read",
    pattern: "/:unit/ed/lessons",
    what: "Mark Ed lessons and slides as read.",
    fields: "queries (lesson titles) or all",
    call: (p, f) => ({ source: "ed", op: "mark_lessons_read", args: { ...f, courseId: p.unit } }),
    says: (p) => `Mark Ed lessons in ${p.unit} as read.`,
  },
];

export const ACT_NAMES = [...new Set([...ACTS, ...ME_ACTS].map((route) => route.action))];

export interface ActInput {
  action: string;
  path: string;
  fields?: Fields;
  preview?: boolean;
}

export async function act(input: ActInput, deps: TreeDeps): Promise<ToolResult> {
  if (!input.action || !input.path) return { content: [{ type: "text", text: everyAction(deps) }] };
  const path = normalizePath(input.path);
  const preview = input.preview === true;
  const { reupload, ...fields } = input.fields && typeof input.fields === "object" ? input.fields : ({} as Fields);
  if (path && deps.me) {
    const own = await actMe({ action: input.action, path, fields, preview }, deps.me);
    if (own) return own;
  }
  const candidates = ACTS.filter((route) => route.action === input.action);
  const hit = path ? candidates.map((route) => ({ route, params: match(route.pattern, path) })).find((entry) => entry.params) : undefined;
  if (!hit || !hit.params) {
    const where = [...candidates, ...ME_ACTS.filter((route) => route.action === input.action)].map((route) => `${placeOf(route.pattern, deps)} — ${route.what}${fieldsOf(route, deps)}`).join("\n");
    return errorResult(where ? `${input.action} works on:\n${where}` : `Unknown action ${input.action}. Actions: ${ACT_NAMES.join(", ")}.`);
  }
  const { route, params } = hit;
  const { source, op } = route.call(params, {}, true);
  const operation = tool(source, op)?.operation;
  const given = operation ? fitInput(operation, fields) : fields;
  if (!deps.active.includes(source)) return errorResult(deps.upstream.fail(source, "not_set_up").message);

  let about: About = { title: null, unit: params.unit ?? null };
  if (route.about) {
    // Read first: a rule for one unit must hold for a thread or an assignment that has only an id.
    try {
      about = await route.about(params, given, deps.upstream);
    } catch (error) {
      return (await deps.policy?.(input.action, source, null)) === "block" ? blocked(input.action, source, null) : failedRead(source, error, deps.upstream);
    }
  }
  const { unit } = about;
  const rule = deps.policy ? await deps.policy(input.action, source, unit) : "allow";
  if (rule === "block") return blocked(input.action, source, unit);
  const asks = rule === "approve" && (route.asks?.(given) ?? true);

  // Files go straight from the agent's computer to unicorn: the first call names them and gets a
  // link each, and once they arrived the same call goes on.
  let uploads: StoredUpload[] = [];
  if (route.takesFiles && deps.upstream.transfers && !Array.isArray(given.attachments) && given.files !== undefined) {
    const gathered = await gatherUploads(path!, given.files, reupload === true, deps);
    if (!Array.isArray(gathered)) return gathered;
    uploads = gathered;
    given.files = uploads.map((upload) => upload.name);
  }
  const build = (dryRun: boolean) => {
    const call = route.call(params, stripUndefined(given), dryRun);
    return { ...call, args: { ...stripUndefined(call.args), ...(uploads.length ? { uploads } : {}) } };
  };
  const call = build(false);
  const found = tool(call.source, call.op);
  if (!found) return errorResult(`${PASS_SOURCE_LABEL[call.source]} has no ${call.op}.`);
  const problem = await invalid(found.operation, call.args);
  if (problem) return errorResult(`${route.what} ${problem}.${fieldsOf(route, deps)}`);
  if (!preview && !asks) return withUnit(await sendCall(call, deps), unit);

  // Nobody is asked about something the site would refuse.
  const plan = route.dryRun ? inWords(await runCall(build(true), deps), call, deps) : null;
  if (plan?.isError) return plan;
  const asked = terms(route.says(params, call.args, about), call.args, plan?.structuredContent);
  const words = question(asked, call.args, uploads);
  if (preview) {
    return {
      content: [
        {
          type: "text",
          text: [
            "Preview only: nothing was sent.",
            words,
            uploads.length ? `Files:\n${uploads.map((upload) => fileLine(upload, deps)).join("\n")}` : "",
            plan ? `What ${PASS_SOURCE_LABEL[source]} says about it:\n${textOf(plan)}` : "",
            asks ? "Call act again without preview and the student is asked." : "Call act again without preview to do it. The student's rules let you do this without asking.",
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
      ],
      structuredContent: { preview: true, action: input.action, path, source, unit, arguments: withoutBytes(call.args), ...(plan?.structuredContent ? { dryRun: plan.structuredContent } : {}) },
    };
  }
  if (!deps.hold) return errorResult(`The student wants to be asked before you ${input.action} on ${PASS_SOURCE_LABEL[source]}, and there is nowhere to ask them here. Nothing was sent.`);
  if (uploads.length) await deps.upstream.transfers!.hold(uploads);
  // Without this, an agent that names report.pdf again after a change hands in the older one.
  const which = uploads.length && !deps.terminal ? `\n\nThe files as they arrived here:\n${uploads.map((upload) => fileLine(upload, deps)).join("\n")}\nIf one has changed since, call act again with fields.reupload: true.` : "";
  const id = await deps.hold({ action: input.action, path: path!, source, unit, op: call.op, args: call.args, terms: asked });
  return {
    content: [{ type: "text", text: `Not sent yet: the student decides this one. ${waitingLine(deps.approvalsUrl ?? "")}\n\n${words}${which}` }],
    structuredContent: { held: true, id, question: words, action: input.action, source, unit },
  };
}

function everyAction(deps: TreeDeps): string {
  const lines = [...ACTS, ...ME_ACTS].map((route) => `${route.action} ${placeOf(route.pattern, deps)}\n  ${route.what}${fieldsOf(route, deps)}`);
  return `What act can do, and on which pages:\n${lines.join("\n")}`;
}

const placeOf = (pattern: string, deps: TreeDeps) => (deps.terminal ? placeInTerminal(pattern) : pattern);

/** What an action takes: fields for a tool call, or what to type after the page. */
function fieldsOf(route: { fields: string; call?: ActRoute["call"] }, deps: TreeDeps): string {
  if (!deps.terminal) return ` Fields: ${route.fields}.`;
  const call = route.call?.({}, {}, true);
  const takes = fieldsInTerminal(route.fields, call && tool(call.source, call.op)?.operation);
  return takes ? ` Takes ${takes}.` : "";
}

function blocked(action: string, source: PassSource, unit: string | null): ToolResult {
  const where = `${PASS_SOURCE_LABEL[source]}${unit ? ` in ${unit}` : ""}`;
  return {
    isError: true,
    content: [{ type: "text", text: `The student has turned off ${action} on ${where} for agents. Tell them what you would have done, so they can do it themselves.` }],
    structuredContent: { error: { code: "BLOCKED_BY_STUDENT", action, source, unit } },
  };
}

/** Runs an action the student approved, exactly as it was kept. */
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
      if (params) return { path: normalized, source: route.call(params, {}, true).source, unit: params.unit ?? null };
    }
  }
  const segments = normalized.split("/").filter(Boolean);
  const unit = segments[0] && UNIT.test(segments[0]) ? segments[0] : null;
  const site = (unit ? segments[1] : segments[0]) as string | undefined;
  const source = site === "moodle" || site === "ed" || site === "ontrack" ? (site as PassSource) : null;
  return { path: normalized, source, unit };
}

// --- what the student is asked -------------------------------------------------------------------

/** Claude shows a question as one paragraph of at most 4,000 characters. */
const QUESTION_CHARS = 3_600;
/** Said in words by question() or says(), or of no use to the student. */
const SAID = new Set([
  "ref", "unit", "task", "courseId", "threadId", "slideId", "questionId", "choices", "state", "final", "replace", "private", "anonymous", "dry_run",
  "title", "body", "message", "text", "comment", "files", "attachments", "uploads", "accept_statement", "accept_tii_eula",
]);

/**
 * What the student says yes to, a line each: what happens, by when, what they declare, and every
 * other setting. Not the words and files that would be sent: the panel shows those in full.
 */
function terms(says: string, args: Fields, dryRun: Record<string, unknown> | undefined): string[] {
  const parts = [says];
  const plan = (dryRun?.submission ?? dryRun) as Record<string, unknown> | undefined;
  if (typeof plan?.due === "string") parts.push(`Due ${plan.due}.`);
  if (args.accept_statement) parts.push(typeof plan?.statement === "string" ? `You declare: "${plan.statement}"` : "You also accept the submission statement.");
  if (args.accept_tii_eula) parts.push("You also accept Turnitin's licence agreement.");
  for (const [key, value] of Object.entries(args)) {
    if (!SAID.has(key) && value !== undefined && value !== null && value !== false && value !== "") parts.push(`${label(key)}: ${typeof value === "string" ? value : JSON.stringify(value)}.`);
  }
  return parts;
}

/**
 * The whole question for a conversation. The terms and the files come before the long text, so a
 * cut never hides one of them.
 */
function question(terms: string[], args: Fields, uploads: StoredUpload[]): string {
  const parts = [...terms];
  const files = uploads.length ? uploads : attachedFiles(args);
  if (files.length) parts.push(`Files: ${files.map((file) => (file.bytes ? `${file.name} (${sizeLabel(file.bytes)})` : file.name)).join(", ")}.`);
  if (typeof args.title === "string") parts.push(`Title: "${args.title}"`);
  const words = [args.body, args.message, args.text, args.comment].filter((value): value is string => typeof value === "string" && value.trim() !== "").join("\n\n");
  const start = parts.join("\n");
  if (!words) return start;
  const room = Math.max(QUESTION_CHARS - start.length, 200);
  return `${start}\nText: "${words.length <= room ? `${words}"` : `${words.slice(0, room)}…" (${words.length} characters in all; the rest is on your panel)`}`;
}

/** `pinned_until` as the student would read it: "Pinned until". */
function label(key: string): string {
  const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function audience(args: Fields): string {
  const readers = args.private ? "Only staff can read it" : "Everyone in the unit can read it";
  return `${readers}${args.anonymous ? ", and other students don't see your name" : " with your name on it"}.`;
}

function named(about: About, otherwise: string): string {
  return about.title ? `"${about.title}"` : otherwise;
}

function list(value: unknown): string {
  return Array.isArray(value) ? value.join(", ") : String(value ?? "");
}

function attachedFiles(args: Fields): Array<{ name: string; bytes: number }> {
  if (Array.isArray(args.attachments)) return (withoutBytes(args).attachments as Array<{ name: unknown; bytes: number }>).map((file) => ({ name: String(file.name), bytes: file.bytes }));
  return Array.isArray(args.files) ? args.files.map((name) => ({ name: String(name), bytes: 0 })) : [];
}

// --- what an id points at ------------------------------------------------------------------------

async function moodleItem(ref: string, upstream: Upstream): Promise<About> {
  const { item } = (await readData("moodle", "item", { ref: refArg(ref), max_chars: 200 }, upstream)) as { item: { name?: string; unit_code?: string; unit_id?: number } };
  if (item.unit_code || !item.unit_id) return { title: item.name ?? null, unit: unitCode(item.unit_code) };
  const { units = [] } = (await readData("moodle", "units", {}, upstream)) as { units?: Array<{ id: number; code?: string; name?: string }> };
  const unit = units.find((candidate) => candidate.id === item.unit_id);
  return { title: item.name ?? null, unit: unitCode(unit?.code) ?? unitCode(unit?.name) };
}

async function edThread(id: string, upstream: Upstream): Promise<About> {
  const thread = (await readData("ed", "get_thread", { threadId: Number(id) }, upstream)) as { title?: string; courseId?: number };
  return { title: thread.title ?? null, unit: await edUnit(thread.courseId, upstream) };
}

async function edSlide(id: string, upstream: Upstream): Promise<About> {
  const slide = (await readData("ed", "get_slide", { slideId: Number(id) }, upstream)) as { title?: string; courseId?: number };
  return { title: slide.title ?? null, unit: await edUnit(slide.courseId, upstream) };
}

async function edUnit(courseId: number | undefined, upstream: Upstream): Promise<string | null> {
  if (!courseId) return null;
  const courses = (await readData("ed", "list_courses", { includeArchived: true }, upstream)) as Array<{ id: number; code: string }>;
  return unitCode(courses.find((course) => course.id === courseId)?.code);
}

/** "FIT2004 S1 2027" and "FIT2004_CL_S1" are both FIT2004. */
function unitCode(text: string | undefined): string | null {
  return text?.match(/(?<![A-Za-z])[A-Za-z]{3,4}\d{4}(?!\d)/)?.[0].toUpperCase() ?? null;
}

// --- sending -------------------------------------------------------------------------------------

/** The site's answer written out like a page: the student reads it, on the panel and in a terminal. */
function inWords(result: ToolResult, call: Call, deps: TreeDeps): ToolResult {
  if (result.isError || !result.structuredContent) return result;
  return { ...result, content: [{ type: "text", text: pageText(call.source, call.op, result.structuredContent, { timeZone: deps.upstream.timeZone }) }] };
}

/** Does it, then drops the uploaded files and adds them to the result as the receipt. */
async function sendCall(call: Call, deps: TreeDeps): Promise<ToolResult> {
  const result = inWords(await runCall(call, deps), call, deps);
  // Also when it failed: part of it may have gone through.
  await deps.upstream.lists?.outdate([call.source]).catch(() => undefined);
  const uploads = Array.isArray(call.args.uploads) ? (call.args.uploads as StoredUpload[]) : [];
  if (result.isError || !uploads.length) return result;
  await deps.upstream.transfers?.discard(uploads).catch(() => undefined);
  return { ...result, content: [...result.content, { type: "text", text: `Files sent:\n${uploads.map((upload) => fileLine(upload, deps)).join("\n")}` }] };
}

function withUnit(result: ToolResult, unit: string | null): ToolResult {
  return unit ? { ...result, structuredContent: { ...result.structuredContent, unit } } : result;
}

function fileLine(upload: StoredUpload, deps: TreeDeps): string {
  return `- ${upload.name}, ${sizeLabel(upload.bytes)}, arrived ${moment(upload.arrivedAt, deps.upstream.timeZone)}, SHA-256 ${upload.sha256}`;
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
          "Then call act again with the same arguments. If you can't run a command, tell the student the file has to be handed in on the site.",
        ].join("\n\n"),
      },
    ],
    structuredContent: { needsFiles: missing, ...(deps.terminal ? { links: links.map(({ name, url }) => ({ name, url })) } : {}) },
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

function attachmentNames(fields: Fields): string[] | undefined {
  if (Array.isArray(fields.files)) return undefined;
  const list = Array.isArray(fields.attachments) ? fields.attachments : [];
  const names = list.map((entry) => (entry && typeof entry === "object" ? String((entry as { name?: unknown }).name ?? "") : "")).filter(Boolean);
  return names.length ? names : undefined;
}

// --- the tool ------------------------------------------------------------------------------------

export const ACT_TOOL_DEFINITION = {
  name: "act",
  title: "Act as the student",
  description: [
    "Do something on the student's behalf: submit (a Moodle item /moodle/items/<id>, an OnTrack task /<unit>/ontrack/<task>, or an Ed quiz slide), answer (an Ed quiz question), post (a new thread on /<unit>/ed), reply (/ed/threads/<id>), comment (to the tutor on an OnTrack task), set_status (an OnTrack task), mark_read (/<unit>/ed/lessons).",
    "Only do what the student asked for. The student's own rules decide what happens next: some actions are done at once, others are put to the student first, in this conversation or on their panel, and are sent when they say yes. You don't need to ask a second time yourself. The answer says which it was. preview: true shows what would be sent and does nothing.",
    "/me is the student's own page: post adds to a section, edit replaces one. Write there only what the student told you or agreed to, so ask them first.",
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
          "What to send. On /me: section (Preferences, Goals, Teammates, This week or Notes), text. submit: files (file names; the first call returns a one-time upload link for each) and/or text, final (without it Moodle keeps a draft), accept_statement (Moodle) or comment, accept_tii_eula (OnTrack); reupload: true to replace a file. post: title, body, type, category. reply: body. comment: message. set_status: state. answer: questionId, choices.",
      },
      preview: { type: "boolean", description: "true to see what would be sent, without sending it or asking the student." },
    },
    required: ["action", "path"],
    additionalProperties: false,
  },
  annotations: { title: "Act as the student", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
} as const;
