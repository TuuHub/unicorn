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
import { ASSESSMENTS, DEMO_STAFF, GRADES, THREADS as CORE_THREADS, UNITS, type Assessment, type By, type DemoPost, type Grade, type Thread, type Unit } from "./semester";
import { MORE_THREADS } from "./semester-forum";
import { generatedThreads } from "./forum-generator";

// Every unit's Ed forum: the threads the briefs, plans and memory refer to, the everyday rest,
// and the deterministic semester-scale generated threads.
const THREADS: Thread[] = [...CORE_THREADS, ...MORE_THREADS, ...generatedThreads()];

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
const DEMO_SETTINGS = ["demo_seeded_at", "deadline_marks", "overview_widgets", "timetable", "last_cycle"];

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

export interface DemoSeedOptions {
  /**
   * The demo's public origin. The made-up items link into the demo's own panel (an Ed thread to the
   * thread reader, a Moodle item to the item page), since visitors can't sign in to the real
   * systems; with an origin the links are absolute, so an AI client gets links that open.
   */
  origin?: string;
}

/** Where the demo's items link: pages of the demo panel, never the real Moodle or Ed. */
export interface DemoLinks {
  item: (source: string, itemId: string) => string;
  thread: (id: number) => string;
  unit: (code: string) => string;
}

export function demoLinks(origin = ""): DemoLinks {
  const base = origin.replace(/\/+$/, "");
  return {
    item: (source, itemId) => `${base}/panel/item/?key=${encodeURIComponent(`${source}:${itemId}`)}`,
    thread: (id) => `${base}/panel/ed/?id=${id}`,
    unit: (code) => `${base}/panel/units/?code=${encodeURIComponent(code)}`,
  };
}

export async function seedDemo(db: D1Database, now: Date = new Date(), options: DemoSeedOptions = {}): Promise<DemoSeedResult> {
  const NOW = now.getTime();
  const links = demoLinks(options.origin);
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
  // Only push a thread when it first appears or its visible posts, answered state, or edited body
  // change (the Kernel never archives items omitted from a batch), keeping 26-sync seeding fast.
  const threadState = new Map<number, string>();
  for (const syncAgo of syncs) {
    const batch: ItemInput[] = [...UNITS.flatMap((unit) => [moodleCourse(unit, termStart, links), ...(unit.ed === null ? [] : [edCourse(unit, unit.ed, links)])])];
    for (const a of ASSESSMENTS) {
      if (a.appears < syncAgo) continue;
      const due = a.moved && a.moved.ago < syncAgo ? a.moved.from : a.due;
      const submitted = a.submittedAgo !== undefined && a.submittedAgo >= syncAgo;
      // Moodle reports a marked activity as graded, as the real plugin does once the mark is out.
      const marked = GRADES.some((g) => g.cmid === a.id && g.releasedAgo >= syncAgo);
      batch.push(assessment(a, dueAt(due), marked && submitted ? "graded" : submitted ? "submitted" : "new", links));
    }
    for (const g of GRADES) {
      batch.push(grade(g, g.releasedAgo >= syncAgo, ago(Math.max(g.releasedAgo, 0)).toISOString(), links));
    }
    const syncedAt = NOW - syncAgo * DAY;
    for (const t of THREADS) {
      if (t.daysAgo < syncAgo) continue;
      const created = NOW - t.daysAgo * DAY;
      const sig = visibleThreadSignature(t, created, syncedAt, syncAgo);
      if (threadState.get(t.id) === sig) continue;
      threadState.set(t.id, sig);
      batch.push(thread(t, NOW, syncAgo, links));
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
    ["demo-term", "term", "S2 2026", `Your units this term (${UNITS.length})`, `Unicorn finished its first sync and found these units:\n${UNITS.map((unit) => `- **${unit.code}** — ${unit.name} (${unit.ed === null ? "Moodle" : "Moodle, Ed"})`).join("\n")}`, 70, 69],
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
        { action: "add", content: "Second-year Bachelor of IT at Monash Clayton, majoring in software development" },
        { action: "add", content: "Aims for an HD average this semester; FIT2004 is the unit they worry about most" },
        { action: "add", content: "Prefers short answers, in Chinese when chatting and English for anything submitted" },
        { action: "add", content: "Works at a café Tuesday and Thursday evenings, so plans should keep those free" },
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
        { action: "add", content: "Keeps FIT3171 lab SQL in the fit3171-labs repo and runs labs on the Oracle VM" },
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
      ops: [{ action: "add", content: "FIT2004 A2: tutor said the memo table must stay O(nW); avoid the 2D table trick", evidence: "campus-ed:thread:9001" }],
    },
    {
      ago: 6,
      target: "notes",
      actor: "ChatGPT",
      via: "oauth",
      author: "agent",
      reason: "user asked to keep track",
      ops: [
        { action: "add", content: "Waiting on the FIT2086 chief examiner about eExam special consideration", expires: isoDate(ago(-6)) },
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
      ops: [{ action: "add", content: "FIT2086 eExam allows one double-sided A4 sheet; approved calculator only", evidence: "campus-ed:thread:9011" }],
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
    { ago: 2, target: "notes", actor: "Codex", via: "mcp_token", author: "agent", ops: [{ action: "add", content: "Asked for an extension on MAT1830 Problem set 8", expires: isoDate(ago(1)) }] },
    { ago: 1.3, target: "user", actor: "ChatGPT", via: "oauth", author: "agent", ops: [{ action: "add", content: "Likes plans as checklists by day, with the deadline in brackets" }] },
    { ago: 1.2, target: "notes", actor: null, via: "panel", author: "user", ops: [{ action: "add", content: "Exam timetable is out on 18 Dec; check for clashes between FIT2004 and MAT1830" }] },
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
    [`- (auto, ${isoDate(ago(69))}) ${UNITS.length} units this term — S2 2026`, ...UNITS.map((unit) => `- ${unit.code} — ${unit.name} (${unit.ed === null ? "Moodle" : "Ed, Moodle"})`)].join("\n"),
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
  // The last of the seed's syncs, as the hourly cycle records it, so status and the panel say when
  // each source last synced instead of "waiting for its first sync".
  const lastSync = ago(syncs[syncs.length - 1]!).toISOString();
  const lastCycle = {
    at: lastSync,
    skipped: false,
    sources: DEMO_SOURCES.map((plugin) => ({ plugin, lastSyncAt: lastSync, lastError: null, pulled: plugin === "campus-ed" ? THREADS.length : ASSESSMENTS.length + GRADES.length, created: 0, updated: 1, unchanged: 0, events: 1 })),
    labeled: 0,
    digest: { status: "skipped", reason: "empty" },
    archived: 0,
  };
  await db
    .prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('last_cycle', ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at")
    .bind(JSON.stringify(lastCycle), lastSync)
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
  if (seededAt && localDay(seededAt, DEMO_ZONE) === localDay(now.toISOString(), DEMO_ZONE)) return null;
  return seed(now);
}

/**
 * Seeds `target` by building the semester in `scratch`, an empty database, and copying the
 * result over in one batch. The Worker needs this: D1 allows 1000 queries per invocation and a
 * seed makes about 4000, while a Durable Object's own SQLite (src/demo/scratch-d1.ts) has no cap.
 */
export async function seedDemoVia(target: D1Database, scratch: D1Database, now: Date = new Date(), options: DemoSeedOptions = {}): Promise<DemoSeedResult> {
  await cloneSchema(target, scratch);
  const result = await seedDemo(scratch, now, options);
  await copyDemo(scratch, target);
  return result;
}

/**
 * Creates `target`'s plain tables and views in the empty `scratch`. Indexes, FTS tables and their
 * triggers are left out: the copy rebuilds FTS through `target`'s own triggers, and on a Durable
 * Object every index entry counts as a written row (the free plan allows 100,000 a day).
 */
export async function cloneSchema(target: D1Database, scratch: D1Database): Promise<void> {
  const { results } = await target
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND type IN ('table', 'view') ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, rowid")
    .all<{ type: string; name: string; sql: string }>();
  const virtuals = results.filter((row) => row.type === "table" && /^CREATE VIRTUAL TABLE/i.test(row.sql)).map((row) => row.name);
  for (const row of results) {
    // SQLite and Cloudflare internals, wrangler's migration ledger, FTS tables and their shadow tables.
    if (/^(sqlite_|_cf_|d1_)/i.test(row.name)) continue;
    if (virtuals.some((name) => row.name === name || row.name.startsWith(`${name}_`))) continue;
    await scratch.prepare(row.sql).run();
  }
}

const COPY_CHUNK_CHARS = 95_000;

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

function moodleCourse(unit: Unit, startsAt: string, links: DemoLinks): ItemInput {
  return {
    id: `course:${unit.moodle}`,
    source: "campus-moodle",
    kind: "course",
    title: `${unit.code} ${unit.name} - S2 2026`,
    timestamp: startsAt,
    url: links.unit(unit.code),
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

function edCourse(unit: Unit, ed: number, links: DemoLinks): ItemInput {
  return {
    id: `course:${ed}`,
    source: "campus-ed",
    kind: "course",
    title: `${unit.code} ${unit.name}`,
    timestamp: "2026-07-20T00:00:00.000Z",
    url: links.unit(unit.code),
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

function membership(course: string): Facet {
  return { type: "course-membership", data: { course }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] };
}

function assessment(a: Assessment, due: string, status: string, links: DemoLinks): ItemInput {
  const unit = UNITS[a.unit]!;
  return {
    id: `assessment:${a.id}`,
    source: "campus-moodle",
    kind: "assessment",
    title: a.name,
    timestamp: due,
    url: links.item("campus-moodle", `assessment:${a.id}`),
    raw: { id: a.id, course: unit.moodle },
    facets: [
      { type: "deadline", data: { dueAt: due }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
      membership(`course:${unit.moodle}`),
      { type: "submission", data: { status }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
    ],
  };
}

function grade(g: Grade, released: boolean, releasedAt: string, links: DemoLinks): ItemInput {
  const unit = UNITS[g.unit]!;
  return {
    id: `grade:${g.cmid}`,
    source: "campus-moodle",
    kind: "grade",
    title: g.name,
    timestamp: released ? releasedAt : "2026-07-27T00:00:00.000Z",
    url: links.item("campus-moodle", `grade:${g.cmid}`),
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

// A post in the stored conversation: what the demo's Ed reader shows (src/demo/ed-thread.ts).
export type StoredDemoPost = {
  author: string;
  role: string | null;
  at: string;
  body: string;
  endorsed: boolean;
  votes: number;
  replies: StoredDemoPost[];
};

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
function postsAt(t: Thread, created: number, at: number): { answers: StoredDemoPost[]; comments: StoredDemoPost[]; count: number; answeredAt: number | null } {
  let count = 0;
  let answeredAt: number | null = null;
  const build = (posts: DemoPost[] | undefined): StoredDemoPost[] =>
    (posts ?? []).flatMap((post) => {
      const when = created + post.h * HOUR;
      if (when > at) return [];
      count += 1;
      const who = author(t.unit, post.by);
      if (post.kind === "answer" && (post.endorsed || (who.role && who.role !== "student")) && (answeredAt === null || when < answeredAt)) answeredAt = when;
      return [{ author: who.name, role: who.role, at: new Date(when).toISOString(), body: post.text, endorsed: Boolean(post.endorsed), votes: post.votes ?? 0, replies: build(post.replies) }];
    });
  const all = (t.posts ?? []).filter((post) => created + post.h * HOUR <= at);
  const answers = build(all.filter((post) => post.kind === "answer"));
  const comments = build(all.filter((post) => post.kind === "comment"));
  return { answers, comments, count, answeredAt };
}

function thread(t: Thread, now: number, syncAgo: number, links: DemoLinks): ItemInput {
  const unit = UNITS[t.unit]!;
  const ed = unit.ed!;
  const created = now - t.daysAgo * DAY;
  const syncedAt = now - syncAgo * DAY;
  const { answers, comments, count, answeredAt } = postsAt(t, created, syncedAt);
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
    url: links.thread(t.id),
    body,
    raw: {
      id: t.id,
      number,
      course_id: ed,
      type: t.type ?? (isQuestion ? "question" : "announcement"),
      category: t.category,
      ...(t.subcategory ? { subcategory: t.subcategory } : {}),
      reply_count: count,
      // Staff and students here are made up; the onboarding staff offer reads the staff names.
      author: { name: poster.name, courseRole: poster.role ?? "student" },
      // Read by the demo's Ed reader in place of a live Ed call. Never present on a real item.
      demo_thread: { answers, comments },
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
  { unit: 4, kind: "Tutorial", day: 4, from: [13, 0], minutes: 110, where: "Menzies Building E365" },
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
