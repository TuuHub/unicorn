// One believable semester for a second-year IT student, relative to "now": it is week 10, something
// is due tomorrow, a deadline just moved and a mark just came out. `npm run seed:local` writes it
// into the local D1, so the panel can be worked on without anyone's own data; tests read it too.
//
// Items go through the real Kernel in a sequence of syncs, so facets, changes and course labels are
// what real syncs would produce. Everyone and everything in it is made up.

import { saveDeadlineMark } from "../../src/deadline-marks";
import { labelStructure } from "../../src/kernel/courses";
import { D1ItemStore } from "../../src/kernel/d1-item-store";
import { Kernel } from "../../src/kernel/kernel";
import type { Facet, ItemInput } from "../../src/kernel/types";
import { MePage, YOU } from "../../src/me";
import { localDay, mondayOf } from "../../src/panel-widgets";
import { AgentLog } from "../../src/pass/agent-log";
import { moment } from "../../src/pass/dates";
import { zonedToUtc } from "../../src/timetable";
import { ASSESSMENTS, DEMO_STAFF, GRADES, ONTRACK_TASKS, THREADS as CORE_THREADS, UNITS, type Assessment, type By, type DemoPost, type Grade, type OnTrackTask, type Thread, type Unit } from "./semester";
import { MORE_THREADS } from "./semester-forum";

const THREADS: Thread[] = [...CORE_THREADS, ...MORE_THREADS];

const DAY = 86_400_000;
const HOUR = 3_600_000;
const ZONE = "Australia/Melbourne";
const ZONE_OFFSET_HOURS = 11; // Melbourne in December (AEDT); good enough for picking 23:55 deadlines.
// Reserved names, so a link in seeded data never opens a real site.
const MOODLE = "https://moodle.example";
const ED = "https://ed.example/courses";
const ONTRACK = "https://ontrack.example";

const TABLES = ["changes", "facets", "relations", "items", "me_page", "agent_log", "notification_outbox", "notification_marks"];
const SETTINGS = ["deadline_marks", "overview_widgets", "timetable", "last_cycle", "hook_cursor"];

export async function seedSemester(db: D1Database, now: Date = new Date()): Promise<{ items: number; changes: number }> {
  const NOW = now.getTime();
  const ago = (days: number) => new Date(NOW - days * DAY);
  // A deadline `days` from today, at 23:55 Melbourne.
  const dueAt = (days: number) => {
    const local = new Date(NOW + days * DAY + ZONE_OFFSET_HOURS * HOUR);
    local.setUTCHours(23, 55, 0, 0);
    return new Date(local.getTime() - ZONE_OFFSET_HOURS * HOUR).toISOString();
  };
  // Moodle units start on the Monday of week 1 (midnight Melbourne). Ten weeks back, with the
  // timetable's one-week break after week 6, makes today week 10.
  const [y, m, d] = addDayKey(mondayOf(localDay(now.toISOString(), ZONE)), -70).split("-").map(Number) as [number, number, number];
  const termStart = new Date(zonedToUtc(y, m, d, 0, 0, 0, ZONE)).toISOString();

  for (const table of TABLES) await db.prepare(`DELETE FROM ${table}`).run();
  await db.prepare(`DELETE FROM settings WHERE key IN (${SETTINGS.map((key) => `'${key}'`).join(", ")})`).run();

  // --- items, through a series of syncs -----------------------------------------------------
  const syncs = [70, 60, 50, 42, 35, 30, 24, 16, 12, 9, 7, 6, 5, 4, 3, 2.5, 2, 1.5, 1.2, 1, 0.8, 0.6, 0.4, 0.3, 0.2, 0.05];
  const store = new D1ItemStore(db);
  // Only push a thread when it first appears or its visible posts, answered state, or edited body
  // change (the Kernel never archives items omitted from a batch), keeping the seeding fast.
  const threadState = new Map<number, string>();
  for (const syncAgo of syncs) {
    const batch: ItemInput[] = UNITS.flatMap((unit) => [moodleCourse(unit, termStart), ...(unit.ed === null ? [] : [edCourse(unit, unit.ed)]), ...(unit.ontrack ? [onTrackCourse(unit, unit.ontrack)] : [])]);
    for (const a of ASSESSMENTS) {
      if (a.appears < syncAgo) continue;
      const due = a.moved && a.moved.ago < syncAgo ? a.moved.from : a.due;
      const submitted = a.submittedAgo !== undefined && a.submittedAgo >= syncAgo;
      // Moodle reports a marked activity as graded, as the real plugin does once the mark is out.
      const marked = GRADES.some((g) => g.cmid === a.id && g.releasedAgo >= syncAgo);
      batch.push(assessment(a, dueAt(due), marked && submitted ? "graded" : submitted ? "submitted" : "new"));
    }
    for (const g of GRADES) {
      batch.push(grade(g, g.releasedAgo >= syncAgo, ago(Math.max(g.releasedAgo, 0)).toISOString()));
    }
    for (const task of ONTRACK_TASKS) {
      batch.push(onTrackTask(task, dueAt(task.due), task.statuses.filter(([since]) => since >= syncAgo).at(-1)?.[1] ?? "not_started"));
    }
    const syncedAt = NOW - syncAgo * DAY;
    for (const t of THREADS) {
      if (t.daysAgo < syncAgo) continue;
      const created = NOW - t.daysAgo * DAY;
      const sig = visibleThreadSignature(t, created, syncedAt, syncAgo);
      if (threadState.get(t.id) === sig) continue;
      threadState.set(t.id, sig);
      batch.push(thread(t, NOW, syncAgo));
    }
    await new Kernel(store, () => ago(syncAgo)).ingest(batch);
  }
  await labelStructure(db);
  await saveDeadlineMark(db, "campus-moodle", "assessment:516", "ignored", ago(15.6));

  // --- /me, by the student and two of their agents --------------------------------------------
  const page = [
    "## Preferences",
    "",
    "Short answers. Chinese when we chat, English for anything I hand in.",
    "",
    "- I work Tuesday and Thursday evenings, so keep those free",
    "- Never plan study on Sunday mornings",
    "",
    "## Goals",
    "",
    "- An HD average this semester. FIT2004 is the unit I worry about most",
    "",
  ].join("\n");
  await new MePage(db, () => ago(60)).save(0, page, YOU);
  await new MePage(db, () => ago(40)).change("Claude", (content) => `${content}\n## Teammates\n\n- MAT1830: Alex. We study on Thursdays in the Matheson library\n`);
  await new MePage(db, () => ago(2)).change("Claude", (content) => `${content}\n${WEEK_PLAN}\n`);
  await new MePage(db, () => ago(1.3)).change("ChatGPT", (content) => `${content}\n## Notes\n\n- FIT2086 eExam: one double-sided A4 sheet, approved calculator only\n`);
  await new MePage(db, () => ago(0.3)).change(YOU, (content) => content.replace("- [ ] FIT2086 tutorial 11", "- [x] FIT2086 tutorial 11"), "tick");

  // --- what agents read and did ----------------------------------------------------------------
  for (const [hoursAgo, actor, entry] of AGENT_CALLS) {
    await new AgentLog(db, () => new Date(NOW - hoursAgo * HOUR)).record({
      action: null,
      path: null,
      source: null,
      unit: null,
      args: null,
      resultText: null,
      actor,
      via: "oauth",
      ...entry,
      ...(entry.resultText ? { resultText: entry.resultText.replace("{due}", moment(dueAt(1), ZONE, { year: true })) } : {}),
    });
  }

  const put = db.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at");
  const lastSync = ago(syncs.at(-1)!).toISOString();
  const pulled = { "campus-moodle": ASSESSMENTS.length + GRADES.length, "campus-ed": THREADS.length, "campus-ontrack": ONTRACK_TASKS.length };
  await db.batch([
    put.bind("timetable", JSON.stringify({ source: { kind: "file", name: "timetable.ics" }, importedAt: now.toISOString(), classes: classes(termStart) }), now.toISOString()),
    // As the hourly cycle records it, so the panel says when each site last synced.
    put.bind(
      "last_cycle",
      JSON.stringify({
        at: lastSync,
        skipped: false,
        sources: Object.entries(pulled).map(([plugin, count]) => ({ plugin, lastSyncAt: lastSync, lastError: null, pulled: count, created: 0, updated: 1, unchanged: 0, events: 1 })),
        labeled: 0,
        archived: 0,
      }),
      lastSync,
    ),
  ]);
  const counts = await db.prepare("SELECT (SELECT count(*) FROM items) AS items, (SELECT count(*) FROM changes) AS changes").first<{ items: number; changes: number }>();
  return { items: counts?.items ?? 0, changes: counts?.changes ?? 0 };
}

const WEEK_PLAN = [
  "## This week",
  "",
  "### Monday",
  "- [x] Read the FIT3171 A3 spec again (deadline moved to week 13)",
  "- [x] FIT2004 A2 part 1: recurrence and table",
  "### Tuesday",
  "- [ ] FIT2086 tutorial 11 bootstrap questions",
  "- [/] FIT3171 Lab 10 exercises (due Wednesday)",
  "### Wednesday",
  "- [ ] FIT2004 A2 part 2: backtracking the optimal set",
  "- [ ] MAT1830 Problem set 9 Q1–3",
  "### Thursday",
  "- [ ] MAT1830 consultation 2–4pm, bring PS7 Q3",
  "- [ ] FIT2004 Quiz 9 revision: network flow",
  "### Friday",
  "- [ ] FIT2086 eExam past paper (timed, 2 h)",
  "### Saturday",
  "- [ ] FIT2004 A2 final tests and submit by 23:55",
].join("\n");

type Call = Partial<Parameters<AgentLog["record"]>[0]> & Pick<Parameters<AgentLog["record"]>[0], "kind" | "tool" | "status">;
const AGENT_CALLS: Array<[hoursAgo: number, actor: string, entry: Call]> = [
  [96, "Claude", { kind: "read", tool: "fetch", status: "ok", path: "/" }],
  [95.9, "Claude", { kind: "read", tool: "fetch", status: "ok", path: "/due" }],
  [70, "Claude", { kind: "act", tool: "act", action: "mark_read", status: "ok", path: "/FIT2004/ed/threads", source: "ed", unit: "FIT2004", resultText: "Marked read." }],
  [49, "Claude", { kind: "read", tool: "fetch", status: "ok", path: "/due" }],
  [48.8, "Claude", { kind: "act", tool: "act", action: "post", status: "ok", path: "/me", args: { section: "This week" }, resultText: "Wrote \"This week\" on the student's page." }],
  [31, "ChatGPT", { kind: "read", tool: "search", status: "ok", args: { query: "eExam permitted materials" } }],
  [30.9, "ChatGPT", { kind: "act", tool: "act", action: "post", status: "ok", path: "/me", args: { section: "Notes" }, resultText: "Added to \"Notes\" on the student's page." }],
  [6, "Claude", { kind: "read", tool: "fetch", status: "ok", path: "/" }],
  [5.9, "Claude", { kind: "read", tool: "fetch", status: "ok", path: "/moodle/items/524", source: "moodle", unit: "FIT3171" }],
  [5.8, "Claude", { kind: "act", tool: "act", action: "submit", status: "pending", path: "/moodle/items/524", source: "moodle", unit: "FIT3171", args: { files: ["lab10.sql"], uploads: [{ name: "lab10.sql", bytes: 3_410 }] }, resultText: 'Hand in "Lab 10 exercises" on Moodle (FIT3171), for marking. You may not be able to change it afterwards.\nDue {due}.\nYou declare: "This submission is my own work, except where I have said otherwise."', payload: { op: "moodle_submit", args: {} } }],
  [2, "Claude Code", { kind: "read", tool: "fetch", status: "error", path: "/FIT2004/ed/threads/1230", source: "ed", unit: "FIT2004", resultText: "Ed did not answer in time." }],
];

function moodleCourse(unit: Unit, startsAt: string): ItemInput {
  return {
    id: `course:${unit.moodle}`,
    source: "campus-moodle",
    kind: "course",
    title: `${unit.code} ${unit.name} - S2 2026`,
    timestamp: startsAt,
    url: `${MOODLE}/course/view.php?id=${unit.moodle}`,
    raw: { id: unit.moodle, shortname: `${unit.code}_S2_2026` },
    facets: [
      {
        type: "course-identity",
        data: { platform: "moodle", platformId: String(unit.moodle), code: `${unit.code}_S2_2026`, status: "active", term: "S2 2026" },
        capabilities: [{ name: "has-visibility", primitive: "state", field: "status" }],
      },
    ],
  };
}

function edCourse(unit: Unit, ed: number): ItemInput {
  return {
    id: `course:${ed}`,
    source: "campus-ed",
    kind: "course",
    title: `${unit.code} ${unit.name}`,
    timestamp: "2026-07-20T00:00:00.000Z",
    url: `${ED}/${ed}`,
    raw: { id: ed, code: unit.code },
    facets: [
      {
        type: "course-identity",
        data: { platform: "ed", platformId: String(ed), code: unit.code, status: "active", term: "S2 2026" },
        capabilities: [{ name: "has-course-status", primitive: "state", field: "status" }],
      },
    ],
  };
}

function onTrackCourse(unit: Unit, id: number): ItemInput {
  return {
    id: `course:${id}`,
    source: "campus-ontrack",
    kind: "course",
    title: `${unit.code} ${unit.name}`,
    timestamp: "2026-07-20T00:00:00.000Z",
    url: `${ONTRACK}/#/projects/${id}/dashboard`,
    raw: { id, unit: { code: unit.code } },
    facets: [
      {
        type: "course-identity",
        data: { platform: "ontrack", platformId: String(id), code: unit.code, status: "active" },
        capabilities: [{ name: "has-visibility", primitive: "state", field: "status" }],
      },
    ],
  };
}

function onTrackTask(task: OnTrackTask, due: string, status: string): ItemInput {
  const id = UNITS[task.unit]!.ontrack!;
  return {
    id: `task:${id}:${task.id}`,
    source: "campus-ontrack",
    kind: "assessment",
    title: `${task.abbreviation} ${task.name}`,
    timestamp: due,
    url: `${ONTRACK}/#/projects/${id}/dashboard/${task.abbreviation}`,
    body: `${status.replace(/_/g, " ")}, target ${task.target}`,
    raw: { task_definition_id: task.id, status },
    facets: [
      { type: "deadline", data: { dueAt: due }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
      membership(`course:${id}`),
      { type: "submission", data: { status: status === "complete" ? "submitted" : status }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
    ],
  };
}

function membership(course: string): Facet {
  return { type: "course-membership", data: { course }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] };
}

function assessment(a: Assessment, due: string, status: string): ItemInput {
  const unit = UNITS[a.unit]!;
  return {
    id: `assessment:${a.id}`,
    source: "campus-moodle",
    kind: "assessment",
    title: a.name,
    timestamp: due,
    url: `${MOODLE}/mod/assign/view.php?id=${a.id}`,
    raw: { id: a.id, course: unit.moodle },
    facets: [
      { type: "deadline", data: { dueAt: due }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
      membership(`course:${unit.moodle}`),
      { type: "submission", data: { status }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
    ],
  };
}

function grade(g: Grade, released: boolean, releasedAt: string): ItemInput {
  const unit = UNITS[g.unit]!;
  return {
    id: `grade:${g.cmid}`,
    source: "campus-moodle",
    kind: "grade",
    title: g.name,
    timestamp: released ? releasedAt : "2026-07-27T00:00:00.000Z",
    url: `${MOODLE}/mod/assign/view.php?id=${g.cmid}`,
    raw: { cmid: g.cmid, course: unit.moodle },
    facets: [
      membership(`course:${unit.moodle}`),
      {
        type: "grade",
        data: {
          grade: released ? g.grade : "",
          range: g.range,
          percentage: released ? g.percentage || null : null,
          status: null,
          feedback: released ? g.feedback ?? null : null,
          module: "assign",
          order: g.cmid,
        },
        capabilities: [{ name: "has-grade", primitive: "state", field: "grade" }],
      },
    ],
  };
}

function author(unit: number, by: By): { name: string; role: string | null } {
  if (by === "anon") return { name: "Anonymous", role: null };
  if (by === "admin" || by === "tutor" || by === "tutor2") return { name: DEMO_STAFF[unit]![by as "admin" | "tutor" | "tutor2"], role: by === "admin" ? "admin" : "tutor" };
  return { name: by, role: "student" };
}

function visibleThreadSignature(t: Thread, created: number, at: number, syncAgo: number): string {
  let count = 0;
  let answered = false;
  const isQuestion = (t.type ?? (t.role === "student" ? "question" : "announcement")) === "question";
  const walk = (posts: DemoPost[] | undefined): void => {
    if (!posts) return;
    for (const post of posts) {
      if (created + post.h * HOUR > at) continue;
      count += 1;
      if (isQuestion && !answered && post.kind === "answer" && (post.endorsed || post.by === "admin" || post.by === "tutor" || post.by === "tutor2")) {
        answered = true;
      }
      walk(post.replies);
    }
  };
  walk(t.posts);
  const effectiveAnswered = isQuestion && (t.answeredAgo !== undefined ? t.answeredAgo >= syncAgo : answered);
  const edited = Boolean(t.editedAgo && t.editedAgo.days >= syncAgo);
  return `${count}:${effectiveAnswered ? 1 : 0}:${edited ? 1 : 0}`;
}

/** The thread's posts as they stood at `at` (ms): later posts don't exist yet. */
function postsAt(t: Thread, created: number, at: number): { count: number; answeredAt: number | null } {
  let count = 0;
  let answeredAt: number | null = null;
  const walk = (posts: DemoPost[] = []): void => {
    for (const post of posts) {
      const when = created + post.h * HOUR;
      if (when > at) continue;
      count += 1;
      const role = author(t.unit, post.by).role;
      if (post.kind === "answer" && (post.endorsed || (role && role !== "student")) && (answeredAt === null || when < answeredAt)) answeredAt = when;
      walk(post.replies);
    }
  };
  walk(t.posts);
  return { count, answeredAt };
}

function thread(t: Thread, now: number, syncAgo: number): ItemInput {
  const unit = UNITS[t.unit]!;
  const ed = unit.ed!;
  const created = now - t.daysAgo * DAY;
  const syncedAt = now - syncAgo * DAY;
  const { count, answeredAt } = postsAt(t, created, syncedAt);
  const isQuestion = (t.type ?? (t.role === "student" ? "question" : "announcement")) === "question";
  const answered = isQuestion && (t.answeredAgo !== undefined ? t.answeredAgo >= syncAgo : answeredAt !== null);
  const body = t.editedAgo && t.editedAgo.days >= syncAgo ? t.editedAgo.body : t.body;
  const poster = author(t.unit, t.by ?? (t.role === "student" ? "anon" : t.role));
  const votes = t.votes ?? 0;
  const number = t.id - 8000;
  return {
    id: `thread:${t.id}`,
    source: "campus-ed",
    kind: "thread",
    title: t.title,
    timestamp: new Date(created).toISOString(),
    url: `${ED}/${ed}/discussion/${t.id}`,
    body,
    raw: {
      id: t.id,
      number,
      course_id: ed,
      type: t.type ?? (isQuestion ? "question" : "announcement"),
      category: t.category,
      ...(t.subcategory ? { subcategory: t.subcategory } : {}),
      reply_count: count,
      author: { name: poster.name, courseRole: poster.role ?? "student" },
    },
    facets: [
      membership(`course:${ed}`),
      { type: "author", data: { actor: `ed-user:${t.by ?? t.role}:${t.unit}`, authorRole: t.role }, capabilities: [{ name: "has-author", primitive: "actor", field: "actor" }] },
      {
        type: "discussion-state",
        data: { answerStatus: answered ? "answered" : "unanswered", lockStatus: "open", pinStatus: t.pinned ? "pinned" : "normal" },
        capabilities: [
          { name: "has-answer-status", primitive: "state", field: "answerStatus" },
          { name: "has-lock-status", primitive: "state", field: "lockStatus" },
          { name: "has-pin-status", primitive: "state", field: "pinStatus" },
        ],
      },
      {
        type: "engagement",
        data: { replies: count, votes, stars: Math.floor(votes / 4) },
        capabilities: [
          { name: "has-reply-count", primitive: "scalar", field: "replies" },
          { name: "has-vote-count", primitive: "scalar", field: "votes" },
          { name: "has-star-count", primitive: "scalar", field: "stars" },
        ],
      },
      { type: "discussion-category", data: { category: t.category, ...(t.subcategory ? { subcategory: t.subcategory } : {}) }, capabilities: [] },
    ],
  };
}

// The week's classes: a lecture and a smaller class for each unit, Monday to Friday.
const CLASSES: Array<{ unit: number; kind: string; day: number; from: [number, number]; minutes: number; where: string }> = [
  { unit: 0, kind: "Lecture", day: 0, from: [10, 0], minutes: 110, where: "Learning and Teaching Building G81" },
  { unit: 3, kind: "Lecture", day: 0, from: [14, 0], minutes: 50, where: "Rotunda R1" },
  { unit: 1, kind: "Lecture", day: 1, from: [9, 0], minutes: 110, where: "Biomedical Sciences S3" },
  { unit: 2, kind: "Lecture", day: 1, from: [13, 0], minutes: 110, where: "Central 1 Lecture Theatre" },
  { unit: 1, kind: "Workshop", day: 2, from: [11, 0], minutes: 110, where: "Woodside Building 120" },
  { unit: 0, kind: "Applied", day: 2, from: [15, 0], minutes: 110, where: "Woodside Building 201" },
  { unit: 3, kind: "Tutorial", day: 3, from: [10, 0], minutes: 50, where: "Menzies Building E561" },
  { unit: 2, kind: "Tutorial", day: 3, from: [12, 0], minutes: 110, where: "Learning and Teaching Building 305" },
  { unit: 0, kind: "Lecture", day: 4, from: [9, 0], minutes: 50, where: "Learning and Teaching Building G81" },
  { unit: 4, kind: "Tutorial", day: 4, from: [13, 0], minutes: 110, where: "Menzies Building E365" },
];

/** Twelve teaching weeks of classes from week 1's Monday, with no classes in the week after week 6. */
function classes(termStart: string) {
  const monday = localDay(termStart, ZONE);
  const out = [];
  for (let week = 0; week < 13; week++) {
    if (week === 6) continue;
    for (const c of CLASSES) {
      const [y, m, d] = addDayKey(monday, week * 7 + c.day).split("-").map(Number) as [number, number, number];
      const start = zonedToUtc(y, m, d, c.from[0], c.from[1], 0, ZONE);
      const unit = UNITS[c.unit]!;
      out.push({
        id: `seed:${unit.code}:${c.kind}:${start}`,
        title: `${unit.code} ${c.kind}`,
        unit: unit.code,
        kind: c.kind,
        start: new Date(start).toISOString(),
        end: new Date(start + c.minutes * 60_000).toISOString(),
        location: `Clayton, ${c.where}`,
      });
    }
  }
  return out;
}

function addDayKey(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
}
