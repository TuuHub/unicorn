// What the sources return, written as pages an agent reads: one line a thing, dates in the
// student's time zone, and the path that opens it. The sources answer programs, so their JSON has
// ids without addresses, times in UTC, and three spellings of each date.
//
// Lists the student uses every day have their own writer below. Everything else goes through
// `outline`, which leaves out what is empty and keeps every other field, so a page never hides
// something the source said.

import { quoteSourceText, SOURCE_TEXT_LEGEND } from "../provenance";
import { dayLabel, moment } from "./dates";
import { lost } from "./marks";
import type { PassSource } from "./upstream";

export interface PageContext {
  timeZone: string;
  /** The unit code in the path, when it has one. */
  unit?: string;
  /** Moodle's own address, for a page the student has to open there. */
  moodleUrl?: string;
}

type Row = Record<string, unknown>;
type Writer = (data: Row, page: PageContext) => string[];

/** One source's answer as text. */
export function pageText(source: PassSource, op: string, data: unknown, page: PageContext): string {
  const writer = WRITERS[`${source}.${op}`];
  const lines = writer ? writer((Array.isArray(data) ? { rows: data } : (data ?? {})) as Row, page) : outline(unwrap(data), page);
  const text = lines.join("\n").trim() || "Nothing here.";
  return text.includes("⟪") ? `${text}\n${SOURCE_TEXT_LEGEND}` : text;
}

// --- lists with their own writer -----------------------------------------------------------------

const WRITERS: Record<string, Writer> = {
  "moodle.unit": (data, page) => {
    const unit = row(data.unit);
    const code = codeOf(unit.code) || page.unit || "";
    const current = row(unit.current_section);
    const head = [`${str(unit.name) || code}${unit.start ? `, ${span(unit.start, unit.end, page)}` : ""}.`];
    if (current.name) head.push(`This week: ${str(current.name)}. ${sectionPath(code, current.id)}`);
    const sections = rows(data.sections).flatMap((section) => {
      if (!Array.isArray(section.activities)) return [`- ${str(section.name)}${count(section.activity_count, "activity", "activities", ", ")}${flag(section.hidden, "hidden")}. ${sectionPath(code, section.id)}`];
      return [`## ${str(section.name)}`, ...rows(section.activities).flatMap((activity) => activityLines(activity, page))];
    });
    return [...head, ...sections, ...paging(data)];
  },
  "moodle.item": (data, page) => {
    const { files: attached, submission, feedback, ...item } = row(data.item);
    // Its name and kind first. The numbers Moodle keeps it under say nothing to a reader, and the
    // address stands alone so that it can be copied.
    const { id: _id, unit_id: _unit, section_id: _section, completion: _completion, available, name, type, url, ...facts } = item;
    const kind = type === "assign" ? "assignment" : str(type);
    const { files: handedIn, ...submitted } = row(submission);
    const { files: marked, ...feedbackText } = row(feedback);
    const lines = [
      `${str(name) || "Untitled"}${kind ? ` (${kind})` : ""}.${available === false ? " Not open to the student yet." : ""}`,
      ...outline(unwrap({ ...data, item: { ...facts, submission: submitted, feedback: feedbackText } }), page),
      ...files(attached),
      ...files(handedIn, "Handed in"),
      ...files(marked, "From the marker"),
      ...(item.type === "assign" && said(item.grade) ? withoutFeedback(row(feedback)) : []),
    ];
    // A video, a link or another company's tool: Moodle's page for it is only the name.
    if (Object.entries({ ...item, attached, submission, feedback }).some(([key, value]) => filled(value) && !BARE.has(key))) return said(url) ? [...lines, `On Moodle: ${str(url)}`] : lines;
    // These stand inside the unit's page and have none of their own.
    if (item.type === "label" || item.type === "cms") return [...lines, "Unicorn found no text on it. The student can see it on the unit's Moodle page."];
    return [...lines, `Unicorn found no text, date or file on it. The student can open it${page.moodleUrl ? `: ${page.moodleUrl}/mod/${str(item.type)}/view.php?id=${str(item.id)}` : " on Moodle."}`];
  },
  "moodle.find": (data) => [...rows(data.results).map((hit) => `- ${findLine(hit)}`), ...found(rows(data.results).length, data.total)],
  "moodle.news": (data, page) => [
    ...rows(data.news).flatMap((item) => {
      const post = row(item.post);
      return [`- ${codeOf(item.unit_code)} ${quote(item.name)} by ${str(row(post.author).name) || "staff"}, ${date(post.created ?? post.time_created, page)}. /moodle/discussions/${str(item.id)}`, ...prose(post.message_text)];
    }),
    ...found(rows(data.news).length, data.total),
  ],
  "moodle.thread": (data, page) => {
    const thread = row(data.thread);
    return [`${quote(thread.name)}, ${str(thread.posts_total) || rows(thread.posts).length} posts.`, ...rows(thread.posts).flatMap((post) => [`- ${str(row(post.author).name) || "Someone"}, ${date(post.created ?? post.time_created, page)}${post.parent_id ? `, answering post ${str(post.parent_id)}` : ""} (post ${str(post.id)})`, ...prose(post.message_text), ...files(post.attachments), ...links(post.links)])];
  },
  "moodle.grades": (data, page) => {
    const units = rows(data.grades).flatMap((unit) => {
      const total = mark(unit.total_grade, unit.total_range, unit.total_percentage);
      return [
        `${codeOf(unit.code)}: ${str(unit.graded)} of ${str(unit.total)} items have a mark${total ? `, total so far ${total}` : ""}.`,
        ...returnedFiles(rows(unit.items)),
        ...rows(unit.items).flatMap((item) => [
          `- ${str(item.name)}${item.type ? ` (${str(item.type)})` : ""}: ${mark(item.grade, item.range, item.percentage) || "no mark"}${said(item.weight) ? `, weight ${str(item.weight)}` : ""}.${item.id ? ` /moodle/items/${str(item.id)}` : ""}`,
          ...(said(item.grade) ? fromMarker(item, page) : []),
        ]),
      ];
    });
    if (!units.length) return units;
    const more = data.has_more === true ? [`There is more: fetch /<unit>/moodle/grades with options {"offset": ${Number(data.offset ?? 0) + Number(data.returned ?? 0)}}.`] : [];
    return [...units, ...more, ...ABOUT_MARKS];
  },
  "moodle.calendar": (data, page) => [
    ...rows(data.events).flatMap((event) => {
      const id = /[?&]id=(\d+)/.exec(str(event.url))?.[1];
      return [`- ${date(event.starts_at, page)} ${[event.course_name, event.name].map(str).filter(Boolean).join(": ")}${event.location ? `, ${str(event.location)}` : ""}.${id ? ` /moodle/items/${id}` : ""}`, ...prose(event.description)];
    }),
    ...found(rows(data.events).length, data.total),
  ],
  "ontrack.tasks": (data, page) =>
    rows(data.rows).map((task) => {
      const due = str(task.deadline ?? task.due_date ?? task.target_date).slice(0, 10);
      const grade = said(task.grade_label) ? `, graded ${str(task.grade_label)}` : "";
      return `- ${str(task.abbreviation)} ${str(task.name)}: ${words(task.status_label ?? task.status)}${grade}${said(task.target_grade_label) ? `, ${str(task.target_grade_label)} task` : ""}${due ? `, due ${dayLabel(due)}` : ""}.${page.unit ? ` /${page.unit}/ontrack/${str(task.abbreviation)}` : ""}`;
    }),
  "moodle.messages": (data, page) =>
    rows(data.conversations).map((talk) => {
      const last = rows(talk.messages).at(-1);
      const name = str(talk.name) || rows(talk.members).map((member) => str(member.name)).join(", ");
      const lastly = last ? ` Last, ${date(last.created_at, page)}: ${quote(last.text)}` : "";
      return `- ${name || "Someone"} (${[str(talk.type), count(talk.unread_count, "unread", "unread")].filter(Boolean).join(", ")}). /messages/${str(talk.id)}${lastly}`;
    }),
  "moodle.conversation": (data, page) => {
    const talk = row(data.conversation);
    const names = new Map(rows(talk.members).map((member) => [str(member.id), str(member.name)]));
    return rows(talk.messages).map((message) => `- ${names.get(str(message.sender_id)) || `User ${str(message.sender_id)}`}, ${date(message.created_at, page)}: ${quoteSourceText(str(message.text))}`);
  },
  "ontrack.task": (task, page) => {
    const { abbreviation, name, status, status_label, target_grade, target_grade_label, start_date, due_date, deadline, target_date, target_start_date, target_due_date, submission_date, is_overdue, extensions, upload_requirements, description, id, has_task_sheet, has_task_resources, ...rest } = task;
    const due = deadline ?? due_date;
    const sentBack = SENT_BACK.has(str(status));
    const facts = [
      said(due) ? `${sentBack && is_overdue === true ? "Was due" : "Due"} ${day(due)}${is_overdue === true && !sentBack ? " (overdue)" : ""}` : "No due date",
      ...([["the student's target date", target_due_date], ["the unit's target date", target_date], ["the unit's due date", due_date], ["starts", target_start_date ?? start_date]] as const).filter(([, at]) => said(at) && at !== due).filter(([, at], index, all) => all.findIndex((other) => other[1] === at) === index).map(([what, at]) => `${what} ${day(at)}`),
      said(submission_date) ? `last handed in ${day(submission_date)}` : "not handed in yet",
      count(extensions, "extension used", "extensions used"),
    ].filter(Boolean);
    const uploads = rows(upload_requirements).map((upload) => `${str(upload.name)} (${str(upload.type)})`);
    return [
      `${str(abbreviation)} ${str(name)}: ${words(status_label ?? status)}${said(target_grade_label) ? `, ${str(target_grade_label)} task` : ""}.`,
      `${facts.join(", ")}.`,
      ...(sentBack ? ["The tutor sent it back to fix. Their comment says what to change, and often until when: add /chat to this path."] : []),
      uploads.length ? `To hand in, in this order: ${uploads.join(", ")}.` : "Nothing to upload.",
      ...(has_task_sheet === false ? ["No task sheet on OnTrack."] : []),
      ...(has_task_resources === false ? ["No files from staff."] : []),
      ...prose(description),
      ...outline(rest, page),
    ];
  },
  "ontrack.chat": (data, page) =>
    rows(data.rows).map((comment) => {
      const author = row(comment.author);
      const facts = [comment.type && comment.type !== "text" ? words(comment.type) : "", comment.has_attachment === true ? "has an attachment, open it on OnTrack" : "", comment.is_new === true ? "new" : ""].filter(Boolean);
      return `- ${[author.first_name, author.last_name].map(str).filter(Boolean).join(" ") || "Someone"}, ${date(comment.created_at, page)}${facts.length ? ` (${facts.join(", ")})` : ""}: ${quoteSourceText(str(comment.comment))}`;
    }),
  "ontrack.chats": (data, page) => {
    const unread = rows(data.rows).filter((task) => Number(task.unread_comments) > 0);
    if (!unread.length) return ["No unread comments from staff on any task."];
    return unread.map((task) => `- ${str(task.task)} ${str(task.name)}: ${str(task.unread_comments)} unread.${page.unit ? ` /${page.unit}/ontrack/${str(task.task)}/chat` : ""}`);
  },
  "ed.list_threads": threadList,
  "ed.search_threads": threadList,
  "ed.list_lessons": (data, page) =>
    rows(data.rows).map((lesson) => `- ${str(lesson.title)}${lesson.moduleName ? ` (${str(lesson.moduleName)})` : ""}: ${words(lesson.status) || "not started"}${lesson.dueAt ? `, due ${date(lesson.dueAt, page)}` : ""}${count(lesson.slideCount, "slide", "slides", ", ")}. /ed/lessons/${str(lesson.id)}`),
};

function threadList(data: Row, page: PageContext): string[] {
  return rows(data.rows).map((thread) => {
    const facts = [
      str(thread.type),
      [thread.category, thread.subcategory].map(str).filter(Boolean).join(" / "),
      date(thread.createdAt, page),
      count(row(thread.metrics).replyCount, "reply", "replies"),
      ...(Array.isArray(thread.flags) ? thread.flags.map(str) : []),
    ].filter(Boolean);
    return `- #${str(thread.number)} ${quote(thread.title)} (${facts.join(", ")}). /ed/threads/${str(thread.id)}`;
  });
}

function findLine(hit: Row): string {
  const unit = codeOf(hit.unit_code);
  const path = hit.type === "thread" ? `/moodle/discussions/${str(hit.id)}` : hit.type === "section" ? sectionPath(unit, hit.id) : `/moodle/items/${str(hit.id)}`;
  return `${unit} ${hit.type === "thread" ? quote(hit.name) : str(hit.name)} (${[str(hit.type), hit.type === "section" ? "" : str(hit.section)].filter(Boolean).join(", ")}). ${path}`;
}

function activityLines(activity: Row, page: PageContext): string[] {
  const facts = [str(activity.type), activity.due ? `due ${date(activity.due, page)}` : "", activity.available === false ? `not open: ${str(activity.availability_reason) || "locked"}` : "", activity.hidden === true ? "hidden" : ""].filter(Boolean);
  return [`- ${str(activity.name)} (${facts.join(", ")}). /moodle/items/${str(activity.id)}`, ...prose(activity.description), ...files(activity.files)];
}

/**
 * What agents made up when a page of marks left it open: that the final result is not out, that an
 * item without a mark is the exam, what the exam counts for, and why the marker took marks off.
 */
const ABOUT_MARKS = [
  "No mark can mean not marked yet, not handed in or not attempted. The item's page says which.",
  "The unit's final result is not on Moodle, and an exam is often not listed at all. The university publishes both in its own student system (at Monash, WES), so they may be out already. What each assessment counts for, and any hurdle, is at /<unit>/handbook and in the briefs: read it there before you work out a total.",
  "A line that says what Moodle doesn't show was checked on the assignment's page. One that sends you to the page was not checked yet. Where the marker gave no reason for lost marks, say so, and don't put one in their mouth.",
];

/** On top, because it was missed under each mark: asked to open the feedback file, agents didn't say that there is none. */
function returnedFiles(items: Row[]): string[] {
  const checked = items.filter((item) => item.marker);
  if (!checked.length) return [];
  const withFile = checked.filter((item) => said(row(item.marker).files)).length;
  const open = items.filter((item) => item.type === "assign" && !item.marker && lost(item) > 0).length;
  return [`Feedback files from markers: ${withFile ? `on ${withFile} of the ${count(checked.length, "assignment", "assignments")} checked, below` : `none. ${count(checked.length, "assignment was", "assignments were")} checked`}${open ? `, ${open} not yet` : ""}.`];
}

/** What stands under one mark: the comment, the file, the rubric, and which of them there isn't. */
function fromMarker(item: Row, page: PageContext): string[] {
  // Looked up on the assignment's page (marks.ts); the gradebook itself has the comment only.
  const marker = item.marker ? { ...row(item.marker), comments: said(item.feedback) ? item.feedback : row(item.marker).comments } : null;
  if (marker) {
    const { comments, files: returned, criteria } = marker as Row;
    return [...prose(comments), ...files(returned, "From the marker"), ...(said(criteria) ? ["  Rubric:", ...outline(criteria, page, 1)] : []), ...withoutFeedback(marker).map((line) => `  ${line}`)];
  }
  if (lost(item) === 0) return prose(item.feedback);
  if (item.type !== "assign") return said(item.feedback) || item.type === "quiz" ? prose(item.feedback) : ["  No comment from the marker."];
  return [...prose(item.feedback), `  Whether the marker left ${said(item.feedback) ? "" : "a comment, "}a file or a rubric is on its page, not checked yet.`];
}

/** Asked to open the marker's file, an agent has to know that there is none. */
function withoutFeedback(feedback: Row): string[] {
  const missing = [said(feedback.comments) ? "" : "comment", said(feedback.files) ? "" : "file", said(feedback.criteria) ? "" : "rubric"].filter(Boolean);
  if (!missing.length) return [];
  return [`Moodle shows no ${missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(", ")} or ${missing.at(-1)}`} from the marker.${missing.includes("comment") && missing.includes("rubric") ? " Why marks were lost is not said there." : ""}`];
}

/** What Moodle says of an activity it has nothing else about. */
const BARE = new Set(["id", "name", "type", "section_id", "section", "completion", "available", "url", "unit_id", "unit_code"]);

const sectionPath = (unit: string, id: unknown) => `/${unit}/moodle/sections/${str(id)}`;

function files(value: unknown, label = "File"): string[] {
  return rows(value).map((file) => {
    // A file that is an activity of its own: its address is a page about it, not the file.
    const own = /\/mod\/resource\/view\.php\?(?:.*&)?id=(\d+)/.exec(str(file.url))?.[1];
    return `  ${label}: ${str(file.name) || "file"}${file.url ? `. To read it, fetch ${own ? `/moodle/items/${own}/file` : str(file.url)}` : ""}`;
  });
}

function links(value: unknown): string[] {
  return rows(value).map((link) => `  Link: ${quote(link.text)} ${str(link.url)}`);
}

function paging(data: Row): string[] {
  return data.has_more === true ? [`There is more: fetch the same path with options {"offset": ${Number(data.offset ?? 0) + rows(data.sections).length}}.`] : [];
}

function found(shown: number, total: unknown): string[] {
  if (!shown) return ["Nothing found."];
  return Number(total) > shown ? [`${shown} of ${str(total)} shown. For more, fetch with options {"limit": 50}.`] : [];
}

function mark(grade: unknown, range: unknown, percentage: unknown): string {
  if (!said(grade)) return "";
  // "0–10" is the scale; the top of it is what the mark is out of.
  const top = /^0\s*[–-]\s*([\d.]+)$/.exec(str(range))?.[1];
  return `${str(grade)}${top ? ` of ${top}` : said(range) ? ` (range ${str(range)})` : ""}${said(percentage) ? `, ${str(percentage).replace(/\s+%/, "%")}` : ""}`;
}

function span(from: unknown, to: unknown, page: PageContext): string {
  return `${date(from, page).replace(/ \d\d:\d\d$/, "")}${to ? ` to ${date(to, page).replace(/ \d\d:\d\d$/, "")}` : ""}`;
}

// --- everything else -----------------------------------------------------------------------------

/** Text other people wrote: posts, messages, feedback, briefs. */
const PROSE = /^(?:body|content|content_text|text|text_html|message|message_text|document|comments?|snippet|description|feedback|feedback_comments|intro|summary|markdown|explanation|statement)$/;
/** The same fact again, or one only the site's own code needs. */
const LEAVE_OUT = new Set(["siteurl", "timezone", "timezone_source", "avatar", "requires_authentication", "task_definition_id", "quality_pts", "discuss_timeout_expiry_at", "moved_to_discuss_at", "due_pretty", "opens_pretty_at", "schema_version"]);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Seconds since 1970, in a field that names a time. */
const EPOCH_KEY = /(?:_at|^time_|^starts?$|^ends?$)/;

export function outline(value: unknown, page: PageContext, depth = 0): string[] {
  const pad = "  ".repeat(depth);
  if (Array.isArray(value)) {
    return value.filter(filled).flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [`${pad}- ${str(entry)}`];
      const [first = "", ...rest] = outline(entry, page, depth + 1);
      return [`${pad}- ${first.trimStart()}`, ...rest];
    });
  }
  if (!value || typeof value !== "object") return filled(value) ? [`${pad}${str(value)}`] : [];
  const record = value as Row;
  const short: string[] = [];
  const long: string[] = [];
  for (const [key, entry] of Object.entries(record)) {
    if (!filled(entry) || LEAVE_OUT.has(key) || (key.endsWith("_at") && filled(record[key.slice(0, -3)]))) continue;
    const label = key.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ").replace(/ pretty$/, "").toLowerCase();
    if (typeof entry === "string" && PROSE.test(key)) long.push(`${pad}${label}: ${quoteSourceText(entry.trim())}`);
    else if (Array.isArray(entry) && entry.every((item) => item === null || typeof item !== "object")) short.push(`${label}: ${entry.filter(filled).map(str).join(", ")}`);
    else if (typeof entry === "object") {
      const inner = outline(entry, page, depth + 1);
      if (inner.length) long.push(`${pad}${label}:`, ...inner);
    } else short.push(`${label}: ${plain(key, entry, page)}`);
  }
  return [...(short.length ? [`${pad}${short.join("; ")}`] : []), ...long];
}

/** {item: {...}} is the item: a wrapper with one thing in it says nothing. */
function unwrap(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const entries = Object.entries(value).filter(([key, entry]) => filled(entry) && !LEAVE_OUT.has(key));
  return entries.length === 1 && typeof entries[0]![1] === "object" ? entries[0]![1] : value;
}

function plain(key: string, value: unknown, page: PageContext): string {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "string" && ISO.test(value)) return date(value, page);
  if (typeof value === "string" && DAY.test(value)) return dayLabel(value);
  if (typeof value === "number" && EPOCH_KEY.test(key) && value > 1e9 && value < 1e10) return date(value, page);
  return str(value);
}

// --- small pieces --------------------------------------------------------------------------------

function filled(value: unknown): boolean {
  if (value === null || value === undefined || value === "" || value === "-") return false;
  if (Array.isArray(value)) return value.some(filled);
  return typeof value !== "object" || Object.values(value).some(filled);
}

/** A moment from the source, an ISO string or seconds since 1970, where the student is. */
function date(value: unknown, page: PageContext): string {
  if (typeof value === "number") return moment(value * 1000, page.timeZone, { year: true });
  return typeof value === "string" && value ? moment(value, page.timeZone, { year: true }) : "";
}

/** A date without a time, 2027-03-10. */
const day = (value: unknown) => dayLabel(str(value).slice(0, 10));

/** "FIT2004_S1_2027" reads as FIT2004, the way paths spell it. */
export function codeOf(value: unknown): string {
  return str(value).split(/[_\s]/)[0]!.toUpperCase();
}

/** The unit as paths spell it when the site's name for it has a unit code, else the site's name. */
/** Statuses of an OnTrack task the tutor has seen and wants changed: its due day is not the limit any more. */
export const SENT_BACK = new Set(["fix_and_resubmit", "redo"]);

export function unitLabel(value: unknown): string {
  const code = codeOf(value);
  return /^[A-Z]{3,4}\d{4}$/.test(code) ? code : str(value);
}

function prose(value: unknown): string[] {
  return typeof value === "string" && value.trim() ? [`  ${quoteSourceText(value.trim())}`] : [];
}

const quote = (value: unknown) => quoteSourceText(str(value), { singleLine: true });
const said = (value: unknown) => filled(value);
const words = (value: unknown) => str(value).replaceAll("_", " ").toLowerCase();
const flag = (value: unknown, word: string) => (value === true ? `, ${word}` : "");
const row = (value: unknown): Row => (value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {});
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.map(row) : []);

function str(value: unknown): string {
  return value === null || value === undefined ? "" : String(value).replace(/\s+/g, " ").trim();
}

function count(value: unknown, one: string, many: string, before = ""): string {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? `${before}${n} ${n === 1 ? one : many}` : "";
}
