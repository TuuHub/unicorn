// The made-up semester's content: five units, every Moodle deadline and mark a second-year student
// sees by week 10, and each unit's Ed forum with the questions, staff answers and comments under
// them. Everything is made up. The forum follows the shape of real Monash Ed boards (weekly applied
// tasks, assignment clarifications, past-paper questions, tooling trouble, extension rules), but
// every name, post and number here is invented, and no real student or staff member appears.
//
// Times are relative to the moment it is seeded: `due` in days from now, `daysAgo` and
// `releasedAgo` in days before now, and a post's `h` in hours after its thread was posted.

export interface Unit {
  code: string;
  name: string;
  moodle: number;
  /** The Ed course, or null for a unit that only uses Moodle. */
  ed: number | null;
  /** The OnTrack project, for a unit marked by portfolio. */
  ontrack?: number;
}

export const UNITS: Unit[] = [
  { code: "FIT2004", name: "Algorithms and data structures", moodle: 31001, ed: 21001 },
  { code: "FIT2086", name: "Modelling for data analysis", moodle: 31002, ed: 21002 },
  { code: "FIT3171", name: "Databases", moodle: 31003, ed: 21003, ontrack: 41003 },
  { code: "MAT1830", name: "Discrete mathematics for computer science", moodle: 31004, ed: 21004 },
  // An Arts elective: Moodle only, no Ed forum, as many non-IT units are.
  { code: "ATS2023", name: "Professional and academic writing", moodle: 31005, ed: null },
];

export interface Assessment {
  id: number;
  unit: number;
  name: string;
  due: number; // days from now, as it stands today
  appears: number; // days ago it first showed up
  submittedAgo?: number; // days ago it was handed in
  moved?: { ago: number; from: number }; // the deadline moved `ago` days ago, from `from`
}

// Weekly items that repeat across the term, handed in a day before they closed.
function weekly(unit: number, ids: number[], name: (n: number) => string, first: number, dues: number[]): Assessment[] {
  return dues.map((due, index) => ({
    id: ids[index]!,
    unit,
    name: name(first + index),
    due,
    appears: Math.min(70, Math.max(2, 9 - due)),
    ...(due < 0 ? { submittedAgo: -due + 1 } : {}),
  }));
}

export const ASSESSMENTS: Assessment[] = [
  // FIT2004
  { id: 501, unit: 0, name: "Assignment 1: Graph search", due: -38, appears: 70, submittedAgo: 39 },
  { id: 502, unit: 0, name: "Assignment 2: Dynamic programming", due: 2, appears: 30, moved: { ago: 6, from: -1 } },
  ...weekly(0, [541, 542, 543, 544, 545, 546, 506], (n) => `Quiz ${n}`, 1, [-65, -58, -51, -44, -37, -30, -16]),
  { id: 504, unit: 0, name: "Quiz 8", due: -2, appears: 16, submittedAgo: 3 },
  { id: 503, unit: 0, name: "Quiz 9", due: 5, appears: 9 },
  { id: 547, unit: 0, name: "Quiz 10", due: 12, appears: 2 },
  { id: 548, unit: 0, name: "Quiz 11", due: 19, appears: 1 },
  { id: 505, unit: 0, name: "Final exam", due: 26, appears: 50 },
  // FIT2086
  { id: 510, unit: 1, name: "Assignment 1 (Weight: 10%)", due: -55, appears: 70, submittedAgo: 56 },
  { id: 511, unit: 1, name: "Assignment 2: Linear regression", due: -27, appears: 60, submittedAgo: 28 },
  { id: 512, unit: 1, name: "Assignment 3 (Weight: 20%)", due: -6, appears: 35, submittedAgo: 7 },
  { id: 513, unit: 1, name: "Final assessment (eExam)", due: 9, appears: 55 },
  ...weekly(1, [551, 552, 553, 554, 555, 556, 557, 558, 559], (n) => `Weekly quiz ${n}`, 1, [-60, -53, -46, -39, -32, -18, -11, -4, -4]).map((a, index) => (index === 8 ? { ...a, due: 3 - 7, name: "Weekly quiz 9" } : a)),
  { id: 514, unit: 1, name: "Weekly quiz 10", due: 3, appears: 6 },
  { id: 560, unit: 1, name: "Weekly quiz 11", due: 10, appears: 1 },
  // Attendance check-ins the LMS dates like deadlines. The student hid the first one.
  { id: 516, unit: 1, name: "Week 8 attendance check-in", due: -16, appears: 20 },
  { id: 517, unit: 1, name: "Week 9 attendance check-in", due: -9, appears: 13 },
  { id: 518, unit: 1, name: "Week 10 attendance check-in", due: -2, appears: 6 },
  { id: 519, unit: 1, name: "Week 11 attendance check-in", due: 5, appears: 2 },
  // FIT3171
  { id: 521, unit: 2, name: "Assignment 1: Relational model", due: -41, appears: 70, submittedAgo: 42 },
  { id: 522, unit: 2, name: "Assignment 2: Creating, populating and querying", due: -9, appears: 40, submittedAgo: 10 },
  { id: 523, unit: 2, name: "Assignment 3: Transactions", due: 16, appears: 12, moved: { ago: 3, from: 13 } },
  ...weekly(2, [571, 572, 573, 574, 575, 576, 577, 578], (n) => `Lab ${n} exercises`, 2, [-62, -55, -48, -41, -34, -20, -13, -6]),
  { id: 524, unit: 2, name: "Lab 10 exercises", due: 1, appears: 7 },
  { id: 579, unit: 2, name: "Lab 11 exercises", due: 8, appears: 1 },
  { id: 525, unit: 2, name: "Class test 1: Database design", due: -31, appears: 50, submittedAgo: 31 },
  { id: 526, unit: 2, name: "Class test 2: SQL queries and transactions", due: 11, appears: 30 },
  // MAT1830
  ...weekly(3, [591, 592, 593, 594, 595, 534, 535], (n) => `Problem set ${n}`, 1, [-57, -50, -43, -36, -29, -15, -8]),
  { id: 536, unit: 3, name: "Mid-semester test", due: -27, appears: 45, submittedAgo: 27 },
  { id: 531, unit: 3, name: "Problem set 8", due: -1, appears: 15 },
  { id: 532, unit: 3, name: "Problem set 9", due: 6, appears: 8 },
  { id: 596, unit: 3, name: "Problem set 10", due: 13, appears: 1 },
  { id: 533, unit: 3, name: "Final exam", due: 23, appears: 50 },
  // ATS2023
  { id: 601, unit: 4, name: "Diagnostic writing task", due: -63, appears: 70, submittedAgo: 64 },
  { id: 602, unit: 4, name: "Essay proposal and annotated bibliography (20%)", due: -34, appears: 60, submittedAgo: 34 },
  { id: 603, unit: 4, name: "Peer review of draft essay (10%)", due: -13, appears: 30, submittedAgo: 14 },
  ...weekly(4, [611, 612, 613, 614, 615, 616, 617, 618], (n) => `Reading reflection ${n}`, 1, [-59, -52, -45, -38, -31, -17, -10, -3]),
  { id: 619, unit: 4, name: "Reading reflection 9", due: 4, appears: 3 },
  { id: 604, unit: 4, name: "Research essay (40%)", due: 18, appears: 45 },
  { id: 605, unit: 4, name: "Tutorial participation (10%)", due: 25, appears: 70 },
];

export interface OnTrackTask {
  id: number;
  unit: number;
  abbreviation: string;
  name: string;
  due: number;
  target: string;
  /** What the task became, and how many days ago, oldest first. */
  statuses: Array<[daysAgo: number, status: string]>;
}

export const ONTRACK_TASKS: OnTrackTask[] = [
  { id: 1, unit: 2, abbreviation: "1.1P", name: "Entity relationship model", due: -50, target: "Pass", statuses: [[52, "ready_for_feedback"], [48, "complete"]] },
  { id: 2, unit: 2, abbreviation: "4.2C", name: "Normalise a schema", due: -12, target: "Credit", statuses: [[14, "ready_for_feedback"], [9, "fix_and_resubmit"], [5, "ready_for_feedback"], [2, "complete"]] },
  { id: 3, unit: 2, abbreviation: "8.1P", name: "Transactions journal", due: 4, target: "Pass", statuses: [[6, "working_on_it"]] },
  { id: 4, unit: 2, abbreviation: "9.1D", name: "Tune a slow query", due: 11, target: "Distinction", statuses: [] },
];

export interface Grade {
  cmid: number;
  unit: number;
  name: string;
  releasedAgo: number;
  grade: string;
  range: string;
  percentage: string;
  feedback?: string;
}

export const GRADES: Grade[] = [
  // FIT2004
  { cmid: 541, unit: 0, name: "Quiz 1", releasedAgo: 63, grade: "10.00 (HD)", range: "0–10", percentage: "100.00 %" },
  { cmid: 542, unit: 0, name: "Quiz 2", releasedAgo: 56, grade: "8.00 (HD)", range: "0–10", percentage: "80.00 %" },
  { cmid: 543, unit: 0, name: "Quiz 3", releasedAgo: 49, grade: "7.00 (D)", range: "0–10", percentage: "70.00 %" },
  { cmid: 544, unit: 0, name: "Quiz 4", releasedAgo: 42, grade: "9.00 (HD)", range: "0–10", percentage: "90.00 %" },
  { cmid: 545, unit: 0, name: "Quiz 5", releasedAgo: 35, grade: "6.00 (C)", range: "0–10", percentage: "60.00 %" },
  { cmid: 546, unit: 0, name: "Quiz 6", releasedAgo: 28, grade: "8.50 (HD)", range: "0–10", percentage: "85.00 %" },
  { cmid: 501, unit: 0, name: "Assignment 1: Graph search", releasedAgo: 24, grade: "18.50 (D)", range: "0–25", percentage: "74.00 %", feedback: "Correct BFS; the proof of the invariant skips the disconnected case." },
  { cmid: 506, unit: 0, name: "Quiz 7", releasedAgo: 12, grade: "9.00 (HD)", range: "0–10", percentage: "90.00 %" },
  { cmid: 504, unit: 0, name: "Quiz 8", releasedAgo: 1, grade: "7.50 (D)", range: "0–10", percentage: "75.00 %" },
  // FIT2086
  { cmid: 510, unit: 1, name: "Assignment 1 (Weight: 10%)", releasedAgo: 40, grade: "26.50 (HD)", range: "0–28", percentage: "94.64 %", feedback: "Clear working. Q4: state that the variables are independent before multiplying expectations." },
  { cmid: 511, unit: 1, name: "Assignment 2: Linear regression", releasedAgo: 14, grade: "35.50 (HD)", range: "0–40", percentage: "88.75 %", feedback: "Strong diagnostics. Report the confidence interval, not only the estimate." },
  { cmid: 515, unit: 1, name: "Weekly quizzes (best 8 of 10)", releasedAgo: 5, grade: "Pass", range: "Hurdle", percentage: "" },
  { cmid: 512, unit: 1, name: "Assignment 3 (Weight: 20%)", releasedAgo: 0.8, grade: "30.00 (D)", range: "0–36", percentage: "83.33 %", feedback: "Good model selection. Q2.6: the bootstrap interval needs 1000 resamples, you used 100; the seed was not set." },
  // FIT3171
  ...[571, 572, 573, 574, 575, 576, 577, 578].map((cmid, index): Grade => ({
    cmid,
    unit: 2,
    name: `Lab ${index + 2} exercises`,
    releasedAgo: [58, 51, 44, 37, 30, 17, 10, 3][index]!,
    grade: index === 4 ? "0.50" : "1.00",
    range: "0–1",
    percentage: index === 4 ? "50.00 %" : "100.00 %",
    ...(index === 4 ? { feedback: "Trigger compiles but fires once per statement; it needs FOR EACH ROW." } : {}),
  })),
  { cmid: 521, unit: 2, name: "Assignment 1: Relational model", releasedAgo: 28, grade: "41.00 (HD)", range: "0–50", percentage: "82.00 %" },
  { cmid: 525, unit: 2, name: "Class test 1: Database design", releasedAgo: 24, grade: "11.25", range: "0–15", percentage: "75.00 %", feedback: "Lost marks on 3NF: the transitive dependency through postcode was kept." },
  { cmid: 522, unit: 2, name: "Assignment 2: Creating, populating and querying", releasedAgo: 0.3, grade: "33.00 (D)", range: "0–45", percentage: "73.33 %", feedback: "Queries correct; Q7 needs an outer join to keep units with no enrolments." },
  // MAT1830
  { cmid: 591, unit: 3, name: "Problem set 1", releasedAgo: 52, grade: "9.00 (HD)", range: "0–10", percentage: "90.00 %" },
  { cmid: 592, unit: 3, name: "Problem set 2", releasedAgo: 45, grade: "8.50 (HD)", range: "0–10", percentage: "85.00 %" },
  { cmid: 593, unit: 3, name: "Problem set 3", releasedAgo: 38, grade: "7.00 (D)", range: "0–10", percentage: "70.00 %" },
  { cmid: 594, unit: 3, name: "Problem set 4", releasedAgo: 31, grade: "8.00 (HD)", range: "0–10", percentage: "80.00 %" },
  { cmid: 536, unit: 3, name: "Mid-semester test", releasedAgo: 20, grade: "31.00 (D)", range: "0–40", percentage: "77.50 %", feedback: "Q5 (pigeonhole) full marks. Q3: the converse was proved instead of the statement." },
  { cmid: 595, unit: 3, name: "Problem set 5", releasedAgo: 24, grade: "9.50 (HD)", range: "0–10", percentage: "95.00 %" },
  { cmid: 534, unit: 3, name: "Problem set 6", releasedAgo: 10, grade: "8.00 (HD)", range: "0–10", percentage: "80.00 %" },
  { cmid: 535, unit: 3, name: "Problem set 7", releasedAgo: 4, grade: "6.50 (C)", range: "0–10", percentage: "65.00 %", feedback: "Q3: the strong induction hypothesis was not stated." },
  // ATS2023
  { cmid: 601, unit: 4, name: "Diagnostic writing task", releasedAgo: 56, grade: "Complete", range: "Complete/Incomplete", percentage: "" },
  { cmid: 602, unit: 4, name: "Essay proposal and annotated bibliography (20%)", releasedAgo: 18, grade: "15.00 (D)", range: "0–20", percentage: "75.00 %", feedback: "A focused question. Two of the six sources are not peer reviewed; replace them before the essay." },
  { cmid: 603, unit: 4, name: "Peer review of draft essay (10%)", releasedAgo: 6, grade: "8.50 (HD)", range: "0–10", percentage: "85.00 %", feedback: "Specific, kind and useful comments on structure." },
  ...[611, 612, 613, 614, 615, 616, 617].map((cmid, index): Grade => ({
    cmid,
    unit: 4,
    name: `Reading reflection ${index + 1}`,
    releasedAgo: [55, 48, 41, 34, 27, 13, 6][index]!,
    grade: index === 3 ? "1.50" : "2.00",
    range: "0–2",
    percentage: index === 3 ? "75.00 %" : "100.00 %",
  })),
];

// Fictional teaching staff per unit (same order as UNITS).
export const DEMO_STAFF: Array<Record<"admin" | "tutor" | "tutor2", string>> = [
  { admin: "Dr Rhea Kaplan", tutor: "Tom Okafor", tutor2: "Aditi Rao" },
  { admin: "Dr Imogen Hale", tutor: "Priya Raman", tutor2: "Ben Carter" },
  { admin: "Dr Marcus Chen", tutor: "Lena Novak", tutor2: "Yusuf Demir" },
  { admin: "Prof. Owen Gale", tutor: "Sami Haddad", tutor2: "Clara Weiss" },
  { admin: "Dr Hannah Ellis", tutor: "Marco Bianchi", tutor2: "Nadia Haddon" },
];

/** Who wrote a post: a staff slot of the unit, a made-up student's name, or "anon". */
export type By = "admin" | "tutor" | "tutor2" | "anon" | (string & {});

export interface DemoPost {
  kind: "answer" | "comment";
  by: By;
  h: number; // hours after the thread was posted
  text: string;
  endorsed?: boolean;
  votes?: number;
  replies?: DemoPost[];
}

export interface Thread {
  id: number;
  unit: number;
  title: string;
  daysAgo: number;
  role: "student" | "tutor" | "admin";
  /** The poster: a staff slot for staff threads; a student's name, or "anon". */
  by?: By;
  type?: "question" | "announcement" | "post";
  category: string;
  subcategory?: string;
  body: string;
  pinned?: boolean;
  answeredAgo?: number; // days ago it got its accepted answer; otherwise the first staff or endorsed answer
  editedAgo?: { days: number; body: string };
  votes?: number;
  posts?: DemoPost[];
}

const a = (by: By, h: number, text: string, more: Partial<DemoPost> = {}): DemoPost => ({ kind: "answer", by, h, text, ...more });
const c = (by: By, h: number, text: string, more: Partial<DemoPost> = {}): DemoPost => ({ kind: "comment", by, h, text, ...more });

export const THREADS: Thread[] = [
  // ---------------------------------------------------------------- FIT2004
  {
    id: 9101, unit: 0, title: "Welcome to FIT2004", daysAgo: 74, role: "admin", type: "announcement", category: "General", pinned: true, votes: 41,
    body: "Welcome! Lectures are Monday 10am and Friday 9am in LTB G81, and every lecture is recorded. Applied sessions start in week 1: bring a laptop with Python 3.12.\n\nPlease post questions here rather than emailing, so everyone gets the answer. Use the category that fits, search before you post, and make your post private if it includes your code.",
    posts: [c("Maya Lin", 5, "Are the applied quizzes done in the session or at home?"), c("tutor", 7, "In the first 15 minutes of your applied session, on Moodle. They close when the session ends.")],
  },
  {
    id: 9102, unit: 0, title: "Python version on the submission server", daysAgo: 66, role: "student", by: "Arjun Mehta", category: "General", votes: 6,
    body: "Is the autograder on 3.11 or 3.12? I use match statements and want to be sure they work.",
    posts: [a("tutor2", 3, "3.12. Match statements are fine. Only the standard library is available, so no numpy.", { endorsed: true })],
  },
  {
    id: 9103, unit: 0, title: "Quiz 1 answer for Q4 seems wrong", daysAgo: 64, role: "student", by: "anon", category: "Quizzes", subcategory: "Quiz 1",
    body: "Q4 asks for the worst case of insertion sort on a reverse-sorted list and marks Θ(n log n) as correct. Shouldn't it be Θ(n²)?",
    posts: [a("admin", 6, "You are right, the key was wrong. Everyone who chose Θ(n²) now has the mark; the gradebook updates tonight.", { endorsed: true, votes: 12 }), c("Hana Sato", 8, "Thanks for fixing it so quickly!")],
  },
  {
    id: 9104, unit: 0, title: "Assignment 1 released: graph search", daysAgo: 60, role: "admin", type: "announcement", category: "Assignments", subcategory: "A1", pinned: true, votes: 18,
    body: "Assignment 1 is on Moodle, due in week 5. It is worth 25% and is done individually. Read the spec twice; the complexity requirements are marked as strictly as correctness.\n\nThere is a 10% penalty per day late, up to 7 days. Use the special consideration form for anything longer.",
    posts: [c("Leo Rossi", 20, "Will there be an interview for A1?"), c("admin", 22, "A random sample of students will be interviewed in week 7. If you are picked you get an email a week before.")],
  },
  {
    id: 9105, unit: 0, title: "A1 Q2: can we use a set for visited nodes?", daysAgo: 52, role: "student", by: "Chloe Nguyen", category: "Assignments", subcategory: "A1",
    body: "The spec says O(V + E). A Python set gives O(1) average lookups, but is that allowed or do we need a boolean list?",
    posts: [a("tutor", 4, "Either is fine. If you use a set, say in your complexity analysis that you assume O(1) average-case hashing.", { endorsed: true })],
  },
  {
    id: 9106, unit: 0, title: "A1: Is the graph guaranteed to be connected?", daysAgo: 50, role: "student", by: "anon", category: "Assignments", subcategory: "A1", votes: 9,
    body: "None of the examples have a disconnected graph, but the spec doesn't say it can't happen.",
    posts: [a("admin", 5, "No guarantee. Your search should return the right answer when the target can't be reached, and your proof should cover that case too.", { endorsed: true, votes: 7 }), c("Ethan Brooks", 9, "Glad I asked before submitting, my BFS would have crashed.")],
  },
  {
    id: 9107, unit: 0, title: "Time complexity of comparisons", daysAgo: 47, role: "student", by: "anon", category: "Lectures",
    body: "Do we count comparing two strings as O(1) or O(L)? The lecture used O(1) but the tute said otherwise.",
    posts: [
      a("Noah Kim", 1, "I think it's O(1) for assessments and O(L) in general?"),
      a("admin", 6, "Assume O(1) for keys that are integers. For string keys, count the comparison as O(L) where L is the length of the longer string. The radix sort lecture in week 4 relies on that distinction.", { endorsed: true, votes: 5 }),
    ],
  },
  {
    id: 9108, unit: 0, title: "Week 4 applied: counting sort stability", daysAgo: 45, role: "student", by: "Hana Sato", category: "Applied sessions",
    body: "Why does counting sort have to walk the input backwards to stay stable? Walking forwards gave me the same output.",
    posts: [a("tutor2", 3, "Walking forwards is stable too if you place items from the start of each bucket. The backwards walk only matters when you use the prefix sums as end positions. Both versions are in the solutions now.", { endorsed: true })],
  },
  {
    id: 9109, unit: 0, title: "A1 submitted wrong file", daysAgo: 39, role: "student", by: "anon", category: "Assignments", subcategory: "A1",
    body: "I uploaded my test file instead of assignment1.py. The deadline has passed. Can I resubmit?",
    posts: [a("tutor", 2, "Moodle keeps your submission as a draft until you press Submit, but yours is final. Email the unit admin with the right file attached and the time stamp from your machine; don't change it after that.", { endorsed: true })],
  },
  {
    id: 9110, unit: 0, title: "A1 interviews: who has been selected", daysAgo: 30, role: "admin", type: "announcement", category: "Assignments", subcategory: "A1",
    body: "Interview emails went out today. If you got one, book a 10-minute slot through the link in the email by Friday. Bring your code and be ready to explain your invariant.",
    posts: [c("anon", 3, "Is the interview marked or only pass/fail?"), c("admin", 5, "It confirms authorship. If you can't explain your code, your mark for the related task may be reduced.")],
  },
  {
    id: 9111, unit: 0, title: "Assignment 2 released: dynamic programming", daysAgo: 30, role: "admin", type: "announcement", category: "Assignments", subcategory: "A2", pinned: true, votes: 22,
    body: "Assignment 2 is out. Two tasks: the knapsack variant (Q1) and the shortest route with tolls (Q2, Q3). Due Wednesday of week 10 at 23:55.\n\nComplexity matters: a correct solution with the wrong complexity gets at most half marks for that task.",
    posts: [c("Zara Ahmed", 18, "Is Q3 the same graph as Q2?"), c("tutor", 20, "Same graph type, but Q3 allows negative edge weights. Read Q3's constraints carefully.")],
  },
  { id: 9001, unit: 0, title: "A2 clarification: memoisation table size", daysAgo: 1.2, role: "tutor", category: "Assignments", subcategory: "A2", body: "The table may be O(nW). Anything larger loses marks for space, even if it passes the tests.", pinned: true, votes: 14,
    posts: [
      c("Omar Farouk", 2, "So a 2D table of n by W is fine, but n by W by k is not?"),
      c("tutor", 3, "Correct. If you need the third dimension, roll it: you only ever need the previous layer."),
      c("anon", 5, "Does recursion stack depth count as space?"),
      c("tutor", 7, "Yes. A recursive solution with O(n) depth is fine; one with O(W) depth on top of the table is too much."),
      c("Ivy Chen", 9, "Rolling the array fixed my memory error on the big test, thanks."),
    ],
  },
  { id: 9002, unit: 0, title: "Is Dijkstra allowed for Q3?", daysAgo: 3, role: "student", by: "Sofia Petrova", category: "Assignments", subcategory: "A2", body: "The spec says shortest path, but weights can be negative. Should we use Bellman-Ford?", answeredAgo: 2, votes: 11,
    posts: [
      a("Jack Turner", 2, "Dijkstra breaks with negative weights, so Bellman-Ford I think."),
      a("tutor", 24, "Use Bellman-Ford for Q3. Dijkstra is not accepted there, even with a fix-up pass, because it does not meet the correctness requirement. Q2 has no negative weights, so Dijkstra is the intended approach for Q2.", { endorsed: true, votes: 9 }),
      c("Mei Wong", 26, "Do we need to detect negative cycles?"),
      c("tutor", 28, "The input guarantees there are none. You don't have to detect them."),
    ],
  },
  { id: 9003, unit: 0, title: "A2 deadline extended to Saturday", daysAgo: 6, role: "admin", type: "announcement", category: "Announcements", body: "Because of the Moodle outage on Monday, Assignment 2 is now due Saturday 23:55.", pinned: true, votes: 37,
    posts: [
      c("Ravi Iyer", 1, "Thank you!! That outage cost me a whole evening."),
      c("anon", 2, "Does this change the late penalty dates too?"),
      c("admin", 3, "Yes, late penalties now count from Saturday 23:55."),
      c("Ella Murphy", 5, "Will Quiz 9 move as well?"),
      c("admin", 6, "No, Quiz 9 stays where it is."),
    ],
  },
  { id: 9004, unit: 0, title: "Week 10 lecture: network flow slides", daysAgo: 4, role: "tutor", type: "announcement", category: "Lectures", body: "Slides and the Ford-Fulkerson worked example are on Moodle.",
    posts: [c("Daniel Park", 6, "The recording cuts out at 34:00, is there another copy?"), c("tutor", 9, "Re-uploaded the full recording. Same link.")],
  },
  { id: 9005, unit: 0, title: "Quiz 9 covers weeks 8 and 9 only", daysAgo: 0.4, role: "tutor", type: "announcement", category: "Quizzes", subcategory: "Quiz 9", body: "Quiz 9 covers dynamic programming and network flow. No graph search.",
    posts: [c("Aisha Bello", 2, "Is it the same format as Quiz 8, 10 questions in 15 minutes?"), c("tutor", 3, "Same format.")],
  },
  { id: 9006, unit: 0, title: "Final exam: past papers released", daysAgo: 8, role: "admin", type: "announcement", category: "Exams", body: "2024 and 2025 papers with worked solutions are in the Exams section.", pinned: true, votes: 25,
    posts: [c("Lucas Martin", 4, "Will the format be the same as 2025?"), c("admin", 6, "Same structure: short answers on complexity, then three longer algorithm design questions."), c("Grace O'Neill", 30, "2025 Q6(b): the solution uses a min-heap but the question says O(n) total. Is that a typo?"), c("tutor2", 33, "Typo. It should be a bucket queue; the solution file is fixed.")],
  },
  { id: 9007, unit: 0, title: "Why is my DP solution O(n^2 W)?", daysAgo: 2.5, role: "student", by: "Kenji Mori", category: "Assignments", subcategory: "A2", body: "I loop over items twice. Is there a way to avoid that?", answeredAgo: 1.8,
    posts: [a("tutor2", 17, "You don't need the inner loop over items: each cell depends only on the previous item's row. Iterate items once and capacities inside it.", { endorsed: true, votes: 4 }), c("Kenji Mori", 19, "That worked, down to O(nW). Thanks!")],
  },
  {
    id: 9112, unit: 0, title: "Quiz 5 marks look low across the board", daysAgo: 34, role: "student", by: "anon", category: "Quizzes", subcategory: "Quiz 5", votes: 15,
    body: "The average on Quiz 5 is 5.8/10. Was Q7 graded with the wrong key again?",
    posts: [a("admin", 8, "We checked: the key is right. Q7 and Q9 were hard. The best 8 of 10 quizzes count, so one weak quiz won't sink your mark.", { endorsed: true })],
  },
  {
    id: 9113, unit: 0, title: "Reading week consultation times", daysAgo: 29, role: "tutor", type: "announcement", category: "General",
    body: "No applied sessions during the mid-semester break. Consultations run Tuesday 2–4pm and Thursday 11am–1pm on Zoom (link on Moodle).",
  },
  {
    id: 9114, unit: 0, title: "Tips for proving loop invariants?", daysAgo: 26, role: "student", by: "Ella Murphy", category: "Lectures", votes: 8,
    body: "I lost marks on the A1 invariant proof. Any resources on writing them properly?",
    posts: [a("tutor", 5, "State it before the loop, show it holds at the start, show each iteration keeps it, then show what it gives you at the end. The week 2 notes have three worked examples; copy that structure.", { endorsed: true, votes: 6 }), c("Noah Kim", 9, "The CLRS insertion sort example helped me a lot too.")],
  },
  {
    id: 9115, unit: 0, title: "Quiz 7 question about Prim vs Kruskal", daysAgo: 18, role: "student", by: "Mei Wong", category: "Quizzes", subcategory: "Quiz 7",
    body: "Q5 said Prim's is faster on dense graphs. Isn't that only true with a Fibonacci heap?",
    posts: [a("tutor2", 4, "With an adjacency matrix and no heap, Prim's is O(V²), which beats Kruskal's O(E log E) when E is close to V². No Fibonacci heap needed.", { endorsed: true })],
  },
  {
    id: 9116, unit: 0, title: "A2 test cases: is the sample output for Q1 right?", daysAgo: 9, role: "student", by: "Leo Rossi", category: "Assignments", subcategory: "A2", votes: 13,
    body: "Example 3 expects 17 but my solution gets 19 and I've checked it by hand.",
    posts: [
      a("Zara Ahmed", 2, "I also get 19. Item 4 fits with item 2."),
      a("tutor", 10, "Thanks both, example 3 was generated with an older version of the weights. The spec now says 19.", { endorsed: true, votes: 8 }),
    ],
  },
  {
    id: 9117, unit: 0, title: "Can we import heapq for A2?", daysAgo: 7.5, role: "student", by: "anon", category: "Assignments", subcategory: "A2",
    body: "Q2 needs a priority queue. Is heapq allowed or must we write our own?",
    posts: [a("tutor2", 1, "heapq is allowed. Writing your own is not required for A2.", { endorsed: true })],
  },
  {
    id: 9118, unit: 0, title: "Max-flow min-cut intuition", daysAgo: 3.5, role: "student", by: "Daniel Park", category: "Lectures",
    body: "I can run Ford-Fulkerson but I don't get why the max flow equals the min cut. Is there an intuitive explanation?",
    posts: [a("Grace O'Neill", 3, "Every unit of flow has to cross any cut, so flow ≤ every cut. When no augmenting path is left, the reachable set gives a cut that every edge out of is full, so flow = that cut."), c("tutor", 6, "Nice explanation. The week 10 notes, slide 22, draws exactly this.")],
  },
  {
    id: 9119, unit: 0, title: "Applied session swap this week", daysAgo: 2, role: "student", by: "Ravi Iyer", category: "Applied sessions",
    body: "I have a clash on Wednesday because of a FIT3171 test. Can I attend the Thursday applied session instead?",
    posts: [a("tutor2", 5, "Yes, just turn up to Thursday 1pm in Woodside 201 and tell the tutor at the start so your quiz counts.", { endorsed: true })],
  },
  {
    id: 9120, unit: 0, title: "Quiz 8 Q3 has two correct answers?", daysAgo: 1.6, role: "student", by: "anon", category: "Quizzes", subcategory: "Quiz 8", votes: 7,
    body: "Both (b) and (d) give a valid topological order for the graph in Q3.",
    posts: [a("tutor", 14, "You're right. Both now get the mark; the regrade runs tonight.", { endorsed: true, votes: 5 })],
  },
  {
    id: 9121, unit: 0, title: "Is there a lecture on Friday of week 12?", daysAgo: 0.9, role: "student", by: "Lucas Martin", category: "General",
    body: "The timetable shows a lecture but there's a public holiday that week, I think?",
  },
  {
    id: 9122, unit: 0, title: "A2 Q2: tolls as edge weights or vertex weights?", daysAgo: 0.25, role: "student", by: "Aisha Bello", category: "Assignments", subcategory: "A2",
    body: "The toll is charged when you enter a city. Should I move it onto incoming edges, or is there a cleaner way?",
  },

  // ---------------------------------------------------------------- FIT2086
  {
    id: 9201, unit: 1, title: "Welcome to FIT2086 and how the unit runs", daysAgo: 74, role: "admin", type: "announcement", category: "General", pinned: true, votes: 33,
    body: "Welcome! Lectures are on Tuesday 9am, studios on Wednesday. Assessment: three assignments (10%, 20%, 20%), weekly quizzes (hurdle, best 8 of 10), and the final eExam (50%).\n\nYou need R and RStudio installed before week 1. Instructions are in the Getting started section on Moodle.",
    posts: [c("Chloe Nguyen", 12, "Do the weekly quizzes count towards the mark at all?"), c("admin", 14, "No marks, but you must pass 8 of the 10 to pass the unit.")],
  },
  {
    id: 9202, unit: 1, title: "RStudio won't install on Apple Silicon", daysAgo: 70, role: "student", by: "Jack Turner", category: "Software help",
    body: "The installer says the app is damaged. I'm on macOS 15 on an M3.",
    posts: [a("tutor2", 3, "Install R first from CRAN (the arm64 package), then RStudio. If macOS still blocks it, right-click > Open once. Works on every M-series Mac we've tried.", { endorsed: true }), c("Jack Turner", 5, "That worked, thanks.")],
  },
  {
    id: 9203, unit: 1, title: "Week 3 notes: maximum likelihood derivation", daysAgo: 58, role: "student", by: "anon", category: "Lectures", votes: 6,
    body: "On slide 14, how do we get from the log-likelihood to the estimator for σ²? The step looks skipped.",
    posts: [a("tutor", 6, "Differentiate with respect to σ² (treat it as one variable, not σ), set it to zero, and substitute the estimate of μ. The full working is now in the annotated slides.", { endorsed: true, votes: 4 })],
  },
  {
    id: 9204, unit: 1, title: "A1 format: handwritten or typed?", daysAgo: 60, role: "student", by: "anon", category: "Assignments", subcategory: "A1", votes: 10,
    body: "Can we submit scanned handwritten working for the derivations, or must the whole thing be typed?",
    posts: [a("admin", 4, "Handwritten working is fine if it is legible and in a single PDF, with your R code as a separate .R file.", { endorsed: true, votes: 6 }), c("Ivy Chen", 6, "Can we write x^2 for squares in the typed parts?"), c("admin", 9, "Yes.")],
  },
  {
    id: 9205, unit: 1, title: "A1 Q4: expectation of a product of independent RVs", daysAgo: 57, role: "student", by: "anon", category: "Assignments", subcategory: "A1",
    body: "Can we just write E[XY] = E[X]E[Y] or do we need to prove it?",
    posts: [a("tutor", 5, "You can use it, but say that it needs independence and that the question gives it to you.", { endorsed: true })],
  },
  {
    id: 9206, unit: 1, title: "A1 grades released", daysAgo: 40, role: "admin", type: "announcement", category: "Assignments", subcategory: "A1",
    body: "A1 marks and feedback are on Moodle. The median was 24/28. Regrade requests close in 7 days and must point to a specific rubric item.",
  },
  {
    id: 9207, unit: 1, title: "A2: how many decimal places?", daysAgo: 36, role: "student", by: "Omar Farouk", category: "Assignments", subcategory: "A2",
    body: "For Q2.5 and Q2.6, how many decimal places should we round to?",
    posts: [a("tutor2", 7, "Three significant figures is fine. Don't round intermediate results.", { endorsed: true })],
  },
  {
    id: 9208, unit: 1, title: "Approximate 95% confidence interval: use 1.96 or 2?", daysAgo: 30, role: "student", by: "anon", category: "Assignments", subcategory: "A2", votes: 5,
    body: "The notes use 1.96 but the studio used 2. Which one do you want for A2?",
    posts: [a("admin", 18, "Either gets full marks, as long as you say which one you used.", { endorsed: true })],
  },
  {
    id: 9209, unit: 1, title: "Lecture live stream keeps dropping", daysAgo: 66, role: "student", by: "anon", category: "General", votes: 10,
    body: "The stream dropped three times today. Is it on our end?",
    posts: [a("admin", 4, "It was the venue's connection. Today's recording is complete and uploaded. We've asked for a wired connection from next week.", { endorsed: true })],
  },
  { id: 9011, unit: 1, title: "eExam: permitted materials", daysAgo: 2, role: "admin", type: "announcement", category: "Exams", body: "One double-sided A4 sheet of notes. Calculators must be on the approved list.", pinned: true, editedAgo: { days: 0.6, body: "One double-sided A4 sheet of notes. Calculators must be on the approved list. The formula sheet from week 12 is provided in the exam." }, votes: 22,
    posts: [
      c("Hana Sato", 3, "Is a CAS calculator allowed?"),
      c("admin", 5, "No. Only calculators on the approved list, and none of those are CAS."),
      c("anon", 8, "Do we need to memorise the AIC and BIC formulas?"),
      c("admin", 30, "They are on the formula sheet, which we've now added to the exam (see the edit above)."),
      c("Ethan Brooks", 32, "Can the A4 sheet be typed?"),
      c("admin", 34, "Typed or handwritten, both fine."),
    ],
  },
  { id: 9012, unit: 1, title: "Week 11 tutorial solutions released", daysAgo: 4, role: "tutor", type: "announcement", category: "Tutorials", body: "Solutions for the bootstrap questions are on Moodle." },
  { id: 9013, unit: 1, title: "A3 marks released with feedback", daysAgo: 0.8, role: "admin", type: "announcement", category: "Announcements", body: "Assignment 3 marks are out. Feedback is in the rubric on Moodle. Regrade requests close in 7 days.", votes: 9,
    posts: [c("anon", 2, "The median looks a lot lower than A2. Was it marked harder?"), c("admin", 4, "Same rubric approach. Most lost marks on Q2.6: too few bootstrap resamples, and no seed set."), c("Mei Wong", 6, "Is there a regrade form or do we email?"), c("admin", 7, "The form is linked under the A3 submission box.")],
  },
  { id: 9014, unit: 1, title: "R: lm() returns NA coefficients", daysAgo: 5, role: "student", by: "Grace O'Neill", category: "Assignments", subcategory: "A3", body: "Two of my predictors are collinear. Should I drop one?", answeredAgo: 4.5,
    posts: [a("tutor", 12, "Yes. lm() gives NA when a column is a linear combination of others. Drop one of them and say why in the report.", { endorsed: true, votes: 3 }), c("Grace O'Neill", 14, "Thank you, dropped weekly_total since it's the sum of the days.")],
  },
  { id: 9015, unit: 1, title: "Consultation before the eExam", daysAgo: 1.5, role: "tutor", type: "announcement", category: "General", body: "Extra consultation on Monday 10am to noon, Menzies building room 340.",
    posts: [c("Arjun Mehta", 3, "Will it be recorded?"), c("tutor", 5, "No, it is in person only.")],
  },
  {
    id: 9210, unit: 1, title: "Assignment 3 released", daysAgo: 35, role: "admin", type: "announcement", category: "Assignments", subcategory: "A3", pinned: true,
    body: "A3 is on Moodle, due Friday of week 9. Submit a PDF report and your .R file. Set the seed to 2086 at the start of your script so we can reproduce your bootstrap.",
  },
  {
    id: 9211, unit: 1, title: "A3: can't upload .R files", daysAgo: 22, role: "student", by: "anon", category: "Assignments", subcategory: "A3",
    body: "Moodle only accepts PDF in the submission box.",
    posts: [a("tutor2", 2, "Fixed. The box now accepts .R too. Refresh the page.", { endorsed: true })],
  },
  {
    id: 9212, unit: 1, title: "Do we need to include R output in the report?", daysAgo: 20, role: "student", by: "anon", category: "Assignments", subcategory: "A3", votes: 4,
    body: "Or only the numbers we interpret?",
    posts: [a("tutor", 9, "Only what you interpret. Raw console dumps lose marks for presentation.", { endorsed: true })],
  },
  {
    id: 9213, unit: 1, title: "A3 Q2.6: bootstrap resamples", daysAgo: 15, role: "student", by: "Ravi Iyer", category: "Assignments", subcategory: "A3", votes: 8,
    body: "How many bootstrap resamples should we use? 100 takes a few seconds, 1000 is much slower.",
    posts: [a("admin", 11, "Use at least 1000. Fewer gives an unstable interval, and the rubric checks for it.", { endorsed: true, votes: 6 })],
  },
  {
    id: 9214, unit: 1, title: "Studio 6 solutions?", daysAgo: 25, role: "student", by: "Leo Rossi", category: "Studios",
    body: "Week 6 studio solutions aren't on Moodle yet.",
    posts: [a("tutor2", 20, "Up now. Sorry for the delay.", { endorsed: true })],
  },
  {
    id: 9215, unit: 1, title: "When are A2 grades released?", daysAgo: 18, role: "student", by: "anon", category: "Assignments", subcategory: "A2", votes: 8,
    body: "It's been three weeks since the deadline.",
    posts: [a("admin", 4, "This week. Marking is done and being moderated.", { endorsed: true })],
  },
  {
    id: 9216, unit: 1, title: "Bias-variance trade-off: why does variance go up with complexity?", daysAgo: 11, role: "student", by: "Sofia Petrova", category: "Lectures",
    body: "I get the picture but not the reason. Why does a more complex model have higher variance?",
    posts: [a("tutor", 7, "A more flexible model can fit the noise in each particular sample, so if you redraw the sample the fitted curve moves a lot. That spread across samples is the variance.", { endorsed: true, votes: 3 }), c("Sofia Petrova", 10, "Oh, across samples, not across x. Makes sense now.")],
  },
  {
    id: 9217, unit: 1, title: "Sample eExam on Moodle?", daysAgo: 9, role: "student", by: "anon", category: "Exams", votes: 6,
    body: "I can't find the sample eExam mentioned in the lecture.",
    posts: [a("admin", 26, "It's in the Exam preparation section, visible from today.", { endorsed: true })],
  },
  {
    id: 9218, unit: 1, title: "AIC vs BIC for the exam", daysAgo: 6, role: "student", by: "Ethan Brooks", category: "Exams",
    body: "When the question doesn't say which criterion to use, which one should we pick?",
    posts: [a("tutor", 30, "Use the one the question names. If it doesn't, BIC when you want the true model, AIC when you care about prediction, and say which you used.", { endorsed: true })],
  },
  {
    id: 9219, unit: 1, title: "How detailed should short answers be?", daysAgo: 3, role: "student", by: "anon", category: "Exams",
    body: "For the 2-mark interpretation questions, is one sentence enough?",
    posts: [a("admin", 20, "One or two sentences with the number and what it means in context. No need for paragraphs.", { endorsed: true })],
  },
  {
    id: 9220, unit: 1, title: "Can I sit the eExam at the Peninsula campus?", daysAgo: 0.7, role: "student", by: "Kenji Mori", category: "Exams",
    body: "I live much closer to Peninsula. Is that allowed?",
  },
  {
    id: 9221, unit: 1, title: "Studio 11 question 3 typo", daysAgo: 0.35, role: "student", by: "Daniel Park", category: "Studios",
    body: "Q3 says n = 50 but the dataset has 48 rows. Which should we use?",
  },

  // ---------------------------------------------------------------- FIT3171
  {
    id: 9301, unit: 2, title: "Welcome to FIT3171", daysAgo: 74, role: "admin", type: "announcement", category: "General", pinned: true, votes: 28,
    body: "Welcome! You need the Oracle VM (instructions on Moodle) and a GitLab account set up before your week 2 lab. Labs are graded each week (1% each), due Monday 23:55 after your lab.",
    posts: [c("anon", 20, "Why are labs due Monday for everyone even if our lab is on Friday?"), c("admin", 23, "Each lab is released the Saturday before, so everyone has the same time. They take about an hour if you've done the workshop.")],
  },
  {
    id: 9302, unit: 2, title: "GitLab token expired", daysAgo: 60, role: "student", by: "Noah Kim", category: "Software help",
    body: "git push asks for a password and my token doesn't work any more.",
    posts: [a("tutor2", 2, "Tokens expire after 30 days. Create a new one in GitLab > Preferences > Access tokens with write_repository, then update it in your credential manager (Keychain on macOS).", { endorsed: true, votes: 4 }), c("Lucas Martin", 6, "Same problem, that fixed it.")],
  },
  {
    id: 9303, unit: 2, title: "Lab 3: are short extensions possible for labs?", daysAgo: 52, role: "student", by: "anon", category: "Labs",
    body: "The short extension form says labs aren't eligible. Is that right?",
    posts: [a("admin", 1, "Correct. Labs are practical assessments, which are not eligible for short extensions. Use special consideration if you were sick.", { endorsed: true }), c("anon", 3, "Fair enough, thanks.")],
  },
  {
    id: 9304, unit: 2, title: "Oracle account locked", daysAgo: 45, role: "student", by: "Hana Sato", category: "Software help",
    body: "ORA-28000: the account is locked. I think I typed the wrong password too many times.",
    posts: [a("tutor", 3, "Unlocked. Wait 5 minutes before trying again.", { endorsed: true })],
  },
  {
    id: 9305, unit: 2, title: "Assignment 1 released: relational model", daysAgo: 66, role: "admin", type: "announcement", category: "Assignments", subcategory: "A1", pinned: true,
    body: "A1 is on Moodle, due Friday of week 5. Submit your logical model PDF and the generated schema .sql.",
  },
  {
    id: 9306, unit: 2, title: "A1: recursive relationship in the logical model", daysAgo: 55, role: "student", by: "Chloe Nguyen", category: "Assignments", subcategory: "A1", votes: 3,
    body: "A driver can mentor other drivers. How do I show that in the logical model?",
    posts: [a("tutor2", 4, "Add a foreign key in DRIVER that references DRIVER's own primary key, named for its role, e.g. mentor_id. It is optional, so make it nullable.", { endorsed: true })],
  },
  {
    id: 9307, unit: 2, title: "A1: surrogate key for TRIP?", daysAgo: 48, role: "student", by: "anon", category: "Assignments", subcategory: "A1",
    body: "The natural key is (vehicle, start time). Can I add trip_id as a surrogate?",
    posts: [a("admin", 6, "Yes, and keep the natural key as a unique constraint so it is still protected.", { endorsed: true, votes: 5 })],
  },
  {
    id: 9308, unit: 2, title: "A1: naming conventions", daysAgo: 47, role: "student", by: "Ella Murphy", category: "Assignments", subcategory: "A1", votes: 5,
    body: "Upper case or lower case for attribute names?",
    posts: [a("tutor", 9, "Lower case with underscores, the same in every task. Consistency is what's marked.", { endorsed: true })],
  },
  {
    id: 9309, unit: 2, title: "Class test 1: sample test solutions", daysAgo: 36, role: "tutor", type: "announcement", category: "Class tests", subcategory: "Class test 1",
    body: "The sample test solutions are on Moodle. The real test is in your week 6 workshop slot, 50 minutes, on normalisation and relational algebra.",
    posts: [c("Ravi Iyer", 5, "For relational algebra, do we use the notation from the lecture or the textbook?"), c("tutor", 7, "The lecture's. Both are accepted if they are clear.")],
  },
  {
    id: 9310, unit: 2, title: "Class test 1 feedback", daysAgo: 23, role: "student", by: "anon", category: "Class tests", subcategory: "Class test 1",
    body: "Where can we see which questions we got wrong?",
    posts: [a("admin", 5, "Open the quiz in Moodle and click Review. Feedback per question is visible until the end of semester.", { endorsed: true })],
  },
  { id: 9021, unit: 2, title: "Lab 10: ORA-00942 on the shared schema", daysAgo: 0.2, role: "student", by: "Omar Farouk", category: "Labs", subcategory: "Lab 10", body: "Getting 'table or view does not exist' when querying the shared schema.",
    posts: [a("Ivy Chen", 1.5, "Prefix the table with the schema owner: SELECT * FROM UNI.enrolment. The lab uses the shared schema, not yours."), c("Omar Farouk", 2.5, "That fixed it, thank you!")],
  },
  { id: 9022, unit: 2, title: "A3 spec published", daysAgo: 12, role: "admin", type: "announcement", category: "Assignments", subcategory: "A3", body: "Assignment 3 on transactions is live. Due in week 12.", pinned: true, votes: 19,
    posts: [c("anon", 6, "Is it individual?"), c("admin", 7, "Yes, individual."), c("Aisha Bello", 30, "Do we submit to GitLab or Moodle?"), c("admin", 32, "Both: push to GitLab and upload the PDF to Moodle.")],
  },
  { id: 9023, unit: 2, title: "A3 due date moved to week 13", daysAgo: 3, role: "admin", type: "announcement", category: "Announcements", body: "Several of you have the FIT2004 deadline in the same week, so A3 now closes on Friday of week 13.", pinned: true, votes: 27,
    posts: [c("Kenji Mori", 1, "Thank you so much."), c("anon", 2, "Does Class test 2 move too?"), c("admin", 3, "No, Class test 2 stays in week 11.")],
  },
  { id: 9024, unit: 2, title: "Isolation levels: is SERIALIZABLE required for Q2?", daysAgo: 2, role: "student", by: "Jack Turner", category: "Assignments", subcategory: "A3", body: "Q2 asks for no lost updates. Is READ COMMITTED with SELECT FOR UPDATE enough?", answeredAgo: 1, votes: 6,
    posts: [a("tutor", 24, "Yes. READ COMMITTED with SELECT ... FOR UPDATE on the rows you change prevents lost updates. Explain in your answer why it works; SERIALIZABLE is accepted too.", { endorsed: true, votes: 4 }), c("Jack Turner", 26, "Great, I'll compare both in the write-up.")],
  },
  { id: 9025, unit: 2, title: "A2 marks are out", daysAgo: 0.3, role: "admin", type: "announcement", category: "Announcements", body: "Assignment 2 marks and feedback are on Moodle.",
    posts: [c("anon", 1, "The feedback for Q7 says 'outer join'. Was an inner join given any marks?"), c("admin", 3, "Partial marks, because it drops units with no enrolments.")],
  },
  { id: 9026, unit: 2, title: "Lab 9 solutions", daysAgo: 6, role: "tutor", type: "announcement", category: "Labs", subcategory: "Lab 9", body: "Solutions for the PL/SQL trigger lab are up." },
  {
    id: 9311, unit: 2, title: "A2: may AI write our INSERT statements?", daysAgo: 25, role: "student", by: "Leo Rossi", category: "Assignments", subcategory: "A2", votes: 7,
    body: "The AI-generated inserts use DATE '2026-01-01' instead of TO_DATE. Is that okay?",
    posts: [a("admin", 1, "Only use what we taught. We taught TO_DATE with a format mask, so use that, AI or not. And declare any AI use in your submission.", { endorsed: true, votes: 5 })],
  },
  {
    id: 9312, unit: 2, title: "A2 Q5: COUNT(*) vs COUNT(column)", daysAgo: 19, role: "student", by: "Mei Wong", category: "Assignments", subcategory: "A2",
    body: "My count is off by 3 compared to the expected output.",
    posts: [a("tutor2", 5, "COUNT(*) counts rows from the outer join with no match. Use COUNT(enrolment.unit_code) to count only real enrolments.", { endorsed: true, votes: 2 })],
  },
  {
    id: 9313, unit: 2, title: "GlobalProtect needed off campus?", daysAgo: 42, role: "student", by: "anon", category: "Software help", votes: 3,
    body: "I can't reach the Oracle server from home.",
    posts: [a("tutor", 2, "Yes, connect GlobalProtect first. The Oracle server is only reachable from the university network.", { endorsed: true }), c("Daniel Park", 30, "If it still fails, restart the VM after connecting; it caches the old route.")],
  },
  {
    id: 9314, unit: 2, title: "Workshop 6 recording missing", daysAgo: 33, role: "student", by: "Sofia Petrova", category: "Workshops",
    body: "The week 6 workshop recording isn't on Moodle.",
    posts: [a("tutor2", 8, "Recording failed that day. The slides have speaker notes, and last year's recording covers the same material (linked under week 6).", { endorsed: true })],
  },
  {
    id: 9315, unit: 2, title: "Class test 2: what's in scope?", daysAgo: 8, role: "student", by: "anon", category: "Class tests", subcategory: "Class test 2", votes: 9,
    body: "Does Class test 2 include PL/SQL triggers or only SQL and transactions?",
    posts: [a("admin", 6, "SQL queries (weeks 7–9) and transactions (week 10). No PL/SQL.", { endorsed: true, votes: 6 })],
  },
  {
    id: 9316, unit: 2, title: "Deadlock example from the week 10 lecture", daysAgo: 4, role: "student", by: "Grace O'Neill", category: "Lectures",
    body: "In the example, why doesn't T2 just wait for T1 to finish?",
    posts: [a("tutor", 9, "It does wait, and T1 is waiting for T2's lock at the same time. Neither can continue, so Oracle kills one transaction with ORA-00060.", { endorsed: true })],
  },
  {
    id: 9317, unit: 2, title: "Lab 11 released early?", daysAgo: 0.6, role: "student", by: "Arjun Mehta", category: "Labs", subcategory: "Lab 11",
    body: "Lab 11 shows on Moodle already but the files are missing.",
  },

  // ---------------------------------------------------------------- MAT1830
  {
    id: 9401, unit: 3, title: "Welcome to MAT1830", daysAgo: 74, role: "admin", type: "announcement", category: "General", pinned: true, votes: 20,
    body: "Welcome! Problem sets are released every Monday and due the following Monday at 23:55. Write your solutions in full sentences: a correct answer without reasons gets few marks.",
  },
  {
    id: 9402, unit: 3, title: "Problem set 1 Q2: do we need truth tables?", daysAgo: 62, role: "student", by: "anon", category: "Problem sets", subcategory: "Problem set 1",
    body: "Q2 asks to show two statements are equivalent. Is a truth table enough?",
    posts: [a("tutor", 3, "Yes, for propositional logic a truth table is a full proof.", { endorsed: true })],
  },
  {
    id: 9403, unit: 3, title: "Proof by contradiction vs contrapositive", daysAgo: 55, role: "student", by: "Zara Ahmed", category: "Lectures", votes: 8,
    body: "What's the difference? Both start by assuming the conclusion is false.",
    posts: [a("tutor2", 6, "Contrapositive: assume not Q and prove not P directly. Contradiction: assume P and not Q together and reach something impossible. A contrapositive proof is often cleaner when it works.", { endorsed: true, votes: 5 })],
  },
  {
    id: 9404, unit: 3, title: "Mid-semester test details", daysAgo: 40, role: "admin", type: "announcement", category: "Exams", subcategory: "Mid-semester test", pinned: true,
    body: "In your week 6 tutorial, 50 minutes, closed book. Covers logic, sets, functions and induction.",
    posts: [c("anon", 4, "Can I swap to another tutorial time?"), c("admin", 6, "Only with special consideration. Fill in the form and we'll place you.")],
  },
  {
    id: 9405, unit: 3, title: "Mid-sem: proving the converse by mistake", daysAgo: 19, role: "student", by: "anon", category: "Exams", subcategory: "Mid-semester test",
    body: "In Q3 I proved the converse. Is there any partial credit?",
    posts: [a("admin", 5, "Partial marks for the correct setup only. A common slip; practise writing the statement out before you start the proof.", { endorsed: true })],
  },
  {
    id: 9406, unit: 3, title: "Pigeonhole: how to choose the boxes", daysAgo: 30, role: "student", by: "Ivy Chen", category: "Lectures",
    body: "I understand the principle but never know what the pigeonholes should be.",
    posts: [a("tutor", 4, "Start from what you want to show must collide, e.g. same remainder mod n. The possible values of that thing are your boxes.", { endorsed: true, votes: 3 }), c("Ivy Chen", 6, "That framing helps a lot.")],
  },
  {
    id: 9407, unit: 3, title: "Problem set 5 marking seems harsh", daysAgo: 23, role: "student", by: "anon", category: "Problem sets", subcategory: "Problem set 5", votes: 4,
    body: "I lost a mark for not stating the domain of the function.",
    posts: [a("admin", 10, "The question asks for a function from ℤ to ℕ; stating the domain is part of the definition. The mark stands.", { endorsed: true })],
  },
  { id: 9031, unit: 3, title: "Problem set 8 Q4: induction base case", daysAgo: 2, role: "student", by: "Lucas Martin", category: "Problem sets", subcategory: "Problem set 8", body: "Do we need n = 0 and n = 1 as base cases?", answeredAgo: 1.5,
    posts: [a("tutor", 12, "Your step uses P(k-1) and P(k), so yes: you need two base cases, n = 0 and n = 1.", { endorsed: true, votes: 2 })],
  },
  { id: 9032, unit: 3, title: "Consultation hours this week", daysAgo: 5, role: "tutor", type: "announcement", category: "General", body: "Extra consultations Thursday 2–4pm in the Woodside building." },
  { id: 9033, unit: 3, title: "Final exam format", daysAgo: 7, role: "admin", type: "announcement", category: "Exams", body: "Two hours, closed book, in person. Six questions; answer all.", pinned: true, votes: 15,
    posts: [c("anon", 3, "Is there a formula sheet?"), c("admin", 5, "No formula sheet. Everything you need is in the questions."), c("Noah Kim", 8, "Will recurrences be on it?"), c("admin", 10, "Yes, all topics from weeks 1–12.")],
  },
  { id: 9034, unit: 3, title: "Recurrence relations: characteristic equation with repeated roots", daysAgo: 1, role: "student", by: "Aisha Bello", category: "Lectures", body: "How do we handle a double root in the week 9 examples?",
    posts: [a("Ethan Brooks", 4, "I think you multiply the second term by n? Like (A + Bn)r^n."), c("Aisha Bello", 6, "That matches the example, thanks. Would be good to have a tutor confirm.")],
  },
  {
    id: 9408, unit: 3, title: "Problem set 8 extension", daysAgo: 1.4, role: "student", by: "anon", category: "Problem sets", subcategory: "Problem set 8",
    body: "I applied for a short extension on PS8 yesterday. When will I hear back?",
    posts: [a("tutor2", 9, "Short extensions are approved automatically within a day. Check your email.", { endorsed: true })],
  },
  {
    id: 9409, unit: 3, title: "Strong induction: when to use it?", daysAgo: 9, role: "student", by: "Hana Sato", category: "Lectures", votes: 6,
    body: "How do I know when normal induction isn't enough?",
    posts: [a("tutor", 5, "When the step for k+1 needs a case earlier than k, e.g. factoring into smaller numbers. And always state the strong hypothesis in full: for all j ≤ k, P(j).", { endorsed: true, votes: 4 })],
  },
  {
    id: 9410, unit: 3, title: "Graph theory: Euler path vs Hamilton path", daysAgo: 4, role: "student", by: "Omar Farouk", category: "Lectures",
    body: "Is there an easy test for Hamilton paths like there is for Euler paths?",
    posts: [a("tutor2", 7, "No. Euler has a degree test; Hamilton is NP-complete in general. You'll only be asked about small graphs.", { endorsed: true })],
  },
  {
    id: 9411, unit: 3, title: "Past exam 2025 Q5(b) solution", daysAgo: 3, role: "student", by: "anon", category: "Exams",
    body: "The solution says the answer is C(12,4) but I get C(11,3). Who's right?",
    posts: [a("Grace O'Neill", 5, "I think it's stars and bars with at least one in each box, which gives C(11,3)."), c("tutor", 20, "Grace is right. The solution has been corrected.", { votes: 3 })],
  },
  {
    id: 9412, unit: 3, title: "Problem set 9 Q2 hint?", daysAgo: 0.5, role: "student", by: "Jack Turner", category: "Problem sets", subcategory: "Problem set 9",
    body: "I'm stuck on Q2, the bijection between subsets and binary strings.",
  },
];
