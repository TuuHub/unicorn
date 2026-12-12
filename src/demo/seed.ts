// The demo deployment's data: one believable semester for a second-year Monash IT student, built
// relative to "now" so that whenever someone opens the demo it is week 10, something is due
// tomorrow, a deadline just moved and a grade just came out.
//
// Items go through the real Kernel in a sequence of syncs, so facets, changes, course labels and
// the change feed are exactly what real syncs would produce. Memory goes through the real memory
// writer and activity log, so ids, history and the panel's Changes feed are real too.
//
// Runtime-neutral: the demo Worker reseeds itself once a day (src/runtime/cycle.ts, UNICORN_DEMO)
// through seedDemoVia, and `npm run seed:local` uses seedDemo directly against the local D1.

import { D1ActivityLog } from "../activity";
import { trackMemoryWrite, writeMemory, type MemoryOperation, type MemoryTarget } from "../agent-memory";
import { labelStructure } from "../kernel/courses";
import { D1ItemStore } from "../kernel/d1-item-store";
import { Kernel } from "../kernel/kernel";
import type { Facet, ItemInput } from "../kernel/types";
import { D1MemoryStore } from "../memory";
import { saveDeadlineMark } from "../deadline-marks";
import { localDay, mondayOf } from "../panel-widgets";
import { zonedToUtc } from "../timetable";
import { detectDeadlineHabits, proposeCandidate } from "../memory-candidates";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const DEMO_ZONE = "Australia/Melbourne";
const ZONE_OFFSET_HOURS = 11; // Melbourne in December (AEDT); good enough for picking 23:55 deadlines.

export const DEMO_TABLES = [
  "changes",
  "facets",
  "relations",
  "items",
  "briefs",
  "plans",
  "activity_log",
  "agent_notes",
  "memory_history",
  "memory_evidence",
  "memory_items",
  "memory_stores",
  "notification_outbox",
  "notification_marks",
  "memory_candidates",
];

// Settings rows the demo owns besides its marker.
const DEMO_SETTINGS = ["demo_seeded_at", "deadline_marks", "overview_widgets", "timetable"];

interface Unit {
  code: string;
  name: string;
  moodle: number;
  ed: number;
}

const UNITS: Unit[] = [
  { code: "FIT2004", name: "Algorithms and data structures", moodle: 31001, ed: 21001 },
  { code: "FIT2086", name: "Modelling for data analysis", moodle: 31002, ed: 21002 },
  { code: "FIT3171", name: "Databases", moodle: 31003, ed: 21003 },
  { code: "MAT1830", name: "Discrete mathematics for computer science", moodle: 31004, ed: 21004 },
];

interface Assessment {
  id: number;
  unit: number;
  name: string;
  due: number; // days from now, as it stands today
  appears: number; // days ago it first showed up
  submittedAgo?: number; // days ago it was handed in
  moved?: { ago: number; from: number }; // the deadline moved `ago` days ago, from `from`
}

const ASSESSMENTS: Assessment[] = [
  { id: 501, unit: 0, name: "Assignment 1: Graph search", due: -38, appears: 70, submittedAgo: 39 },
  { id: 502, unit: 0, name: "Assignment 2: Dynamic programming", due: 2, appears: 30, moved: { ago: 6, from: -1 } },
  { id: 503, unit: 0, name: "Quiz 9", due: 5, appears: 9 },
  { id: 504, unit: 0, name: "Quiz 8", due: -2, appears: 16, submittedAgo: 3 },
  { id: 505, unit: 0, name: "Final exam", due: 26, appears: 50 },
  { id: 511, unit: 1, name: "Assignment 2: Linear regression", due: -27, appears: 60, submittedAgo: 28 },
  { id: 512, unit: 1, name: "Assignment 3 (Weight: 20%)", due: -6, appears: 35, submittedAgo: 7 },
  { id: 513, unit: 1, name: "Final assessment (eExam)", due: 9, appears: 55 },
  { id: 514, unit: 1, name: "Weekly quiz 10", due: 3, appears: 6 },
  // Attendance check-ins the LMS dates like deadlines. The student hid the first three, so the
  // panel suggests hiding the series (ADR-0058); the fourth is still on the list until they agree.
  { id: 516, unit: 1, name: "Week 8 attendance check-in", due: -16, appears: 20 },
  { id: 517, unit: 1, name: "Week 9 attendance check-in", due: -9, appears: 13 },
  { id: 518, unit: 1, name: "Week 10 attendance check-in", due: -2, appears: 6 },
  { id: 519, unit: 1, name: "Week 11 attendance check-in", due: 5, appears: 2 },
  { id: 521, unit: 2, name: "Assignment 1: Relational model", due: -41, appears: 70, submittedAgo: 42 },
  { id: 522, unit: 2, name: "Assignment 2: Creating, populating and querying", due: -9, appears: 40, submittedAgo: 10 },
  { id: 523, unit: 2, name: "Assignment 3: Transactions", due: 16, appears: 12, moved: { ago: 3, from: 13 } },
  { id: 524, unit: 2, name: "Lab 10 exercises", due: 1, appears: 7 },
  { id: 531, unit: 3, name: "Problem set 8", due: -1, appears: 15 },
  { id: 532, unit: 3, name: "Problem set 9", due: 6, appears: 8 },
  { id: 533, unit: 3, name: "Final exam", due: 23, appears: 50 },
];

interface Grade {
  cmid: number;
  unit: number;
  name: string;
  releasedAgo: number;
  grade: string;
  range: string;
  percentage: string;
  feedback?: string;
}

const GRADES: Grade[] = [
  { cmid: 501, unit: 0, name: "Assignment 1: Graph search", releasedAgo: 24, grade: "18.50 (D)", range: "0–25", percentage: "74.00 %", feedback: "Correct BFS; the proof of the invariant skips the disconnected case." },
  { cmid: 506, unit: 0, name: "Quiz 7", releasedAgo: 12, grade: "9.00 (HD)", range: "0–10", percentage: "90.00 %" },
  { cmid: 504, unit: 0, name: "Quiz 8", releasedAgo: 1, grade: "7.50 (D)", range: "0–10", percentage: "75.00 %" },
  { cmid: 511, unit: 1, name: "Assignment 2: Linear regression", releasedAgo: 14, grade: "35.50 (HD)", range: "0–40", percentage: "88.75 %", feedback: "Strong diagnostics. Report the confidence interval, not only the estimate." },
  { cmid: 515, unit: 1, name: "Weekly quizzes (best 8 of 10)", releasedAgo: 5, grade: "Pass", range: "Hurdle", percentage: "" },
  { cmid: 521, unit: 2, name: "Assignment 1: Relational model", releasedAgo: 28, grade: "41.00 (HD)", range: "0–50", percentage: "82.00 %" },
  { cmid: 522, unit: 2, name: "Assignment 2: Creating, populating and querying", releasedAgo: 0.3, grade: "33.00 (D)", range: "0–45", percentage: "73.33 %", feedback: "Queries correct; Q7 needs an outer join to keep units with no enrolments." },
  { cmid: 534, unit: 3, name: "Problem set 6", releasedAgo: 16, grade: "8.00 (HD)", range: "0–10", percentage: "80.00 %" },
  { cmid: 535, unit: 3, name: "Problem set 7", releasedAgo: 9, grade: "6.50 (C)", range: "0–10", percentage: "65.00 %", feedback: "Q3: the strong induction hypothesis was not stated." },
];

// Fictional teaching staff per unit (same order as UNITS).
const DEMO_STAFF: Array<Record<"admin" | "tutor", string>> = [
  { admin: "Dr Rhea Kaplan", tutor: "Tom Okafor" },
  { admin: "Dr Imogen Hale", tutor: "Priya Raman" },
  { admin: "Dr Marcus Chen", tutor: "Lena Novak" },
  { admin: "Prof. Owen Gale", tutor: "Sami Haddad" },
];

interface Thread {
  id: number;
  unit: number;
  title: string;
  daysAgo: number;
  role: "student" | "tutor" | "admin";
  category: string;
  body: string;
  pinned?: boolean;
  answeredAgo?: number; // days ago it got its accepted answer
  editedAgo?: { days: number; body: string };
  replies: number;
}

const THREADS: Thread[] = [
  { id: 9001, unit: 0, title: "A2 clarification: memoisation table size", daysAgo: 1.2, role: "tutor", category: "Assignments", body: "The table may be O(nW). Anything larger loses marks for space, even if it passes the tests.", pinned: true, replies: 14 },
  { id: 9002, unit: 0, title: "Is Dijkstra allowed for Q3?", daysAgo: 3, role: "student", category: "Assignments", body: "The spec says shortest path, but weights can be negative. Should we use Bellman-Ford?", answeredAgo: 2, replies: 6 },
  { id: 9003, unit: 0, title: "A2 deadline extended to Saturday", daysAgo: 6, role: "admin", category: "Announcements", body: "Because of the Moodle outage on Monday, Assignment 2 is now due Saturday 23:55.", pinned: true, replies: 31 },
  { id: 9004, unit: 0, title: "Week 10 lecture: network flow slides", daysAgo: 4, role: "tutor", category: "Lectures", body: "Slides and the Ford-Fulkerson worked example are on Moodle.", replies: 2 },
  { id: 9005, unit: 0, title: "Quiz 9 covers weeks 8 and 9 only", daysAgo: 0.4, role: "tutor", category: "Quizzes", body: "Quiz 9 covers dynamic programming and network flow. No graph search.", replies: 4 },
  { id: 9006, unit: 0, title: "Final exam: past papers released", daysAgo: 8, role: "admin", category: "Exams", body: "2024 and 2025 papers with worked solutions are in the Exams section.", pinned: true, replies: 12 },
  { id: 9007, unit: 0, title: "Why is my DP solution O(n^2 W)?", daysAgo: 2.5, role: "student", category: "Assignments", body: "I loop over items twice. Is there a way to avoid that?", answeredAgo: 1.8, replies: 5 },
  { id: 9011, unit: 1, title: "eExam: permitted materials", daysAgo: 2, role: "admin", category: "Exams", body: "One double-sided A4 sheet of notes. Calculators must be on the approved list.", pinned: true, editedAgo: { days: 0.6, body: "One double-sided A4 sheet of notes. Calculators must be on the approved list. The formula sheet from week 12 is provided in the exam." }, replies: 22 },
  { id: 9012, unit: 1, title: "Week 11 tutorial solutions released", daysAgo: 4, role: "tutor", category: "Tutorials", body: "Solutions for the bootstrap questions are on Moodle.", replies: 3 },
  { id: 9013, unit: 1, title: "A3 marks released with feedback", daysAgo: 0.8, role: "admin", category: "Announcements", body: "Assignment 3 marks are out. Feedback is in the rubric on Moodle. Regrade requests close in 7 days.", replies: 9 },
  { id: 9014, unit: 1, title: "R: lm() returns NA coefficients", daysAgo: 5, role: "student", category: "Assignments", body: "Two of my predictors are collinear. Should I drop one?", answeredAgo: 4.5, replies: 7 },
  { id: 9015, unit: 1, title: "Consultation before the eExam", daysAgo: 1.5, role: "tutor", category: "General", body: "Extra consultation on Monday 10am to noon, Menzies building room 340.", replies: 1 },
  { id: 9021, unit: 2, title: "Lab 10: ORA-00942 on the shared schema", daysAgo: 0.2, role: "student", category: "Labs", body: "Getting 'table or view does not exist' when querying the shared schema.", replies: 2 },
  { id: 9022, unit: 2, title: "A3 spec published", daysAgo: 12, role: "admin", category: "Assignments", body: "Assignment 3 on transactions is live. Due in week 12.", pinned: true, replies: 19 },
  { id: 9023, unit: 2, title: "A3 due date moved to week 13", daysAgo: 3, role: "admin", category: "Announcements", body: "Several of you have the FIT2004 deadline in the same week, so A3 now closes on Friday of week 13.", pinned: true, replies: 27 },
  { id: 9024, unit: 2, title: "Isolation levels: is SERIALIZABLE required for Q2?", daysAgo: 2, role: "student", category: "Assignments", body: "Q2 asks for no lost updates. Is READ COMMITTED with SELECT FOR UPDATE enough?", answeredAgo: 1, replies: 8 },
  { id: 9025, unit: 2, title: "A2 marks are out", daysAgo: 0.3, role: "admin", category: "Announcements", body: "Assignment 2 marks and feedback are on Moodle.", replies: 5 },
  { id: 9026, unit: 2, title: "Lab 9 solutions", daysAgo: 6, role: "tutor", category: "Labs", body: "Solutions for the PL/SQL trigger lab are up.", replies: 0 },
  { id: 9031, unit: 3, title: "Problem set 8 Q4: induction base case", daysAgo: 2, role: "student", category: "Problem sets", body: "Do we need n = 0 and n = 1 as base cases?", answeredAgo: 1.5, replies: 5 },
  { id: 9032, unit: 3, title: "Consultation hours this week", daysAgo: 5, role: "tutor", category: "General", body: "Extra consultations Thursday 2–4pm in the Woodside building.", replies: 1 },
  { id: 9033, unit: 3, title: "Final exam format", daysAgo: 7, role: "admin", category: "Exams", body: "Two hours, closed book, in person. Six questions; answer all.", pinned: true, replies: 15 },
  { id: 9034, unit: 3, title: "Recurrence relations: characteristic equation with repeated roots", daysAgo: 1, role: "student", category: "Lectures", body: "How do we handle a double root in the week 9 examples?", replies: 3 },
];

export interface DemoSeedResult {
  items: number;
  changes: number;
  memory: number;
  seededAt: string;
}

/** Wipes the demo tables and writes one semester as of `now`. */
// The sources the demo semester stands in for. The demo cycle stamps them as synced, and status
// and settings count them as connected.
export const DEMO_SOURCES: readonly string[] = ["campus-moodle", "campus-ed"];

export async function seedDemo(db: D1Database, now: Date = new Date()): Promise<DemoSeedResult> {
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
  const termStart = (() => {
    const monday = addDayKey(mondayOf(localDay(now.toISOString(), DEMO_ZONE)), -70);
    const [y, m, d] = monday.split("-").map(Number) as [number, number, number];
    return new Date(zonedToUtc(y, m, d, 0, 0, 0, DEMO_ZONE)).toISOString();
  })();

  for (const table of DEMO_TABLES) {
    await db.prepare(`DELETE FROM ${table}`).run().catch(() => undefined);
  }
  await db.prepare("DELETE FROM settings WHERE key = 'deadline_marks'").run();
  // Visitors' notes, term dates and timetable do not outlive the day's demo.
  await db.prepare("DELETE FROM settings WHERE key IN ('overview_widgets', 'timetable')").run();

  // --- items, through a series of syncs -----------------------------------------------------
  const syncs = [70, 60, 50, 42, 35, 30, 24, 16, 12, 9, 7, 6, 5, 4, 3, 2.5, 2, 1.5, 1.2, 1, 0.8, 0.6, 0.4, 0.3, 0.2, 0.05];
  const store = new D1ItemStore(db);
  for (const syncAgo of syncs) {
    const batch: ItemInput[] = [...UNITS.flatMap((unit) => [moodleCourse(unit, termStart), edCourse(unit)])];
    for (const a of ASSESSMENTS) {
      if (a.appears < syncAgo) continue;
      const due = a.moved && a.moved.ago < syncAgo ? a.moved.from : a.due;
      const submitted = a.submittedAgo !== undefined && a.submittedAgo >= syncAgo;
      batch.push(assessment(a, dueAt(due), submitted ? "submitted" : "new"));
    }
    for (const g of GRADES) {
      batch.push(grade(g, g.releasedAgo >= syncAgo, ago(Math.max(g.releasedAgo, 0)).toISOString()));
    }
    for (const t of THREADS) {
      if (t.daysAgo < syncAgo) continue;
      batch.push(thread(t, NOW, syncAgo));
    }
    await new Kernel(store, () => ago(syncAgo)).ingest(batch);
  }
  await labelStructure(db);

  // --- sync history: one row per source per hour for the last week ---------------------------
  const statements: D1PreparedStatement[] = [];
  const insertActivity = db.prepare(
    "INSERT INTO activity_log (at, kind, name, status, error_code, duration_ms, actor, via, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (let hour = 1; hour <= 7 * 24; hour += 1) {
    const at = new Date(NOW - hour * HOUR + 7 * 60_000).toISOString();
    const failed = hour === 31; // one Moodle hiccup, recovered on the next cycle
    statements.push(insertActivity.bind(at, "sync", "campus-moodle", failed ? "error" : "ok", failed ? "upstream_timeout" : null, 900 + ((hour * 131) % 1400), null, "scheduler", JSON.stringify({ pulled: 48, created: hour % 9 === 0 ? 1 : 0, updated: hour % 7 === 0 ? 1 : 0 })));
    statements.push(insertActivity.bind(at, "sync", "campus-ed", "ok", null, 400 + ((hour * 53) % 700), null, "scheduler", JSON.stringify({ pulled: 22, created: hour % 5 === 0 ? 1 : 0, updated: hour % 4 === 0 ? 1 : 0 })));
  }

  // --- agent tool calls from four clients over two weeks -------------------------------------
  const calls: Array<[string, Record<string, unknown>, number]> = [
    ["get_briefs", {}, 3],
    ["upcoming", { days: 7 }, 6],
    ["course", { code: "FIT2004" }, 18],
    ["search_items", { query: "A3 isolation level", course: "FIT3171" }, 4],
    ["changes_since", { cursor: "1200" }, 25],
    ["get_memory", {}, 4],
    ["memory_search", { query: "exam rules", course: "FIT2086" }, 3],
    ["run_playbook", { name: "weekly-plan" }, 1],
    ["save_plan", { kind: "weekly" }, 1],
    ["upcoming", { days: 14, includeOverdue: true }, 9],
    ["course", { code: "FIT3171" }, 21],
    ["write_brief", { kind: "forum-brief" }, 1],
    ["status", {}, 3],
    ["memory", { target: "notes" }, 1],
    ["run_playbook", { name: "exam-prep", course: "MAT1830" }, 1],
    ["search_items", { query: "eExam permitted materials" }, 2],
  ];
  const clients = [
    ["Claude", "oauth"],
    ["ChatGPT", "oauth"],
    ["Claude Code", "mcp_token"],
    ["Codex", "mcp_token"],
  ];
  for (let index = 0; index < 150; index += 1) {
    const [tool, args, count] = calls[(index * 7) % calls.length]!;
    const [actor, via] = clients[index % 9 === 0 ? 3 : index % 5 === 0 ? 2 : index % 3 === 0 ? 1 : 0]!;
    // Busier in the evening, quiet overnight, and busier in the last few days.
    const day = Math.floor((index / 150) ** 1.6 * 14);
    const at = new Date(NOW - day * DAY - (((index * 37) % 9) + 1) * HOUR - ((index * 11) % 60) * 60_000);
    const failed = index % 41 === 17;
    statements.push(
      insertActivity.bind(at.toISOString(), "tool", tool, failed ? "error" : "ok", failed ? "upstream_timeout" : null, 30 + ((index * 53) % 380), actor, via, JSON.stringify({ args, results: count })),
    );
  }

  // --- briefs and plans ----------------------------------------------------------------------
  const insertBrief = db.prepare("INSERT INTO briefs (id, kind, subject, title, body, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const briefs: Array<[string, string, string, string, string, number, number | null]> = [
    ["demo-digest-0", "digest", "today", "Morning digest", "**2 deadlines in 48 hours.** FIT3171 Lab 10 (tomorrow 23:55) and FIT2004 Assignment 2 (Saturday 23:55, moved from Wednesday).\n\n**New marks:** FIT3171 Assignment 2, 33/45 (D). The feedback asks for an outer join in Q7.\n\n**Staff posted:** FIT2086 updated the eExam materials (formula sheet now provided). FIT2004 says Quiz 9 covers weeks 8 and 9 only.", 0.15, null],
    ["demo-forum-fit2004", "forum-brief", "FIT2004", "FIT2004 forum catch-up", "A tutor capped the A2 memo table at O(nW); anything larger loses space marks. Six students asked about negative weights in Q3: use Bellman-Ford, Dijkstra is not accepted. Quiz 9 is weeks 8–9 only.\n\ncursor: 1830", 1.1, null],
    ["demo-exam-mat1830", "exam-prep", "MAT1830", "MAT1830 exam prep: three weeks out", "Final exam: two hours, closed book, six questions, answer all.\n\n**Weak spots from your marks:** strong induction (PS7 Q3), recurrences with repeated roots (asked on Ed yesterday).\n\n**Plan:** one past paper each Sunday; problem set 9 Q1–3 this week; consultation Thursday 2–4pm.", 1.9, 1.5],
    ["demo-digest-1", "digest", "yesterday", "Morning digest", "**FIT3171 Assignment 3 moved** to Friday of week 13 (was week 12).\n\nFIT2086 released Assignment 3 marks. No new deadlines.", 1.2, 1.1],
    ["demo-term", "term", "S2 2026", "Your units this term (4)", "Unicorn finished its first sync and found these units:\n- **FIT2004** — Algorithms and data structures (Moodle, Ed)\n- **FIT2086** — Modelling for data analysis (Moodle, Ed)\n- **FIT3171** — Databases (Moodle, Ed)\n- **MAT1830** — Discrete mathematics for computer science (Moodle, Ed)", 70, 69],
    ["demo-memory-tidy", "memory", "consolidate", "Memory tidied", "Merged 3 duplicate notes about the FIT2004 A2 memo table, retired 2 follow-ups that were done, and confirmed the FIT2086 eExam note against the updated post. One question: is the MAT1830 study group still on Wednesdays?", 4, 3.8],
    ["demo-digest-2", "digest", "2 days ago", "Morning digest", "**MAT1830 Problem set 8** is overdue (was due last night). FIT2004 Quiz 8 marks are out: 7.5/10.", 2.2, 2.1],
  ];
  for (const [id, kind, subject, title, body, createdAgo, readAgo] of briefs) {
    statements.push(insertBrief.bind(id, kind, subject, title, body, ago(createdAgo).toISOString(), readAgo === null ? null : ago(readAgo).toISOString()));
  }
  const week = isoWeek(now);
  const insertPlan = db.prepare("INSERT INTO plans (id, kind, subject, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)");
  statements.push(
    insertPlan.bind(
      `weekly:${week}`,
      "weekly",
      week,
      [
        "## Monday",
        "- [x] Read the FIT3171 A3 spec again (deadline moved to week 13)",
        "- [x] FIT2004 A2 part 1: recurrence and table",
        "## Tuesday",
        "- [x] FIT2086 tutorial 11 bootstrap questions",
        "- [ ] FIT3171 Lab 10 exercises (due Wednesday)",
        "## Wednesday",
        "- [ ] FIT2004 A2 part 2: backtracking the optimal set",
        "- [ ] MAT1830 Problem set 9 Q1–3",
        "## Thursday",
        "- [ ] MAT1830 consultation 2–4pm, bring PS7 Q3",
        "- [ ] FIT2004 Quiz 9 revision: network flow",
        "## Friday",
        "- [ ] FIT2086 eExam past paper (timed, 2 h)",
        "## Saturday",
        "- [ ] FIT2004 A2 final tests and submit by 23:55",
      ].join("\n"),
      ago(2).toISOString(),
      ago(0.3).toISOString(),
    ),
  );
  statements.push(
    insertPlan.bind(
      "assignment:campus-moodle:assessment:523",
      "assignment",
      "campus-moodle:assessment:523",
      [
        "## FIT3171 Assignment 3: Transactions (due Friday, week 13)",
        "- [x] Read the spec and the marking rubric",
        "- [ ] Q1: schedule analysis — conflict serialisability by precedence graph",
        "- [ ] Q2: no lost updates — compare SERIALIZABLE with SELECT … FOR UPDATE (see Ed thread)",
        "- [ ] Q3: write the PL/SQL procedure with explicit savepoints",
        "- [ ] Q4: recovery — redo/undo from the log extract",
        "- [ ] Test against the Oracle VM, then submit the .sql and the PDF",
      ].join("\n"),
      ago(9).toISOString(),
      ago(2.6).toISOString(),
    ),
  );
  for (let start = 0; start < statements.length; start += 90) {
    await db.batch(statements.slice(start, start + 90));
  }

  // --- memory, written by agents and the user over the semester -------------------------------
  const writes: Array<{ ago: number; target: MemoryTarget; actor: string | null; via: string; author: "agent" | "user"; reason?: string; ops: MemoryOperation[] }> = [
    {
      ago: 68,
      target: "user",
      actor: "Claude",
      via: "oauth",
      author: "agent",
      reason: "onboarding",
      ops: [
        { action: "add", content: "Second-year Bachelor of IT at Monash Clayton, majoring in software development", importance: 5 },
        { action: "add", content: "Aims for an HD average this semester; FIT2004 is the unit they worry about most", importance: 4 },
        { action: "add", content: "Prefers short answers, in Chinese when chatting and English for anything submitted", importance: 4 },
        { action: "add", content: "Works at a café Tuesday and Thursday evenings, so plans should keep those free", importance: 4 },
      ],
    },
    { ago: 66, target: "corrections", actor: "Claude", via: "oauth", author: "user", ops: [{ action: "add", content: "FIT2086 weekly quizzes are hurdle-only, not graded" }] },
    {
      ago: 40,
      target: "notes",
      actor: "Claude",
      via: "oauth",
      author: "agent",
      reason: "user said so",
      ops: [
        { action: "add", content: "Studies MAT1830 with Alex on Wednesdays in the Matheson library", course: "MAT1830" },
        { action: "add", content: "Keeps FIT3171 lab SQL in the fit3171-labs repo and runs labs on the Oracle VM", importance: 2 },
      ],
    },
    { ago: 30, target: "corrections", actor: "ChatGPT", via: "oauth", author: "user", ops: [{ action: "add", content: "Never schedule study on Sunday mornings" }] },
    {
      ago: 12,
      target: "notes",
      actor: "Claude",
      via: "oauth",
      author: "agent",
      reason: "decompose-assignment",
      ops: [{ action: "add", content: "Plans to start FIT3171 A3 the weekend before it is due, after FIT2004 A2 is in", evidence: "campus-moodle:assessment:523" }],
    },
    {
      ago: 8,
      target: "notes",
      actor: "Claude Code",
      via: "mcp_token",
      author: "agent",
      ops: [{ action: "add", content: "FIT2004 A2: tutor said the memo table must stay O(nW); avoid the 2D table trick", importance: 4, evidence: "campus-ed:thread:9001" }],
    },
    {
      ago: 6,
      target: "notes",
      actor: "ChatGPT",
      via: "oauth",
      author: "agent",
      reason: "user asked to keep track",
      ops: [
        { action: "add", content: "Waiting on the FIT2086 chief examiner about eExam special consideration", importance: 4, expires: isoDate(ago(-6)) },
        { action: "add", content: "Wants a MAT1830 revision plan two weeks before the final exam", course: "MAT1830" },
      ],
    },
    {
      ago: 4,
      target: "notes",
      actor: "Claude",
      via: "oauth",
      author: "agent",
      reason: "consolidate",
      ops: [{ action: "add", content: "FIT2086 eExam allows one double-sided A4 sheet; approved calculator only", importance: 5, evidence: "campus-ed:thread:9011" }],
    },
    {
      ago: 2.4,
      target: "notes",
      actor: "Claude",
      via: "oauth",
      author: "agent",
      reason: "user said so",
      ops: [{ action: "patch", old_text: "Wednesdays in the Matheson library", content: "Thursdays in the Matheson library" }],
    },
    { ago: 2, target: "notes", actor: "Codex", via: "mcp_token", author: "agent", ops: [{ action: "add", content: "Asked for an extension on MAT1830 Problem set 8", importance: 3, expires: isoDate(ago(1)) }] },
    { ago: 1.3, target: "user", actor: "ChatGPT", via: "oauth", author: "agent", ops: [{ action: "add", content: "Likes plans as checklists by day, with the deadline in brackets", importance: 3 }] },
    { ago: 0.9, target: "notes", actor: null, via: "panel", author: "user", ops: [{ action: "add", content: "Exam timetable is out on 18 Dec; check for clashes between FIT2004 and MAT1830", importance: 4 }] },
  ];
  for (const write of writes) {
    const clock = () => ago(write.ago);
    const memory = new D1MemoryStore(db, clock);
    const activity = new D1ActivityLog(db, clock);
    const writer = { author: write.author, actor: write.actor, via: write.via, reason: write.reason ?? null };
    await trackMemoryWrite(memory, activity, write.target, { actor: write.actor, via: write.via }, () => writeMemory(memory, write.target, write.ops, { now: clock(), writer }), write.reason ? { reason: write.reason } : {});
  }
  // One agent note the user took out again in the panel: agents see it as "undone by the user".
  {
    const clock = () => ago(3.5);
    const memory = new D1MemoryStore(db, clock);
    const activity = new D1ActivityLog(db, clock);
    await trackMemoryWrite(memory, activity, "notes", { actor: "Codex", via: "mcp_token" }, () => writeMemory(memory, "notes", [{ action: "add", content: "Dislikes group work" }], { now: clock(), writer: { author: "agent", actor: "Codex", via: "mcp_token" } }));
    const [change] = await activity.list({ kind: "memory", limit: 1 });
    const undo = () => ago(3.2);
    await trackMemoryWrite(new D1MemoryStore(db, undo), new D1ActivityLog(db, undo), "notes", { actor: null, via: "panel" }, () => writeMemory(new D1MemoryStore(db, undo), "notes", [{ action: "remove", old_text: "Dislikes group work" }], { now: undo(), writer: { author: "user", via: "panel", reason: "Undo from the panel" } }), change ? { undo: change.id, rejected: true } : {});
  }
  // TERM, as unicorn's kernel writes it.
  await new D1MemoryStore(db, () => ago(69)).save(
    "term",
    [`- (auto, ${isoDate(ago(69))}) 4 units this term — S2 2026`, ...UNITS.map((unit) => `- ${unit.code} — ${unit.name} (Ed, Moodle)`)].join("\n"),
  );
  // Agents searched memory: the entries they keep using rank higher.
  const memory = new D1MemoryStore(db, () => ago(0.5));
  const notes = await memory.items("notes");
  const used = notes.filter((item) => /O\(nW\)|eExam allows|Thursdays/.test(item.content)).map((item) => item.id);
  await memory.touch(used);
  await memory.touch(used.slice(0, 2));
  await new D1MemoryStore(db, () => ago(0.1)).touch(used.slice(0, 1));

  await seedHabits(db, ago, NOW);
  await orderActivityByTime(db);

  const seededAt = now.toISOString();
  await db
    .prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('timetable', ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at")
    .bind(JSON.stringify({ source: { kind: "demo" }, importedAt: seededAt, classes: demoClasses(termStart) }), seededAt)
    .run();
  await db
    .prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('demo_seeded_at', ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at")
    .bind(JSON.stringify(seededAt), seededAt)
    .run();
  const counts = await db
    .prepare("SELECT (SELECT count(*) FROM items) AS items, (SELECT count(*) FROM changes) AS changes, (SELECT count(*) FROM memory_items WHERE deleted_at IS NULL) AS memory")
    .first<{ items: number; changes: number; memory: number }>();
  return { items: counts?.items ?? 0, changes: counts?.changes ?? 0, memory: counts?.memory ?? 0, seededAt };
}

// What the student did in the panel, so the demo shows habits being learnt: three attendance
// check-ins hidden over three weeks (unicorn's own count turns them into a suggestion), and one
// habit an agent proposed from the learn-habits playbook.
async function seedHabits(db: D1Database, ago: (days: number) => Date, now: number): Promise<void> {
  try {
    const hides: Array<[number, number, string]> = [
      [516, 15.6, "Week 8 attendance check-in"],
      [517, 8.4, "Week 9 attendance check-in"],
      [518, 1.7, "Week 10 attendance check-in"],
    ];
    for (const [id, daysAgo, title] of hides) {
      const at = ago(daysAgo);
      await saveDeadlineMark(db, "campus-moodle", `assessment:${id}`, "ignored", at);
      await new D1ActivityLog(db, () => at).record({
        kind: "action",
        name: "deadline.mark",
        status: "ok",
        via: "panel",
        detail: { source: "campus-moodle", itemId: `assessment:${id}`, mark: "ignored", title, course: "FIT2086", kind: "assessment" },
      });
    }
    await detectDeadlineHabits(db, ago(1.7));
    await proposeCandidate(
      db,
      {
        ruleKey: "agent:demo-plan-lead",
        kind: "agent",
        target: "user",
        content: "Starts an assignment plan about four days before it is due (4 of the last 5 assignments).",
        evidences: ["campus-moodle:assessment:502", "campus-moodle:assessment:512", "campus-moodle:assessment:522", "campus-moodle:assessment:523"],
        count: 4,
        proposedBy: "Claude",
      },
      new Date(now - 0.9 * DAY),
    );
  } catch {
    // A database without migration 0022 has nowhere to keep suggestions; the rest of the demo stands.
  }
}

// The seed writes memory history after the tool calls, with earlier clocks; real rows arrive in
// time order, and the Activity page lists by id. Renumber by time, keeping undo links intact.
async function orderActivityByTime(db: D1Database): Promise<void> {
  const { results } = await db.prepare("SELECT * FROM activity_log ORDER BY at, id").all<Record<string, unknown> & { id: number; detail_json: string | null }>();
  const ids = new Map(results.map((row, index) => [row.id, index + 1]));
  const statements: D1PreparedStatement[] = [db.prepare("DELETE FROM activity_log")];
  for (const [index, row] of results.entries()) {
    let detail = row.detail_json;
    if (detail) {
      const parsed = JSON.parse(detail) as { undo?: unknown };
      if (typeof parsed.undo === "number") detail = JSON.stringify({ ...parsed, undo: ids.get(parsed.undo) ?? parsed.undo });
    }
    statements.push(
      db
        .prepare("INSERT INTO activity_log (id, at, kind, name, status, error_code, duration_ms, actor, via, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(index + 1, row.at, row.kind, row.name, row.status, row.error_code ?? null, row.duration_ms ?? null, row.actor ?? null, row.via ?? null, detail),
    );
  }
  await db.batch(statements);
}

/** Reseeds when the demo data is from before today (Melbourne), so dates always read as "now". */
export async function reseedDemoIfStale(
  db: D1Database,
  now: Date = new Date(),
  seed: (now: Date) => Promise<DemoSeedResult> = (at) => seedDemo(db, at),
): Promise<DemoSeedResult | null> {
  const row = await db.prepare("SELECT value_json FROM settings WHERE key = 'demo_seeded_at'").first<{ value_json: string }>();
  const seededAt = row ? (JSON.parse(row.value_json) as string) : null;
  if (seededAt && now.getTime() - Date.parse(seededAt) < 20 * HOUR) return null;
  return seed(now);
}

/**
 * Seeds `target` by building the semester in `scratch`, an empty database, and copying the
 * result over in one batch. The Worker needs this: D1 allows 1000 queries per invocation and a
 * seed makes about 4000, while a Durable Object's own SQLite (src/demo/scratch-d1.ts) has no cap.
 */
export async function seedDemoVia(target: D1Database, scratch: D1Database, now: Date = new Date()): Promise<DemoSeedResult> {
  await cloneSchema(target, scratch);
  const result = await seedDemo(scratch, now);
  await copyDemo(scratch, target);
  return result;
}

/** Creates `target`'s tables, indexes, FTS tables and triggers in the empty `scratch`. */
export async function cloneSchema(target: D1Database, scratch: D1Database): Promise<void> {
  const { results } = await target
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, rowid")
    .all<{ type: string; name: string; sql: string }>();
  const virtuals = results.filter((row) => row.type === "table" && /^CREATE VIRTUAL TABLE/i.test(row.sql)).map((row) => row.name);
  for (const row of results) {
    // SQLite and Cloudflare internals, wrangler's migration ledger, and FTS shadow tables (an FTS
    // table creates its own).
    if (/^(sqlite_|_cf_|d1_)/i.test(row.name)) continue;
    if (virtuals.some((name) => row.name.startsWith(`${name}_`))) continue;
    await scratch.prepare(row.sql).run();
  }
}

const COPY_CHUNK_CHARS = 60_000;

/** Replaces the demo tables (and the demo marker setting) in `target` with `scratch`'s rows, atomically. */
export async function copyDemo(scratch: D1Database, target: D1Database): Promise<void> {
  // Deletes first, children before parents; the copy then refills parents before children.
  const statements: D1PreparedStatement[] = [target.prepare("PRAGMA defer_foreign_keys = on")];
  // A table a newer migration adds is skipped until that migration reaches the target.
  const present = new Set(
    (await target.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>()).results.map((row) => row.name),
  );
  const tables = DEMO_TABLES.filter((table) => present.has(table));
  const settingKeys = DEMO_SETTINGS.map((key) => `'${key}'`).join(", ");
  for (const table of tables) statements.push(target.prepare(`DELETE FROM "${table}"`));
  statements.push(target.prepare(`DELETE FROM settings WHERE key IN (${settingKeys})`));
  const sources: Array<[string, string]> = [...[...tables].reverse().map((table): [string, string] => [table, `SELECT * FROM "${table}"`]), ["settings", `SELECT * FROM settings WHERE key IN (${settingKeys})`]];
  for (const [table, query] of sources) {
    const rows = await scratch.prepare(query).all<Record<string, unknown>>();
    if (rows.results.length === 0) continue;
    const columns = Object.keys(rows.results[0]!);
    const insert = `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(", ")}) SELECT ${columns.map((_, index) => `json_extract(value, '$[${index}]')`).join(", ")} FROM json_each(?)`;
    let chunk: unknown[][] = [];
    let size = 0;
    const flush = () => {
      if (chunk.length) statements.push(target.prepare(insert).bind(JSON.stringify(chunk)));
      chunk = [];
      size = 0;
    };
    for (const row of rows.results) {
      const values = columns.map((column) => row[column] ?? null);
      size += JSON.stringify(values).length;
      chunk.push(values);
      if (size > COPY_CHUNK_CHARS) flush();
    }
    flush();
  }
  await target.batch(statements);
}

function moodleCourse(unit: Unit, startsAt: string): ItemInput {
  return {
    id: `course:${unit.moodle}`,
    source: "campus-moodle",
    kind: "course",
    title: `${unit.code} ${unit.name} - S2 2026`,
    timestamp: startsAt,
    url: `https://learning.monash.edu/course/view.php?id=${unit.moodle}`,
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

function edCourse(unit: Unit): ItemInput {
  return {
    id: `course:${unit.ed}`,
    source: "campus-ed",
    kind: "course",
    title: `${unit.code} ${unit.name}`,
    timestamp: "2026-07-20T00:00:00.000Z",
    url: `https://edstem.org/au/courses/${unit.ed}/discussion/`,
    raw: { id: unit.ed, code: unit.code },
    facets: [
      {
        type: "course-identity",
        data: { platform: "ed", platformId: String(unit.ed), code: unit.code, status: "active", term: "S2 2026" },
        capabilities: [{ name: "has-course-status", primitive: "state", field: "status" }],
      },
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
    url: `https://learning.monash.edu/mod/assign/view.php?id=${a.id}`,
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
    url: `https://learning.monash.edu/mod/assign/view.php?id=${g.cmid}`,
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

function thread(t: Thread, now: number, syncAgo: number): ItemInput {
  const unit = UNITS[t.unit]!;
  const answered = t.answeredAgo !== undefined && t.answeredAgo >= syncAgo;
  const body = t.editedAgo && t.editedAgo.days >= syncAgo ? t.editedAgo.body : t.body;
  // Replies grow as the thread ages.
  const age = Math.max(0, t.daysAgo - syncAgo) / Math.max(t.daysAgo, 0.01);
  const replies = Math.round(t.replies * Math.min(1, 0.3 + age));
  return {
    id: `thread:${t.id}`,
    source: "campus-ed",
    kind: "thread",
    title: t.title,
    timestamp: new Date(now - t.daysAgo * DAY).toISOString(),
    url: `https://edstem.org/au/courses/${unit.ed}/discussion/${t.id - 8000}`,
    body,
    // Ed names the poster; staff names here are made up, so the onboarding staff offer has people.
    raw: { id: t.id, course_id: unit.ed, reply_count: replies, author: { name: t.role === "student" ? "A student" : DEMO_STAFF[t.unit]![t.role], courseRole: t.role } },
    facets: [
      membership(`course:${unit.ed}`),
      { type: "author", data: { actor: `ed-user:${t.id}`, authorRole: t.role }, capabilities: [{ name: "has-author", primitive: "actor", field: "actor" }] },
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
        data: { replies, votes: Math.round(replies / 2), stars: 0 },
        capabilities: [
          { name: "has-reply-count", primitive: "scalar", field: "replies" },
          { name: "has-vote-count", primitive: "scalar", field: "votes" },
          { name: "has-star-count", primitive: "scalar", field: "stars" },
        ],
      },
      { type: "discussion-category", data: { category: t.category }, capabilities: [] },
    ],
  };
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function isoWeek(date: Date): string {
  const local = new Date(date.getTime() + ZONE_OFFSET_HOURS * HOUR);
  const target = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()));
  const day = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((target.getTime() - yearStart.getTime()) / DAY + 1) / 7);
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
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
];

/** Twelve teaching weeks of classes from week 1's Monday, with no classes in the week after week 6. */
function demoClasses(termStart: string) {
  const monday = localDay(termStart, DEMO_ZONE);
  const out = [];
  for (let week = 0; week < 13; week++) {
    if (week === 6) continue;
    for (const c of CLASSES) {
      const [y, m, d] = addDayKey(monday, week * 7 + c.day).split("-").map(Number) as [number, number, number];
      const start = zonedToUtc(y, m, d, c.from[0], c.from[1], 0, DEMO_ZONE);
      const unit = UNITS[c.unit]!;
      out.push({
        id: `demo:${unit.code}:${c.kind}:${start}`,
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
