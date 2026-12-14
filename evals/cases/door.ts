// Layer 1: deterministic door cases. Each one is a tool call a client agent would make for a
// real student question, against the eval world (evals/support/world.ts), and what a correct
// answer has to contain. No model runs; these gate every PR.
//
// `args` may use "$cycle1Cursor": the cursor a client holds if it last synced on Tuesday.

export interface DoorCase {
  id: string;
  /** The student question this call answers. Documentation only. */
  question: string;
  tool: string;
  args: Record<string, unknown>;
  expect: {
    /** `source:itemId` refs that must appear. */
    refs?: string[];
    /** Refs that must not appear. */
    notRefs?: string[];
    /** The refs that appear must be exactly these, in this order. */
    refsInOrder?: string[];
    text?: RegExp[];
    notText?: RegExp[];
    /** Required pattern for the trailing `Next:` line. */
    next?: RegExp;
  };
  /**
   * A known door bug this case exposes. The case then runs as an expected failure: CI stays
   * green, and the run turns red the day the bug is fixed so the marker can be removed.
   */
  knownGap?: string;
}

const A1 = "campus-moodle:assessment:1";
const A2 = "campus-moodle:assessment:2";
const P1 = "campus-canvas:assignment:20";
const P2 = "campus-canvas:assignment:21";
const QUIZ = "campus-canvas:assignment:22";
const CLARIFY = "campus-ed:thread:13";
const TRAP = "campus-ed:thread:14";

export const DOOR_CASES: DoorCase[] = [
  {
    id: "changes-since-tuesday",
    question: "What changed since Tuesday?",
    tool: "changes_since",
    args: { cursor: "$cycle1Cursor" },
    expect: {
      refs: [A2, P1, CLARIFY, P2, QUIZ, TRAP],
      notRefs: [A1, "campus-ed:thread:10", "campus-ed:thread:11"],
      text: [/deadline\.changed/, /2026-03-22T00:00:00\.000Z"? → after: "?2026-03-25/, /before: 91 → after: 93/, /notice\.posted/],
    },
  },
  {
    id: "changes-deadlines-only",
    question: "Did any deadline move this week?",
    tool: "changes_since",
    args: { cursor: "$cycle1Cursor", types: ["deadline.changed"] },
    expect: { refsInOrder: [A2] },
  },
  {
    id: "changes-one-course",
    question: "What changed in COMP1511?",
    tool: "changes_since",
    args: { cursor: "$cycle1Cursor", course: "COMP1511" },
    expect: { refs: [P1, P2, QUIZ], notRefs: [A2, CLARIFY] },
  },
  {
    id: "upcoming-week",
    question: "What's due in the next 7 days?",
    tool: "upcoming",
    args: { days: 7 },
    expect: { refsInOrder: [A1, QUIZ, P1], text: [/submitted/] },
  },
  {
    id: "upcoming-fortnight-order",
    question: "What's due in the next two weeks?",
    tool: "upcoming",
    args: { days: 14 },
    expect: { refsInOrder: [A1, QUIZ, P1, A2, P2] },
  },
  {
    id: "upcoming-one-course",
    question: "What's due for COMP1511?",
    tool: "upcoming",
    args: { days: 30, course: "COMP1511" },
    expect: { refsInOrder: [QUIZ, P1, P2] },
  },
  {
    id: "course-joins-sources",
    question: "Show me everything for FIT2004.",
    tool: "course",
    args: { code: "FIT2004" },
    expect: {
      refs: [A1, A2, CLARIFY, "campus-ed:thread:10", "gmail:email:1"],
      notRefs: [P1, P2],
      text: [/Sources: .*campus-moodle/, /Sources: .*campus-ed/, /## Assignment 2 — due 2026-03-25/, /grade:\s*87/],
    },
  },
  {
    id: "course-normalises-code",
    question: "what about comp 1511",
    tool: "course",
    args: { code: "comp 1511" },
    expect: { refs: [P1, P2], notRefs: [A1], text: [/grade:\s*93/] },
  },
  {
    id: "course-unknown",
    question: "What's happening in ZZZ9999?",
    tool: "course",
    args: { code: "ZZZ9999" },
    expect: { notRefs: [A1, A2, P1, P2] },
  },
  {
    id: "search-staff-answer",
    question: "What did staff say about question 3?",
    tool: "search_items",
    args: { query: "recurrence" },
    expect: { refsInOrder: [CLARIFY], text: [/staff/] },
  },
  {
    id: "search-email",
    question: "Did my extension get approved?",
    tool: "search_items",
    args: { query: "extension" },
    expect: { refs: ["gmail:email:1"] },
  },
  {
    id: "life-holds-the-ambiguous-mail",
    question: "Anything outside my units?",
    tool: "life",
    args: {},
    expect: { refs: ["gmail:email:2"] },
  },
  {
    id: "status-names-sources",
    question: "Is unicorn up to date?",
    tool: "status",
    args: {},
    expect: { text: [/campus-moodle|Moodle/, /campus-ed|Ed/, /campus-canvas|Canvas/] },
  },
  {
    id: "memory-has-profile-and-rule",
    question: "What do you know about me?",
    tool: "get_memory",
    args: {},
    expect: { text: [/Bachelor of Computer Science/, /COMP1511 weekly quizzes/, /FIT2004/] },
  },
  {
    id: "memory-search-finds-profile",
    question: "When do I work part-time?",
    tool: "memory_search",
    args: { query: "part-time Wednesdays" },
    expect: { text: [/Wednesdays and Saturdays/] },
  },
  {
    id: "weekly-plan-prefetches-deadlines",
    question: "Plan my week.",
    tool: "run_playbook",
    args: { name: "weekly-plan" },
    // The profile rides along: Claude Code may never show the model the snapshot.
    expect: { text: [/Assignment 1/, /Project 1/, /COMP1511 weekly quizzes/, /User profile[^]*Wednesdays and Saturdays/] },
  },
  {
    id: "changes-carry-due-and-staff-text",
    question: "What changed since Tuesday?",
    tool: "changes_since",
    args: { cursor: "$cycle1Cursor" },
    expect: {
      // A new assessment says when it is due, and a staff notice what it says, not only its title.
      text: [/⟪Project 2⟫ — COMP1511 — [^\n]*due 2026-03-27/, /says: ⟪Question 3 only needs the recurrence/, /standing rules[^]*COMP1511 weekly quizzes/],
      notText: [/says: ⟪Study group/],
    },
  },
  {
    id: "changes-date-posts-by-when-written",
    question: "Anything from the uni by email?",
    tool: "changes_since",
    args: {},
    expect: { text: [/⟪FIT2004 assignment extension granted⟫ — FIT2004 — 2026-03-10[^\n]*posted 2026-03-07/] },
  },
  {
    id: "forum-brief-prefetches-thread-text",
    question: "Give me a forum brief for FIT2004.",
    tool: "run_playbook",
    args: { name: "forum-brief", course: "FIT2004" },
    expect: { text: [/"text":"Question 3 only needs the recurrence/, /"staff":true/] },
  },
];
