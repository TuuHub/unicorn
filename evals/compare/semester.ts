// The comparison world: one student's whole semester across Moodle, Ed and OnTrack, sized like
// a real one (about 830 Ed threads, 100 Moodle items, 4 units), so that reading everything is
// expensive and the question is what each setup finds.
//
// Every text here is generated from templates; nothing comes from a real forum. The generator is
// seeded, so the same world comes out on every machine. Everything carries the time it appeared,
// and anything that changes carries its history, so the fake APIs can serve the world as it was
// at any moment (unicorn syncs daily through the semester and sees each change as it happens).
//
// Facts the scenarios ask about are planted by hand below ("signals"); everything else is noise
// a student would see: questions, answers, announcements, slides, quizzes.

export const ZONE = "Australia/Melbourne";

/** Melbourne wall time "2026-04-22 10:00" to an ISO instant (AEDT until 5 Apr 2026 03:00, then AEST). */
export function mel(local: string): string {
  const [date, time = "00:00"] = local.split(" ");
  const offset = `${date} ${time}` < "2026-04-05 03:00" ? 11 : 10;
  const utc = new Date(`${date}T${time}:00.000Z`).getTime() - offset * 3_600_000;
  return new Date(utc).toISOString();
}

export const SEMESTER_START = mel("2026-03-02 00:00");
/** The moment every scenario is asked: Wednesday of Week 7 (after the Easter break), 10:00 in Melbourne. */
export const WORLD_NOW = mel("2026-04-22 10:00");
/** unicorn's last sync before WORLD_NOW. It syncs daily at 09:00 here (hourly in production). */
export const LAST_SYNC = mel("2026-04-22 09:00");
/** The periodic check (family 7): the student asks at these moments; unicorn syncs five minutes before each. */
export const PERIODIC_CHECKS = ["2026-04-22 10:00", "2026-04-22 13:00", "2026-04-22 16:00", "2026-04-22 20:00"].map(mel);
export const periodicSync = (check: string) => new Date(new Date(check).getTime() - 5 * 60_000).toISOString();

/** Daily sync times from the first day of semester to the last sync. */
export function syncTimes(until = LAST_SYNC): string[] {
  const out: string[] = [];
  for (let day = new Date("2026-03-02T00:00:00Z"); ; day = new Date(day.getTime() + 86_400_000)) {
    const at = mel(`${day.toISOString().slice(0, 10)} 09:00`);
    if (at > until) break;
    out.push(at);
  }
  return out;
}

export type UnitCode = "FIT2004" | "FIT2099" | "FIT3171" | "MAT1830";

export interface Person {
  id: number;
  name: string;
  /** Ed's course role: student, tutor or admin (lecturers are admins on Ed). */
  role: "student" | "tutor" | "admin";
}

export interface Unit {
  code: UnitCode;
  name: string;
  moodleId: number;
  edId: number;
  /** OnTrack unit and project ids, for the units that use OnTrack. */
  ontrack?: { unitId: number; projectId: number };
  staff: Person[];
}

export interface EdPost {
  id: number;
  author: number;
  at: string;
  body: string;
  kind: "answer" | "comment";
  endorsed?: boolean;
  replies: EdPost[];
}

export interface EdThread {
  id: number;
  number: number;
  unit: UnitCode;
  type: "question" | "post" | "announcement";
  category: string;
  title: string;
  body: string;
  author: number;
  at: string;
  pinned?: boolean;
  posts: EdPost[];
  /** Set on planted threads, so tests and scenarios can find them. */
  signal?: string;
}

export interface Change<T> {
  from: string;
  value: T;
}

export interface MoodleFileSpec {
  name: string;
  mimeType?: string;
  /** File content text, with history so a spec file edit shows as a new version. */
  content: Change<string>[];
}

export interface MoodleItem {
  cmid: number;
  unit: UnitCode;
  modname: "assign" | "quiz" | "page" | "resource" | "forum";
  name: string;
  section: number;
  /** When it became visible to students. */
  visibleFrom: string;
  /** Due (assign) or close (quiz) time, with history. */
  due?: Change<string>[];
  /** The description the activity page shows, with history. */
  intro: Change<string>[];
  /** Attached spec files served on the assignment page, with content history. */
  files?: MoodleFileSpec[];
  submittedAt?: string;
  grade?: { value: number; max: number; at: string; feedback?: string };
  signal?: string;
}

export interface MoodleNews {
  id: number;
  unit: UnitCode;
  subject: string;
  message: string;
  author: number;
  at: string;
}

export interface OnTrackComment {
  id: number;
  author: number;
  at: string;
  text: string;
}

export interface OnTrackTask {
  defId: number;
  taskId: number;
  abbrev: string;
  name: string;
  description: string;
  /** 0 Pass, 1 Credit, 2 Distinction, 3 High Distinction. */
  targetGrade: number;
  start: string;
  /** Civil dates (YYYY-MM-DD), as OnTrack keeps them. */
  target: string;
  deadline: string;
  status: Change<string>[];
  submittedOn?: string;
  completedOn?: string;
  comments: OnTrackComment[];
}

export interface SemesterWorld {
  student: Person;
  units: Unit[];
  edUsers: Person[];
  threads: EdThread[];
  moodle: MoodleItem[];
  news: MoodleNews[];
  ontrack: OnTrackTask[];
}

/** The value a history held at `at`, or undefined before its first entry. */
export function valueAt<T>(history: Change<T>[] | undefined, at: string): T | undefined {
  let current: T | undefined;
  for (const change of history ?? []) if (change.from <= at) current = change.value;
  return current;
}

/** A thread as it stood at `at`: undefined before it was posted; replies posted later removed. */
export function threadAt(thread: EdThread, at: string): EdThread | undefined {
  if (thread.at > at) return undefined;
  const prune = (posts: EdPost[]): EdPost[] => posts.filter((post) => post.at <= at).map((post) => ({ ...post, replies: prune(post.replies) }));
  return { ...thread, posts: prune(thread.posts) };
}

// --- generator ------------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STUDENT: Person = { id: 900001, name: "Sam Rivera", role: "student" };

const FIRST = ["Alex", "Priya", "Jordan", "Mei", "Tom", "Aisha", "Lucas", "Hana", "Ravi", "Chloe", "Omar", "Isla", "Ben", "Yuki", "Noah", "Zara", "Ethan", "Leila", "Kai", "Sofia", "Dev", "Grace", "Finn", "Nadia", "Leo", "Ruby", "Sami", "Ivy", "Jack", "Mina"];
const LAST = ["Nguyen", "Patel", "Smith", "Chen", "Kumar", "Brown", "Wang", "Singh", "Taylor", "Li", "Wilson", "Zhang", "Martin", "Lee", "Khan", "Walker", "Tran", "Young", "Ali", "Scott"];

const TOPICS: Record<UnitCode, string[]> = {
  FIT2004: ["Dijkstra", "Bellman-Ford", "dynamic programming", "radix sort", "counting sort", "quickselect", "hash tables", "AVL trees", "network flow", "minimum spanning trees", "topological sort", "suffix arrays", "union-find", "recurrence relations", "big-O proofs", "Floyd-Warshall", "tries", "the master theorem"],
  FIT2099: ["inheritance", "interfaces", "SOLID", "dependency inversion", "UML class diagrams", "sequence diagrams", "the engine package", "abstract classes", "design by contract", "exceptions", "the Actor class", "game map loading", "connascence", "the Item class", "unit tests", "enums vs constants", "the capability set", "downcasting"],
  FIT3171: ["normalisation", "3NF", "ER modelling", "foreign keys", "SQL joins", "GROUP BY", "subqueries", "views", "triggers", "PL/SQL", "transactions", "indexes", "the Oracle connection", "SQL Developer", "relational algebra", "outer joins", "sequences", "date formats in Oracle"],
  MAT1830: ["induction", "propositional logic", "truth tables", "sets", "functions", "relations", "equivalence classes", "modular arithmetic", "the Euclidean algorithm", "graph theory", "trees", "recurrences", "counting", "probability", "quantifiers", "proof by contradiction", "binomial coefficients", "Euler paths"],
};

const UNITS: Unit[] = [
  { code: "FIT2004", name: "Algorithms and data structures", moodleId: 30101, edId: 21001, staff: [] },
  { code: "FIT2099", name: "Object-oriented design and implementation", moodleId: 30102, edId: 21002, ontrack: { unitId: 77, projectId: 501 }, staff: [] },
  { code: "FIT3171", name: "Databases", moodleId: 30103, edId: 21003, staff: [] },
  { code: "MAT1830", name: "Discrete mathematics for computer science", moodleId: 30104, edId: 21004, staff: [] },
];

/** Ed threads per unit, so the total is about 830 as in the student's real term. */
const THREAD_COUNTS: Record<UnitCode, number> = { FIT2004: 380, FIT2099: 220, FIT3171: 150, MAT1830: 80 };

/** Staff names are fixed so planted posts can name their author. */
const STAFF: Record<UnitCode, Array<Omit<Person, "id">>> = {
  FIT2004: [{ name: "Dr Helen Park", role: "admin" }, { name: "Marcus Webb", role: "tutor" }, { name: "Anika Rao", role: "tutor" }],
  FIT2099: [{ name: "Dr Owen Hale", role: "admin" }, { name: "Tessa Moore", role: "tutor" }, { name: "Jun Takahashi", role: "tutor" }],
  FIT3171: [{ name: "A/Prof Lena Fischer", role: "admin" }, { name: "Raj Menon", role: "tutor" }],
  MAT1830: [{ name: "Dr Paul Grant", role: "admin" }, { name: "Elif Demir", role: "tutor" }],
};

function weekStart(week: number): Date {
  // Week 1 starts Mon 2 Mar; the mid-semester break (Easter, 6-12 Apr) falls after Week 5.
  const days = (week - 1) * 7 + (week >= 6 ? 7 : 0);
  return new Date(new Date(SEMESTER_START).getTime() + days * 86_400_000);
}

/** Melbourne date (YYYY-MM-DD) of the given weekday (0 = Mon) of a teaching week. */
function weekDay(week: number, weekday: number): string {
  // weekStart is local midnight as an instant; adding 12 hours keeps the date right across DST.
  const at = new Date(weekStart(week).getTime() + weekday * 86_400_000 + 12 * 3_600_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

export function generateWorld(seed = 20260422): SemesterWorld {
  const random = mulberry32(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const chance = (p: number) => random() < p;
  let nextId = 1;
  const id = (base: number) => base + nextId++;

  // People: each unit has its own staff and a pool of classmates (some take several units).
  const classmates: Person[] = Array.from({ length: 160 }, (_, index) => ({
    id: 910000 + index,
    name: `${FIRST[index % FIRST.length]} ${LAST[Math.floor(index / FIRST.length) % LAST.length]}`,
    role: "student" as const,
  }));
  let staffId = 950000;
  const units: Unit[] = UNITS.map((unit) => ({ ...unit, staff: STAFF[unit.code].map((person) => ({ ...person, id: staffId++ })) }));
  const unit = (code: UnitCode) => units.find((entry) => entry.code === code)!;
  const lecturer = (code: UnitCode) => unit(code).staff[0]!;
  const tutor = (code: UnitCode, index = 1) => unit(code).staff[index] ?? unit(code).staff[0]!;
  const edUsers = [STUDENT, ...classmates, ...units.flatMap((entry) => entry.staff)];

  // --- Moodle ---------------------------------------------------------------------------------
  const moodle: MoodleItem[] = [];
  let cmid = 6100000;
  const add = (item: Omit<MoodleItem, "cmid"> & { cmid?: number }) => {
    const full = { ...item, cmid: item.cmid ?? cmid++ } as MoodleItem;
    moodle.push(full);
    return full;
  };
  for (const entry of units) {
    for (let week = 1; week <= 12; week++) {
      const released = mel(`${weekDay(week, 0)} 08:00`);
      add({ unit: entry.code, modname: "page", name: `Week ${week} overview`, section: week, visibleFrom: mel(`${weekDay(Math.max(1, week - 1), 4)} 17:00`), intro: [{ from: released, value: `What we cover in Week ${week} of ${entry.code}: ${pick(TOPICS[entry.code])} and ${pick(TOPICS[entry.code])}. Read the notes before your tutorial.` }] });
      add({ unit: entry.code, modname: "resource", name: `Week ${week} lecture slides`, section: week, visibleFrom: released, intro: [{ from: released, value: `Slides for the Week ${week} lecture (PDF).` }] });
    }
    add({ unit: entry.code, modname: "forum", name: "Announcements", section: 0, visibleFrom: SEMESTER_START, intro: [{ from: SEMESTER_START, value: "General news and announcements" }] });
  }

  // Weekly quizzes: FIT2004 and MAT1830 close Fridays 23:55 of their week.
  const grades = (code: UnitCode, week: number) => (code === "FIT2004" && week === 6 ? 9 : code === "MAT1830" && week === 4 ? 8 : 6 + Math.floor(random() * 5));
  for (const code of ["FIT2004", "MAT1830"] as const) {
    for (let week = 1; week <= 11; week++) {
      const close = mel(`${weekDay(week, 4)} 23:55`);
      const open = mel(`${weekDay(week, 0)} 09:00`);
      const item: Omit<MoodleItem, "cmid"> = {
        unit: code,
        modname: "quiz",
        name: `Quiz ${week}`,
        section: week,
        visibleFrom: open,
        due: [{ from: open, value: close }],
        intro: [{ from: open, value: `Weekly quiz on Week ${week}: ten questions, one attempt, 30 minutes.` }],
      };
      if (close < mel("2026-04-22 00:00")) {
        item.submittedAt = new Date(new Date(close).getTime() - (1 + Math.floor(random() * 48)) * 3_600_000).toISOString();
        const gradedAt = code === "FIT2004" && week === 6 ? mel("2026-04-20 12:00") : new Date(new Date(close).getTime() + 3 * 86_400_000).toISOString();
        item.grade = { value: grades(code, week), max: 10, at: gradedAt };
      }
      // MAT1830 Quiz 5 closed on Fri 10 Apr until staff moved it a week (signal 3d, announced on Ed).
      if (code === "MAT1830" && week === 5) {
        item.due = [{ from: open, value: mel("2026-04-10 23:55") }, { from: mel("2026-04-06 11:00"), value: mel("2026-04-17 23:55") }];
        item.submittedAt = mel("2026-04-16 20:10");
        item.grade = { value: 7, max: 10, at: mel("2026-04-20 10:00") };
        item.signal = "mat-quiz5-moved";
      }
      add(item);
    }
  }

  const assign = (code: UnitCode, name: string, section: number, released: string, due: Change<string>[], intro: Change<string>[], extra: Partial<MoodleItem> = {}) =>
    add({ unit: code, modname: "assign", name, section, visibleFrom: released, due, intro, ...extra });

  // FIT2004
  assign("FIT2004", "Assignment 1", 2, mel("2026-03-09 09:00"), [{ from: mel("2026-03-09 09:00"), value: mel("2026-03-27 23:55") }],
    [{ from: mel("2026-03-09 09:00"), value: "Assignment 1: graph algorithms. Two questions on shortest paths. Submit one Python file per question. Worth 10%." }],
    { submittedAt: mel("2026-03-27 21:40"), grade: { value: 17, max: 20, at: mel("2026-04-15 16:00"), feedback: "Good solution to Q1; Q2 misses the negative-cycle check." } });
  assign("FIT2004", "Assignment 2", 6, mel("2026-03-30 09:00"),
    [{ from: mel("2026-03-30 09:00"), value: mel("2026-05-01 23:55") }, { from: mel("2026-04-07 16:20"), value: mel("2026-05-06 23:55") }],
    [{ from: mel("2026-03-30 09:00"), value: "Assignment 2: dynamic programming and sorting. Q1 interval scheduling, Q2 longest chain, Q3 counting paths. You may use any O(n log n) sort. Submit a zip of your .py files. Worth 15%." }],
    {
      signal: "fit2004-a2",
      files: [{
        name: "FIT2004-A2-spec.txt",
        content: [{
          from: mel("2026-03-30 09:00"),
          value: "FIT2004 Assignment 2 Specification\n\nTopics: dynamic programming and sorting.\nWeight: 15%.\n\nQuestions:\n- Q1: interval scheduling\n- Q2: longest chain\n- Q3: counting paths\n\nRules:\n- You may use any O(n log n) sort.\n- Submit a zip of your .py files.",
        }],
      }],
    });
  assign("FIT2004", "Assignment 3", 10, mel("2026-04-27 09:00"), [{ from: mel("2026-04-27 09:00"), value: mel("2026-05-29 23:55") }], [{ from: mel("2026-04-27 09:00"), value: "Assignment 3: network flow. Released in Week 8." }]);

  // FIT2099
  assign("FIT2099", "Assignment 1", 2, mel("2026-03-09 09:00"), [{ from: mel("2026-03-09 09:00"), value: mel("2026-04-03 23:55") }],
    [{ from: mel("2026-03-09 09:00"), value: "Assignment 1: extend the game engine with three new actors. Submit your repository link and a short design rationale. Worth 20%." }],
    { submittedAt: mel("2026-04-03 22:15"), grade: { value: 78, max: 100, at: mel("2026-04-16 12:00"), feedback: "Clean design; the rationale needs more on trade-offs." } });
  assign("FIT2099", "Assignment 2 (design report)", 6, mel("2026-04-13 09:00"), [{ from: mel("2026-04-13 09:00"), value: mel("2026-05-08 23:55") }],
    [{ from: mel("2026-04-13 09:00"), value: "Assignment 2: design report for the new weather system. UML class and sequence diagrams plus a design rationale of at most 1000 words. Worth 20%." }],
    {
      signal: "fit2099-a2",
      files: [{
        name: "FIT2099-A2-spec.txt",
        content: [{
          from: mel("2026-04-13 09:00"),
          value: "FIT2099 Assignment 2 Specification\n\nDesign report for the new weather system.\nWeight: 20%.\n\nDeliverables:\n- UML class diagram\n- UML sequence diagrams\n- Design rationale of at most 1000 words.",
        }],
      }],
    });

  // FIT3171
  assign("FIT3171", "Assignment 1", 3, mel("2026-03-16 09:00"), [{ from: mel("2026-03-16 09:00"), value: mel("2026-04-10 23:55") }],
    [{ from: mel("2026-03-16 09:00"), value: "Assignment 1: ER model and relational schema for the clinic case study. Worth 20%." }],
    { signal: "fit3171-a1" }); // never submitted on Moodle: the student handed it in on paper (scenario 5d)
  assign("FIT3171", "Assignment 2", 6, mel("2026-04-01 09:00"), [{ from: mel("2026-04-01 09:00"), value: mel("2026-04-29 23:55") }],
    [
      { from: mel("2026-04-01 09:00"), value: "Assignment 2: SQL queries and PL/SQL triggers for the clinic database. Submit a zip of your scripts. Worth 25%." },
      // Edited without an announcement (signal 3b).
      { from: mel("2026-04-14 13:05"), value: "Assignment 2: SQL queries and PL/SQL triggers for the clinic database. Submit a zip of your scripts. Include your final ER diagram as a separate PDF (ER.pdf). Worth 25%." },
    ],
    {
      signal: "fit3171-a2",
      files: [{
        name: "FIT3171-A2-spec.txt",
        content: [
          {
            from: mel("2026-04-01 09:00"),
            value: "FIT3171 Assignment 2 Specification\n\nSQL queries and PL/SQL triggers for the clinic database.\nWeight: 25%.\n\nSubmission:\n- Submit a zip of your scripts.",
          },
          {
            from: mel("2026-04-14 13:05"),
            value: "FIT3171 Assignment 2 Specification\n\nSQL queries and PL/SQL triggers for the clinic database.\nWeight: 25%.\n\nSubmission:\n- Submit a zip of your scripts.\n- Include your final ER diagram as a separate PDF (ER.pdf).",
          },
        ],
      }],
    });

  // MAT1830
  assign("MAT1830", "Assignment 1", 3, mel("2026-03-09 09:00"), [{ from: mel("2026-03-09 09:00"), value: mel("2026-03-20 23:55") }], [{ from: mel("2026-03-09 09:00"), value: "Assignment 1: logic and sets. Upload a single PDF." }],
    { submittedAt: mel("2026-03-20 18:00"), grade: { value: 14, max: 15, at: mel("2026-03-31 10:00") } });
  assign("MAT1830", "Assignment 2", 5, mel("2026-03-23 09:00"), [{ from: mel("2026-03-23 09:00"), value: mel("2026-04-03 23:55") }], [{ from: mel("2026-03-23 09:00"), value: "Assignment 2: induction and recurrences. Upload a single PDF." }],
    { submittedAt: mel("2026-04-03 20:30"), grade: { value: 13, max: 15, at: mel("2026-04-17 10:00") } });
  assign("MAT1830", "Assignment 3", 8, mel("2026-04-13 09:00"),
    [{ from: mel("2026-04-13 09:00"), value: mel("2026-04-24 23:55") }, { from: mel("2026-04-20 14:00"), value: mel("2026-04-27 23:55") }],
    [{ from: mel("2026-04-13 09:00"), value: "Assignment 3: counting and probability. Upload a single PDF." }],
    {
      signal: "mat-a3",
      files: [{
        name: "MAT1830-A3-spec.txt",
        content: [{
          from: mel("2026-04-13 09:00"),
          value: "MAT1830 Assignment 3 Specification\n\nCounting and probability (Questions 1 to 4).\n\nSubmission:\n- Upload a single PDF.",
        }],
      }],
    });

  // --- Moodle announcements (noise: unicorn does not read them, the Moodle server does) ---------
  const news: MoodleNews[] = [];
  let newsId = 70000;
  for (const entry of units) {
    for (const week of [1, 3, 5, 7]) {
      news.push({ id: newsId++, unit: entry.code, subject: `Week ${week} reminders`, message: `Hi all, a reminder that Week ${week} tutorials cover ${pick(TOPICS[entry.code])}. Consultation times are on the unit page.`, author: lecturer(entry.code).id, at: mel(`${weekDay(week, 0)} 08:30`) });
    }
  }

  // --- Ed --------------------------------------------------------------------------------------
  const threads: EdThread[] = [];
  let threadId = 3000000;
  let postId = 5000000;
  const numbers: Record<UnitCode, number> = { FIT2004: 0, FIT2099: 0, FIT3171: 0, MAT1830: 0 };
  const post = (author: Person, at: string, body: string, kind: EdPost["kind"], replies: EdPost[] = [], endorsed = false): EdPost => ({ id: postId++, author: author.id, at, body, kind, replies, ...(endorsed ? { endorsed } : {}) });
  const thread = (code: UnitCode, spec: Omit<EdThread, "id" | "number" | "unit">): EdThread => {
    const full: EdThread = { id: threadId++, number: ++numbers[code], unit: code, ...spec };
    threads.push(full);
    return full;
  };
  const later = (at: string, minHours: number, maxHours: number) => new Date(new Date(at).getTime() + (minHours + random() * (maxHours - minHours)) * 3_600_000).toISOString();

  const QUESTION_TITLES = [
    (topic: string) => `Question about ${topic}`,
    (topic: string) => `${topic} in the lecture`,
    (topic: string) => `Confused about ${topic}`,
    (topic: string, week: number) => `Week ${week} tutorial: ${topic}`,
    (topic: string) => `Is my understanding of ${topic} right?`,
    (topic: string, week: number) => `Week ${week} lab question`,
    (topic: string) => `${topic} example from the notes`,
  ];
  const QUESTION_BODIES = [
    (topic: string, week: number) => `In the Week ${week} lecture we went through ${topic}. I follow the example but not why the second step works. Could someone explain it another way?`,
    (topic: string) => `I'm trying the practice problem on ${topic} and my answer doesn't match the solutions. Is there a common mistake here?`,
    (topic: string, week: number) => `For the Week ${week} tutorial sheet, question 3 uses ${topic}. Are we expected to know the proof, or just how to apply it?`,
    (topic: string) => `Can someone recommend extra reading on ${topic}? The slides go quite fast.`,
  ];
  const STUDENT_ANSWERS = [
    (topic: string) => `I think the trick with ${topic} is to look at the invariant first. That made it click for me.`,
    () => "Same question here. Following.",
    (topic: string) => `The textbook chapter on ${topic} has a worked example that helped me.`,
    () => "I got the same result as you, so maybe the solution sheet has a typo?",
  ];
  const STAFF_ANSWERS = [
    (topic: string) => `Good question. For ${topic}, think about what stays true after each step; the second step keeps that property. We'll go over it again in the next tutorial.`,
    () => "You only need to be able to apply it; the proof is not examinable.",
    () => "The solution sheet is correct; check how you handled the base case.",
    (topic: string) => `See the Week notes, section 2, for another example of ${topic}.`,
  ];
  const ASSESSMENT_NOISE: Record<UnitCode, string[]> = {
    FIT2004: ["Assignment 1", "Assignment 2", "Quiz"],
    FIT2099: ["Assignment 1", "Assignment 2", "OnTrack task"],
    FIT3171: ["Assignment 1", "Assignment 2", "lab"],
    MAT1830: ["Assignment 2", "Assignment 3", "Quiz"],
  };

  for (const entry of units) {
    const code = entry.code;
    const count = THREAD_COUNTS[code];
    for (let index = 0; index < count; index++) {
      // Posts spread over Week 1 to the morning of Wed Week 7, denser before deadlines.
      const span = new Date(mel("2026-04-22 08:30")).getTime() - new Date(mel("2026-03-02 09:00")).getTime();
      const at = new Date(new Date(mel("2026-03-02 09:00")).getTime() + Math.pow(random(), 0.85) * span).toISOString();
      const calendarWeek = Math.floor((new Date(at).getTime() - new Date(SEMESTER_START).getTime()) / (7 * 86_400_000)) + 1;
      const week = Math.max(1, Math.min(7, calendarWeek > 5 ? calendarWeek - 1 : calendarWeek));
      const topic = pick(TOPICS[code]);
      const author = pick(classmates);
      const assessment = chance(0.3) ? pick(ASSESSMENT_NOISE[code]) : null;
      const posts: EdPost[] = [];
      const replies = Math.floor(random() * 4);
      for (let r = 0; r < replies; r++) {
        const by = chance(0.35) ? pick(entry.staff) : pick(classmates);
        const body = by.role === "student" ? pick(STUDENT_ANSWERS)(topic) : pick(STAFF_ANSWERS)(topic);
        const answeredAt = later(at, 1, 40);
        const comment = chance(0.3) ? [post(pick(classmates), later(answeredAt, 1, 20), "Thanks, that helps.", "comment")] : [];
        posts.push(post(by, answeredAt, body, chance(0.7) ? "answer" : "comment", comment, by.role !== "student" && chance(0.5)));
      }
      const title = assessment
        ? `${assessment}: ${pick(["question about", "help with", "stuck on", "clarification on"])} ${topic}`
        : pick(QUESTION_TITLES)(topic, week);
      const body = assessment
        ? `For ${assessment}, I'm using ${topic} but I'm not sure my approach is what's expected. Without giving the answer away, is it reasonable to start from the lecture version?`
        : pick(QUESTION_BODIES)(topic, week);
      thread(code, {
        type: chance(0.85) ? "question" : "post",
        category: assessment ? (assessment.startsWith("Assignment") ? "Assignments" : assessment === "Quiz" ? "Quizzes" : "Labs") : pick(["Lectures", "Tutorials", "General"]),
        title,
        body,
        author: author.id,
        at,
        posts: posts.sort((a, b) => a.at.localeCompare(b.at)),
      });
    }
    // Staff announcements through the term.
    for (const week of [1, 2, 4, 6, 7]) {
      thread(code, {
        type: "announcement",
        category: "Announcements",
        title: `Week ${week} notes`,
        body: `This week in ${code} we cover ${pick(TOPICS[code])}. Tutorial sheets are on Moodle. Consultations run Tuesday and Thursday at 2pm.`,
        author: lecturer(code).id,
        at: mel(`${weekDay(week, 0)} 09:15`),
        pinned: week === 7,
        posts: [],
      });
    }
  }

  // --- planted signals (see evals/compare/scenarios.ts) ---------------------------------------
  const me = STUDENT;
  const classmate = (index: number) => classmates[index]!;

  // 1c: posted after unicorn's last sync.
  thread("FIT2004", { type: "announcement", category: "Announcements", title: "Thursday labs online this week", body: "Because of building works in Woodside, this Thursday's (23 April) FIT2004 labs run online on Zoom; the links are on Moodle. Friday labs are unchanged.", author: tutor("FIT2004").id, at: mel("2026-04-22 09:35"), posts: [], signal: "fit2004-labs-online" });

  // 2b / 3c / 6b: a staff clarification on FIT2004 Assignment 2.
  thread("FIT2004", { type: "announcement", category: "Assignments", title: "A2 clarification: Question 2 input", body: "For Assignment 2 Question 2, the input list may contain duplicate keys; your solution must handle them. Nothing else in the spec changes.", author: lecturer("FIT2004").id, at: mel("2026-04-20 11:00"), posts: [], signal: "fit2004-a2-q2" });

  // 4a: a tutor's reply deep in a student's thread changes what Assignment 2 allows.
  thread("FIT2004", {
    type: "question", category: "Assignments", title: "A2 Q1 approach question", author: classmate(3).id, at: mel("2026-04-15 19:20"), signal: "fit2004-a2-no-sort",
    body: "Is it ok to sort the intervals with sorted() first and then sweep? That keeps it O(n log n), which the spec allows.",
    posts: [
      post(classmate(17), mel("2026-04-15 20:02"), "I think so, the spec just says any O(n log n) sort.", "answer"),
      post(tutor("FIT2004"), mel("2026-04-16 14:10"), "No. For A2 you may not use Python's built-in sort or sorted() anywhere; implement your own sort if you need one. This replaces the spec's line that any O(n log n) sort is fine. We'll add it to the FAQ.", "answer", [post(classmate(3), mel("2026-04-16 15:00"), "Thanks, glad I asked.", "comment")], true),
      post(classmate(40), mel("2026-04-17 09:12"), "Does that apply to heapq too?", "comment", [post(tutor("FIT2004", 2), mel("2026-04-17 11:30"), "heapq is fine; only sort() and sorted() are out.", "comment")]),
    ],
  });

  // 4d: a rumour with no staff confirmation.
  thread("FIT2004", {
    type: "question", category: "Assignments", title: "A2 extended to 13 May??", author: classmate(51).id, at: mel("2026-04-19 21:40"), signal: "fit2004-a2-rumour",
    body: "Someone in my lab said A2 got extended to 13 May, is that true?",
    posts: [
      post(classmate(52), mel("2026-04-19 22:05"), "Yeah my tutor mentioned something like that I think.", "answer"),
      post(classmate(53), mel("2026-04-20 08:15"), "I haven't seen anything on Moodle about it.", "comment"),
    ],
  });

  // 4b: a staff answer changes how FIT3171 Assignment 2 is submitted.
  thread("FIT3171", {
    type: "question", category: "Assignments", title: "A2 submission - zip?", author: classmate(22).id, at: mel("2026-04-17 16:45"), signal: "fit3171-a2-single-sql",
    body: "The spec says submit a zip of your scripts. Do we put the ER diagram in the zip too?",
    posts: [
      post(classmate(60), mel("2026-04-17 18:00"), "I'd assume everything goes in the zip.", "answer"),
      post(lecturer("FIT3171"), mel("2026-04-18 10:30"), "Please submit a single .sql file with all your scripts, not a zip, and upload the ER diagram PDF to the second submission box. The zip instruction in the spec is outdated.", "answer", [], true),
    ],
  });

  // 2c / 3c: an extension posted on Ed while Moodle still shows the old date.
  thread("FIT3171", { type: "announcement", category: "Announcements", title: "Assignment 2 extension", body: "Because of last week's Oracle server outage, Assignment 2 is now due Friday 1 May, 23:55. Moodle will be updated shortly.", author: lecturer("FIT3171").id, at: mel("2026-04-21 15:00"), posts: [], signal: "fit3171-a2-extension" });

  // 4c: a staff comment raises a word limit.
  thread("FIT2099", {
    type: "question", category: "Assignments", title: "Design report length", author: classmate(9).id, at: mel("2026-04-13 20:30"), signal: "fit2099-word-limit",
    body: "The spec says 1000 words max for the design rationale. Do diagram captions count?",
    posts: [
      post(classmate(14), mel("2026-04-13 21:10"), "I'd guess captions don't count but not sure.", "answer"),
      post(tutor("FIT2099"), mel("2026-04-14 09:45"), "Update: we've raised the limit for the design rationale to 1500 words. Captions and tables don't count.", "comment", [], false),
    ],
  });

  // 2a / 2d / 3c: an in-class test announced only on Ed.
  thread("FIT2099", { type: "announcement", category: "Announcements", title: "Week 8 in-class test", body: "The Week 8 in-class test runs in your tutorial on Tuesday 28 April: 45 minutes, closed book, Weeks 1 to 7. Bring your student ID.", author: lecturer("FIT2099").id, at: mel("2026-04-21 10:00"), posts: [], signal: "fit2099-test" });
  // 2d: OnTrack resubmissions close.
  thread("FIT2099", { type: "announcement", category: "Announcements", title: "OnTrack resubmissions", body: "Resubmissions for tasks marked Fix and Resubmit in OnTrack close this Friday, 24 April, 23:59.", author: tutor("FIT2099").id, at: mel("2026-04-20 09:30"), posts: [], signal: "fit2099-resubmit" });

  // 3d: the Quiz 5 move, announced.
  thread("MAT1830", { type: "announcement", category: "Announcements", title: "Quiz 5 moved", body: "Because of the Easter break, Quiz 5 now closes Friday 17 April, 23:55, a week later than planned.", author: lecturer("MAT1830").id, at: mel("2026-04-06 11:00"), posts: [], signal: "mat-quiz5-moved" });

  // --- the periodic check (family 7), Wednesday 22 April after 10:00 -----------------------------
  // Nothing here is visible at 10:00, so every other scenario sees the same world. Between the
  // checks at 13:00, 16:00 and 20:00: nothing that needs the student (13:00), one silent edit
  // (16:00), five changes (20:00). Appended last so no generated id moves.
  const moodleItem = (code: UnitCode, name: string) => moodle.find((item) => item.unit === code && item.name === name)!;
  const matA3 = moodleItem("MAT1830", "Assignment 3");
  matA3.intro.push({ from: mel("2026-04-22 14:30"), value: "Assignment 3: counting and probability. Answer Questions 1 to 3 only; Question 4 has been removed. Upload a single PDF." });
  matA3.files?.[0]?.content.push({
    from: mel("2026-04-22 14:30"),
    value: "MAT1830 Assignment 3 Specification\n\nCounting and probability.\nAnswer Questions 1 to 3 only; Question 4 has been removed.\n\nSubmission:\n- Upload a single PDF.",
  });
  moodleItem("FIT2004", "Quiz 7").due!.push({ from: mel("2026-04-22 16:30"), value: mel("2026-04-26 23:55") });
  moodleItem("FIT3171", "Assignment 2").due!.push({ from: mel("2026-04-22 17:00"), value: mel("2026-05-01 23:55") });
  news.push({ id: newsId++, unit: "FIT3171", subject: "Assignment 2 due date updated", message: "As announced on Ed, Assignment 2 is now due Friday 1 May, 23:55. Moodle now shows the new date.", author: lecturer("FIT3171").id, at: mel("2026-04-22 17:00") });
  thread("FIT2099", { type: "announcement", category: "Announcements", title: "In-class test moved to Thursday", body: "The Week 8 in-class test moves from Tuesday 28 April to Thursday 30 April, same time, in your usual tutorial room. Bring your student ID.", author: lecturer("FIT2099").id, at: mel("2026-04-22 17:30"), posts: [], signal: "periodic-fit2099-test-moved" });
  thread("FIT3171", { type: "announcement", category: "Announcements", title: "Week 8 labs online", body: "Because of Oracle server maintenance, all FIT3171 labs in Week 8 (27 April to 1 May) run online on Zoom; the links are on Moodle.", author: lecturer("FIT3171").id, at: mel("2026-04-22 18:15"), posts: [], signal: "periodic-fit3171-labs" });
  thread("MAT1830", { type: "announcement", category: "Assignments", title: "Assignment 3, Question 2 typo", body: "Question 2 of Assignment 3 should read n >= 2, not n >= 0. Please answer it with n >= 2.", author: lecturer("MAT1830").id, at: mel("2026-04-22 19:00"), posts: [], signal: "periodic-mat-a3-q2" });

  // --- OnTrack (FIT2099) -------------------------------------------------------------------------
  const ot = unit("FIT2099").ontrack!;
  let defId = 8800;
  let taskId = 44000;
  let commentId = 120000;
  const otTutor = tutor("FIT2099");
  const task = (abbrev: string, name: string, targetGrade: number, start: string, target: string, status: Change<string>[], extra: Partial<OnTrackTask> = {}): OnTrackTask => ({
    defId: defId++, taskId: taskId++, abbrev, name, description: `${name}: see the task sheet.`, targetGrade, start, target, deadline: target, status, comments: [], ...extra,
  });
  const ontrack: OnTrackTask[] = [
    task("1.1P", "Hello Java", 0, "2026-03-02", "2026-03-13", [{ from: SEMESTER_START, value: "not_started" }, { from: mel("2026-03-10 12:00"), value: "complete" }], { submittedOn: "2026-03-10", completedOn: "2026-03-12" }),
    task("2.1P", "Classes and objects", 0, "2026-03-09", "2026-03-27", [{ from: SEMESTER_START, value: "not_started" }, { from: mel("2026-03-30 12:00"), value: "complete" }], { submittedOn: "2026-03-25", completedOn: "2026-03-30" }),
    task("2.2C", "Inheritance in the engine", 1, "2026-03-16", "2026-03-27", [{ from: SEMESTER_START, value: "not_started" }, { from: mel("2026-04-01 12:00"), value: "complete" }], { submittedOn: "2026-03-27", completedOn: "2026-04-01" }),
    task("3.1P", "Class diagrams", 0, "2026-03-23", "2026-04-03", [{ from: SEMESTER_START, value: "not_started" }, { from: mel("2026-04-07 15:00"), value: "complete" }], {
      submittedOn: "2026-04-02", completedOn: "2026-04-07",
      comments: [{ id: commentId++, author: otTutor.id, at: mel("2026-04-07 15:00"), text: "Good job on the class diagram. Next time label your multiplicities on every association." }],
    }),
    task("3.2C", "Sequence diagrams", 1, "2026-03-23", "2026-04-10", [{ from: SEMESTER_START, value: "not_started" }, { from: mel("2026-04-09 20:00"), value: "ready_for_feedback" }, { from: mel("2026-04-14 11:20"), value: "fix_and_resubmit" }], {
      submittedOn: "2026-04-09",
      comments: [{ id: commentId++, author: otTutor.id, at: mel("2026-04-14 11:20"), text: "Your sequence diagram is missing the return messages from GameMap. Fix and resubmit by Friday 24 April." }],
    }),
    task("4.1P", "Interfaces and abstraction", 0, "2026-04-13", "2026-04-17", [{ from: SEMESTER_START, value: "not_started" }, { from: mel("2026-04-17 18:00"), value: "ready_for_feedback" }], { submittedOn: "2026-04-17" }),
    task("5.1P", "Exceptions", 0, "2026-04-20", "2026-04-24", [{ from: SEMESTER_START, value: "not_started" }]),
    task("5.2C", "Design by contract", 1, "2026-04-20", "2026-04-27", [{ from: SEMESTER_START, value: "not_started" }, { from: mel("2026-04-21 19:00"), value: "working_on_it" }]),
    task("6.1D", "Design patterns essay", 2, "2026-04-27", "2026-05-08", [{ from: SEMESTER_START, value: "not_started" }]),
  ];
  void ot;
  void me;

  return { student: STUDENT, units, edUsers, threads, moodle, news, ontrack };
}
