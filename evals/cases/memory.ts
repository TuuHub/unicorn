// Deterministic evaluation corpus for Memory v3 (ADR-0057).
//
// Modeled after LongMemEval (information extraction, temporal/old recall, knowledge updates,
// abstention) and MemoryAgentBench (retrieval precision, deduplication, conflict/staleness),
// tailored to unicorn's bilingual (EN + ZH) campus domain.

import type { MemoryStoreName } from "../../src/memory";

export const MEMORY_EVAL_NOW = new Date("2026-11-06T09:00:00.000Z");
export const DAY_MS = 86_400_000;

export function daysAgoIso(days: number, now: Date = MEMORY_EVAL_NOW): string {
  return new Date(now.getTime() - days * DAY_MS).toISOString();
}

export interface SeedMemoryEntry {
  key: string;
  store: MemoryStoreName;
  content: string;
  course?: string | null;
  /** Legacy agent rating (1-5). Seeded as a pin when 5, as migration 0025 maps stored rows. */
  importance?: number;
  expiresAt?: string | null;
  evidence?: string | null;
  daysAgo: number;
  /** If true, simulates an entry backfilled by migration 0019 (course column left NULL). */
  migratedFromV2?: boolean;
}

export const FOCUS_COURSES = ["FIT3171", "FIT2004"] as const;
export const TERM_COURSES = ["FIT2004", "FIT3171", "MAT1830", "FIT2086"] as const;

export const CORPUS_ENTRIES: SeedMemoryEntry[] = [
  // --- USER PROFILE (pinned) ---
  {
    key: "u_degree",
    store: "user",
    content: "Second-year Bachelor of IT at Monash Clayton, majoring in software development",
    importance: 5,
    daysAgo: 55,
  },
  {
    key: "u_style_en",
    store: "user",
    content: "Prefers short answers; reply in Chinese when chatting, English for anything submitted",
    importance: 4,
    daysAgo: 52,
  },
  {
    key: "u_style_zh",
    store: "user",
    content: "偏好中文简短回答，直接给结论不要寒暄",
    importance: 4,
    daysAgo: 50,
  },
  {
    key: "u_work",
    store: "user",
    content: "Works part-time Tuesday and Thursday evenings (5pm-9pm); leave those free in plans",
    importance: 4,
    daysAgo: 48,
  },
  {
    key: "u_dss",
    store: "user",
    content: "Has DSS exam accommodation: extra 30 minutes and quiet room for all timed exams",
    importance: 5,
    daysAgo: 58,
  },

  // --- CORRECTIONS (pinned) ---
  {
    key: "c_2086_quiz",
    store: "corrections",
    content: "- [2026-09-10] FIT2086 weekly quizzes are hurdle-only practice; never list them as deadlines",
    importance: 5,
    daysAgo: 57,
  },
  {
    key: "c_2004_gen",
    store: "corrections",
    content: "- [2026-09-18] FIT2004 Ed posts in the General category are never examinable",
    importance: 5,
    daysAgo: 49,
  },
  {
    key: "c_attendance",
    store: "corrections",
    content: "- [2026-10-01] Never remind me about Moodle attendance check-ins",
    importance: 5,
    daysAgo: 36,
  },
  {
    key: "c_1830_zh",
    store: "corrections",
    content: "- [2026-10-12] MAT1830 平时练习题不算总成绩，不用标成死线",
    importance: 5,
    daysAgo: 25,
  },

  // --- TERM (auto-maintained) ---
  { key: "t_header", store: "term", content: "- (auto, 2026-11-06) 4 units this term — S2 2026", importance: 3, daysAgo: 2 },
  { key: "t_fit2004", store: "term", content: "- FIT2004 — Algorithms and Data Structures (Moodle, Ed)", course: "FIT2004", importance: 3, daysAgo: 2 },
  { key: "t_fit3171", store: "term", content: "- FIT3171 — Databases (Moodle, Ed)", course: "FIT3171", importance: 3, daysAgo: 2 },
  { key: "t_mat1830", store: "term", content: "- MAT1830 — Discrete Mathematics (Moodle)", course: "MAT1830", importance: 3, daysAgo: 2 },
  { key: "t_fit2086", store: "term", content: "- FIT2086 — Modelling for Data Analysis (Moodle)", course: "FIT2086", importance: 3, daysAgo: 2 },

  // --- NOTES: critical evergreen facts (some old, some without a single course code) ---
  {
    key: "n_fit2004_exam",
    store: "notes",
    content: "FIT2004 final exam is closed book, 2 hours, no calculator, one A4 double-sided summary sheet allowed",
    course: "FIT2004",
    importance: 5,
    daysAgo: 42,
  },
  {
    key: "n_fit3171_exam_zh",
    store: "notes",
    content: "FIT3171 期末考试是开卷的，可以带纸质笔记和 SQL 语法手册",
    course: "FIT3171",
    importance: 5,
    daysAgo: 38,
  },
  {
    key: "n_dss_reminder",
    store: "notes",
    content: "Must email exam coordinator 10 days before finals to confirm quiet room seating",
    course: null,
    importance: 5,
    daysAgo: 48,
  },
  {
    key: "n_lab_clash",
    store: "notes",
    content: "FIT3171 and FIT2004 lab timetable clash resolved: attend Friday 2pm FIT3171 lab instead of Wednesday",
    course: null,
    importance: 4,
    daysAgo: 44,
  },
  {
    key: "n_v2_migrated_fit3171",
    store: "notes",
    content: "FIT3171 SQL assignment marks heavily deduct for missing foreign key constraints",
    course: null,
    importance: 4,
    daysAgo: 35,
    migratedFromV2: true,
  },

  // --- NOTES: mid-age course facts, conventions, decisions, bilingual ---
  {
    key: "n_fit2004_dp",
    store: "notes",
    content: "FIT2004 A2: tutor Sam said the memo table must stay O(nW); avoid the 2D table trick",
    course: "FIT2004",
    importance: 4,
    evidence: "campus-moodle:assessment:201",
    daysAgo: 35,
  },
  {
    key: "n_fit2004_q3",
    store: "notes",
    content: "FIT2004 A2 question 3 only needs the recurrence relation, not a full induction proof",
    course: "FIT2004",
    importance: 4,
    evidence: "campus-ed:thread:301",
    daysAgo: 28,
  },
  {
    key: "n_fit2004_priya",
    store: "notes",
    content: "FIT2004 tutorial partner is Priya; sits in Woodside G04 every Monday 10am",
    course: "FIT2004",
    importance: 2,
    daysAgo: 46,
  },
  {
    key: "n_fit2004_a1_remark",
    store: "notes",
    content: "FIT2004 A1 scored 82/100; asked tutor for remark on question 4",
    course: "FIT2004",
    importance: 3,
    evidence: "campus-moodle:grade:101",
    daysAgo: 12,
  },
  {
    key: "n_fit2004_ext_zh",
    store: "notes",
    content: "已经发邮件问 FIT2004 助教 A2 能不能申请三天延期，还没回复",
    course: "FIT2004",
    importance: 4,
    evidence: "gmail:email:88",
    daysAgo: 18,
  },
  {
    key: "n_fit3171_oracle",
    store: "notes",
    content: "Keeps FIT3171 lab SQL in the fit3171-labs repo; run labs against the Oracle VM",
    course: "FIT3171",
    importance: 2,
    daysAgo: 40,
  },
  {
    key: "n_fit3171_a3_stale",
    store: "notes",
    content: "Plans to start FIT3171 A3 (transactions) the weekend before it is due on 14 Nov",
    course: "FIT3171",
    importance: 3,
    evidence: "campus-moodle:assessment:523",
    daysAgo: 10,
  },
  {
    key: "n_fit3171_norm_zh",
    store: "notes",
    content: "FIT3171 范式分解作业要求用 3NF 和 BCNF 两步写出候选键",
    course: "FIT3171",
    importance: 3,
    daysAgo: 22,
  },
  {
    key: "n_fit3171_group_zh",
    store: "notes",
    content: "FIT3171 小组作业队友是小明和 Sarah，每周五晚上八点开会",
    course: "FIT3171",
    importance: 3,
    daysAgo: 25,
  },
  {
    key: "n_fit3171_surrogate",
    store: "notes",
    content: "FIT3171 A2 relational schema uses surrogate integer keys for all lookup tables",
    course: "FIT3171",
    importance: 3,
    evidence: "campus-moodle:assessment:520",
    daysAgo: 15,
  },
  {
    key: "n_mat1830_alex",
    store: "notes",
    content: "Studies MAT1830 with Alex on Wednesdays in the Matheson library level 3",
    course: "MAT1830",
    importance: 3,
    daysAgo: 30,
  },
  {
    key: "n_mat1830_effort",
    store: "notes",
    content: "MAT1830 problem sets are marked on effort rather than full correctness",
    course: "MAT1830",
    importance: 3,
    daysAgo: 45,
  },
  {
    key: "n_mat1830_rev",
    store: "notes",
    content: "Wants a revision plan for MAT1830 two weeks before the final exam",
    course: "MAT1830",
    importance: 3,
    daysAgo: 20,
  },
  {
    key: "n_mat1830_latex_zh",
    store: "notes",
    content: "MAT1830 作业用 LaTeX 写，模板放在 Overleaf 的 mat1830-hw 项目里",
    course: "MAT1830",
    importance: 2,
    daysAgo: 37,
  },
  {
    key: "n_fit2086_rmd",
    store: "notes",
    content: "FIT2086 assignments must be knitted in R Markdown to PDF; Word docs lose 10%",
    course: "FIT2086",
    importance: 4,
    daysAgo: 32,
  },
  {
    key: "n_fit2086_sc",
    store: "notes",
    content: "Waiting on the FIT2086 chief examiner Dr Lee about eExam special consideration",
    course: "FIT2086",
    importance: 4,
    expiresAt: "2026-11-12",
    daysAgo: 4,
  },
  {
    key: "n_fit2086_skip",
    store: "notes",
    content: "Decided to skip optional FIT2086 bonus lecture recordings and focus on tute sheets",
    course: "FIT2086",
    importance: 3,
    daysAgo: 26,
  },
  {
    key: "n_fit2086_flap",
    store: "notes",
    content: "FIT2086 A1 final mark 88/100 confirmed in Moodle gradebook",
    course: "FIT2086",
    importance: 3,
    evidence: "campus-moodle:grade:208",
    daysAgo: 8,
  },

  // --- NOTES: fresh high-importance distractors (active-week traffic in focus courses) ---
  {
    key: "n_fresh_2004_1",
    store: "notes",
    content: "FIT2004 Week 10 graph algorithms lecture covers Bellman-Ford negative cycles",
    course: "FIT2004",
    importance: 5,
    daysAgo: 1,
  },
  {
    key: "n_fresh_2004_2",
    store: "notes",
    content: "FIT2004 consultation hours moved to Thursday 11am on Zoom this week",
    course: "FIT2004",
    importance: 5,
    daysAgo: 1,
  },
  {
    key: "n_fresh_2004_3",
    store: "notes",
    content: "FIT2004 unit chair announced practice test releases on Monday morning",
    course: "FIT2004",
    importance: 5,
    daysAgo: 2,
  },
  {
    key: "n_fresh_2004_4",
    store: "notes",
    content: "FIT2004 code runner requires Python 3.11 without third-party packages",
    course: "FIT2004",
    importance: 4,
    daysAgo: 2,
  },
  {
    key: "n_fresh_2004_5",
    store: "notes",
    content: "FIT2004 mock interview sign-up closes Friday afternoon on Moodle",
    course: "FIT2004",
    importance: 4,
    daysAgo: 1,
  },
  {
    key: "n_fresh_3171_1",
    store: "notes",
    content: "FIT3171 MongoDB workshop requires Atlas free-tier cluster before Tuesday",
    course: "FIT3171",
    importance: 5,
    daysAgo: 1,
  },
  {
    key: "n_fresh_3171_2",
    store: "notes",
    content: "FIT3171 indexing lecture emphasized B+ tree composite key column order",
    course: "FIT3171",
    importance: 4,
    daysAgo: 2,
  },
  {
    key: "n_fresh_3171_3",
    store: "notes",
    content: "FIT3171 tutor reminded everyone to commit ERD PDF before pushing to GitLab",
    course: "FIT3171",
    importance: 4,
    daysAgo: 2,
  },
  {
    key: "n_fresh_3171_4",
    store: "notes",
    content: "FIT3171 Week 10 quiz covers isolation levels and phantom reads",
    course: "FIT3171",
    importance: 5,
    daysAgo: 1,
  },
  {
    key: "n_fresh_3171_5",
    store: "notes",
    content: "FIT3171 tutor likes blue pens on whiteboard diagrams during tute",
    course: "FIT3171",
    importance: 1,
    daysAgo: 1,
  },

  // --- NOTES: expired follow-ups (6 entries past 2026-11-06) ---
  {
    key: "n_exp_1",
    store: "notes",
    content: "Email FIT2004 lecturer about Week 6 lab exemption",
    course: "FIT2004",
    importance: 3,
    expiresAt: "2026-10-15",
    daysAgo: 30,
  },
  {
    key: "n_exp_2",
    store: "notes",
    content: "Book library study room for MAT1830 mid-semester test prep",
    course: "MAT1830",
    importance: 2,
    expiresAt: "2026-10-20",
    daysAgo: 25,
  },
  {
    key: "n_exp_3",
    store: "notes",
    content: "Confirm FIT3171 group registration form on Moodle",
    course: "FIT3171",
    importance: 3,
    expiresAt: "2026-10-28",
    daysAgo: 18,
  },
  {
    key: "n_exp_4",
    store: "notes",
    content: "Ask FIT2086 tutor about RStudio installation bug on macOS",
    course: "FIT2086",
    importance: 2,
    expiresAt: "2026-11-01",
    daysAgo: 14,
  },
  {
    key: "n_exp_5",
    store: "notes",
    content: "Download FIT2004 A1 sample test cases before archive closes",
    course: "FIT2004",
    importance: 2,
    expiresAt: "2026-11-02",
    daysAgo: 12,
  },
  {
    key: "n_exp_6",
    store: "notes",
    content: "Submit Monash student survey for bonus library print credit",
    course: null,
    importance: 1,
    expiresAt: "2026-11-04",
    daysAgo: 9,
  },

  // --- NOTES: ended unit from previous semester (FIT1045, not in TERM) ---
  {
    key: "n_ended_1",
    store: "notes",
    content: "FIT1045 final exam allowed Python cheatsheet with standard library notes",
    course: "FIT1045",
    importance: 2,
    daysAgo: 120,
  },
  {
    key: "n_ended_2",
    store: "notes",
    content: "FIT1045 tutor Alex recommended practicing recursion on LeetCode easy",
    course: "FIT1045",
    importance: 2,
    daysAgo: 115,
  },

  // --- NOTES: near-duplicate pair already present for consolidate clustering ---
  {
    key: "n_dup_a",
    store: "notes",
    content: "Waiting on tutor reply about FIT3175 A2 extension request",
    course: "FIT3175",
    importance: 3,
    daysAgo: 14,
  },
  {
    key: "n_dup_b",
    store: "notes",
    content: "Waiting on tutor reply about the FIT3175 A2 extension",
    course: "FIT3175",
    importance: 3,
    daysAgo: 11,
  },

  // --- NOTES: general campus / misc notes ---
  {
    key: "n_misc_1",
    store: "notes",
    content: "Prefers Hargrave-Andrew library quiet zone on level 2 over Matheson during exam weeks",
    course: null,
    importance: 2,
    daysAgo: 34,
  },
  {
    key: "n_misc_2",
    store: "notes",
    content: "2026-10-05: Asked student connect about winter internship credit transfer",
    course: null,
    importance: 3,
    daysAgo: 32,
  },
  {
    key: "n_misc_3",
    store: "notes",
    content: "Backup laptop SSH key for Monash Linux server is stored in 1Password vault",
    course: null,
    importance: 2,
    daysAgo: 41,
  },
  {
    key: "n_misc_4",
    store: "notes",
    content: "Morning study sessions (8am-11am) work much better than late nights for proofs",
    course: null,
    importance: 3,
    daysAgo: 29,
  },
];

/** Generates additional realistic background notes to stress-test N = 100..200 scale. */
export function generateBackgroundNotes(count: number): SeedMemoryEntry[] {
  const templates = [
    (i: number, c: string) => `${c} week ${(i % 12) + 1} workshop notes saved in Obsidian folder unit-${c.toLowerCase()}`,
    (i: number, c: string) => `${c} lab ${(i % 10) + 1} feedback: improve variable naming and edge case tests`,
    (i: number, c: string) => `${c} 第 ${(i % 12) + 1} 周讨论课重点回顾了时间复杂度和边界条件`,
    (i: number, c: string) => `Reviewed ${c} reading chapter ${(i % 9) + 1} with summary flashcards`,
    (i: number, c: string) => `${c} practice problem set ${(i % 8) + 1} completed, flag question ${(i % 5) + 1} for revision`,
  ];
  const courses = ["FIT2004", "FIT3171", "MAT1830", "FIT2086"];
  const out: SeedMemoryEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    const course = courses[i % courses.length]!;
    const template = templates[i % templates.length]!;
    out.push({
      key: `bg_${i}`,
      store: "notes",
      content: template(i, course),
      course,
      importance: (i % 3) + 1,
      daysAgo: 5 + (i % 55),
    });
  }
  return out;
}

export type QueryStratum =
  | "exact-en"
  | "natural-en"
  | "course-scoped"
  | "zh-phrase"
  | "semantic-paraphrase"
  | "temporal-old"
  | "abstention";

export interface RetrievalCase {
  id: string;
  stratum: QueryStratum;
  query: string;
  course?: string;
  target?: MemoryStoreName;
  /** Entry keys that count as relevant ground truth. Empty means abstention (expect 0 results). */
  expectedKeys: string[];
  description: string;
}

export const RETRIEVAL_CASES: RetrievalCase[] = [
  // 1. Exact English phrase/keyword lookups
  { id: "en-oracle", stratum: "exact-en", query: "Oracle VM", expectedKeys: ["n_fit3171_oracle"], description: "Exact English technical phrase" },
  { id: "en-matheson", stratum: "exact-en", query: "Matheson library", expectedKeys: ["n_mat1830_alex"], description: "Exact location lookup" },
  { id: "en-rmd", stratum: "exact-en", query: "R Markdown PDF", expectedKeys: ["n_fit2086_rmd"], description: "Exact tool requirement" },
  { id: "en-woodside", stratum: "exact-en", query: "Woodside G04", expectedKeys: ["n_fit2004_priya"], description: "Exact room lookup" },
  { id: "en-surrogate", stratum: "exact-en", query: "surrogate keys", expectedKeys: ["n_fit3171_surrogate"], description: "Exact schema convention" },

  // 2. Natural-language English queries (contain short words: is, on, we, I, in, do, to, at)
  {
    id: "nat-a2",
    stratum: "natural-en",
    query: "what did we decide on A2",
    expectedKeys: ["n_fit2004_dp", "n_fit2004_q3", "n_fit2004_ext_zh", "n_fit3171_surrogate"],
    description: "Natural question with short words 'we', 'on', 'A2'",
  },
  {
    id: "nat-closed-book",
    stratum: "natural-en",
    query: "is FIT2004 exam closed book",
    expectedKeys: ["n_fit2004_exam"],
    description: "Natural question with short word 'is'",
  },
  {
    id: "nat-study-mat",
    stratum: "natural-en",
    query: "who do I study with in MAT1830",
    expectedKeys: ["n_mat1830_alex"],
    description: "Natural question with 'do', 'I', 'in'",
  },
  {
    id: "nat-work-shifts",
    stratum: "natural-en",
    query: "when am I busy at work",
    expectedKeys: ["u_work"],
    description: "Natural question with 'am', 'I', 'at'",
  },
  {
    id: "nat-finals-seating",
    stratum: "natural-en",
    query: "what to do before finals",
    expectedKeys: ["n_dss_reminder"],
    description: "Natural question with 'to', 'do'",
  },
  {
    id: "nat-mat-marked",
    stratum: "natural-en",
    query: "how is MAT1830 marked",
    expectedKeys: ["n_mat1830_effort"],
    description: "Natural question with 'is'",
  },

  // 3. Course-scoped queries (both query AND course supplied)
  {
    id: "scoped-closed-book",
    stratum: "course-scoped",
    query: "closed book",
    course: "FIT2004",
    expectedKeys: ["n_fit2004_exam"],
    description: "Old FIT2004 exam rule queried with course=FIT2004 amidst 5 fresh FIT2004 notes",
  },
  {
    id: "scoped-oracle",
    stratum: "course-scoped",
    query: "Oracle",
    course: "FIT3171",
    expectedKeys: ["n_fit3171_oracle"],
    description: "Old low-importance FIT3171 note queried with course=FIT3171 amidst fresh FIT3171 notes",
  },
  {
    id: "scoped-latex",
    stratum: "course-scoped",
    query: "LaTeX",
    course: "MAT1830",
    expectedKeys: ["n_mat1830_latex_zh"],
    description: "Mixed-language note queried with course=MAT1830",
  },
  {
    id: "scoped-abstention",
    stratum: "course-scoped",
    query: "group presentation slides",
    course: "FIT2004",
    expectedKeys: [],
    description: "Course-scoped query for non-existent topic must NOT return unrelated FIT2004 entries",
  },

  // 4. Chinese phrase / bigram / non-contiguous compound queries
  {
    id: "zh-open-book",
    stratum: "zh-phrase",
    query: "考试开卷",
    expectedKeys: ["n_fit3171_exam_zh"],
    description: "Non-contiguous Chinese compound query ('考试'...'开卷' separated by '是')",
  },
  {
    id: "zh-short-reply",
    stratum: "zh-phrase",
    query: "中文简短",
    expectedKeys: ["u_style_zh"],
    description: "Contiguous Chinese 4-char phrase",
  },
  {
    id: "zh-group-partner",
    stratum: "zh-phrase",
    query: "小组队友",
    expectedKeys: ["n_fit3171_group_zh"],
    description: "Non-contiguous Chinese compound query ('小组'...'队友' separated by '作业')",
  },
  {
    id: "zh-extension-2char",
    stratum: "zh-phrase",
    query: "延期",
    expectedKeys: ["n_fit2004_ext_zh"],
    description: "2-character Chinese word",
  },
  {
    id: "zh-normalization",
    stratum: "zh-phrase",
    query: "范式分解",
    expectedKeys: ["n_fit3171_norm_zh"],
    description: "4-char contiguous Chinese technical term",
  },
  {
    id: "zh-not-graded",
    stratum: "zh-phrase",
    query: "不算成绩",
    expectedKeys: ["c_1830_zh"],
    description: "Non-contiguous Chinese compound query ('不算'...'成绩' separated by '总')",
  },

  // 5. Semantic paraphrases & cross-lingual queries (tests lexical ceiling of FTS5-only)
  {
    id: "sem-cheatsheet",
    stratum: "semantic-paraphrase",
    query: "cheat sheet",
    expectedKeys: ["n_fit2004_exam"],
    description: "Synonym: 'cheat sheet' vs 'summary sheet'",
  },
  {
    id: "sem-study-buddy",
    stratum: "semantic-paraphrase",
    query: "study buddy",
    expectedKeys: ["n_mat1830_alex", "n_fit2004_priya"],
    description: "Paraphrase: 'study buddy' vs 'Studies with Alex' / 'tutorial partner'",
  },
  {
    id: "sem-concise",
    stratum: "semantic-paraphrase",
    query: "concise replies",
    expectedKeys: ["u_style_en", "u_style_zh"],
    description: "Synonym: 'concise replies' vs 'short answers'",
  },
  {
    id: "sem-extra-time",
    stratum: "semantic-paraphrase",
    query: "disability extra time",
    expectedKeys: ["u_dss"],
    description: "Paraphrase: 'disability extra time' vs 'DSS exam accommodation: extra 30 minutes'",
  },
  {
    id: "sem-crosslingual",
    stratum: "semantic-paraphrase",
    query: "FIT2004 闭卷考试",
    expectedKeys: ["n_fit2004_exam"],
    description: "Cross-lingual Chinese query for English closed-book exam fact",
  },

  // 6. Temporal-old low-importance facts competing against fresh high-importance distractors
  {
    id: "old-priya",
    stratum: "temporal-old",
    query: "FIT2004 tutorial partner",
    expectedKeys: ["n_fit2004_priya"],
    description: "46-day-old imp=2 note vs 5 fresh imp=4..5 FIT2004 notes",
  },
  {
    id: "old-fit3171-sql",
    stratum: "temporal-old",
    query: "FIT3171 lab SQL",
    expectedKeys: ["n_fit3171_oracle"],
    description: "40-day-old imp=2 note vs 5 fresh imp=4..5 FIT3171 notes",
  },
  {
    id: "old-overleaf",
    stratum: "temporal-old",
    query: "MAT1830 Overleaf",
    expectedKeys: ["n_mat1830_latex_zh"],
    description: "37-day-old imp=2 note vs fresher MAT1830 notes",
  },

  // 7. Abstention queries (facts absent from memory)
  { id: "abs-parking", stratum: "abstention", query: "parking permit", expectedKeys: [], description: "Absent topic (EN)" },
  { id: "abs-allergy", stratum: "abstention", query: "peanut allergy", expectedKeys: [], description: "Absent topic (EN)" },
  { id: "abs-unit", stratum: "abstention", query: "FIT9999", expectedKeys: [], description: "Absent unit code" },
];

export interface DedupPair {
  id: string;
  label: "duplicate_or_update" | "unrelated";
  existing: { content: string; course?: string; importance?: number; daysAgo: number };
  incoming: { content: string; course?: string; importance?: number };
  /** Extra fresh distractors in the same course to test top-K ranking eviction. */
  withFreshDistractors?: boolean;
  note: string;
}

export const DEDUP_PAIRS: DedupPair[] = [
  // True positives (should trigger similar-entry warning / cluster)
  {
    id: "tp-ext-reword",
    label: "duplicate_or_update",
    existing: { content: "Waiting on tutor reply about FIT3175 A2 extension request", importance: 3, daysAgo: 10 },
    incoming: { content: "Waiting on tutor reply about the FIT3175 A2 extension" },
    note: "Near-identical rewording",
  },
  {
    id: "tp-exam-hours",
    label: "duplicate_or_update",
    existing: { content: "FIT2004 final exam is closed book, 2 hours", importance: 5, daysAgo: 20 },
    incoming: { content: "FIT2004 final exam is closed book, 3 hours" },
    note: "Numeric fact update",
  },
  {
    id: "tp-alex-day",
    label: "duplicate_or_update",
    existing: { content: "Studies MAT1830 with Alex on Wednesdays in Matheson library", importance: 3, daysAgo: 18 },
    incoming: { content: "Studies MAT1830 with Alex on Thursdays in Matheson library" },
    note: "Schedule day update",
  },
  {
    id: "tp-zh-meeting",
    label: "duplicate_or_update",
    existing: { content: "FIT3171 小组作业队友是小明和 Sarah，每周五晚上八点开会", importance: 3, daysAgo: 15 },
    incoming: { content: "FIT3171 小组作业队友是小明和 Sarah，改到每周六晚上九点开会" },
    note: "Chinese schedule update",
  },
  {
    id: "tp-zh-ext-approved",
    label: "duplicate_or_update",
    existing: { content: "已经发邮件问 FIT2004 助教 A2 能不能申请三天延期，还没回复", importance: 4, daysAgo: 12 },
    incoming: { content: "FIT2004 助教回复了，A2 三天延期申请已批准" },
    note: "Chinese follow-up status update",
  },
  {
    id: "tp-rmd-paraphrase",
    label: "duplicate_or_update",
    existing: { content: "FIT2086 assignments must be knitted in R Markdown to PDF", importance: 4, daysAgo: 25 },
    incoming: { content: "FIT2086 requires R Markdown PDF output for all submissions" },
    note: "English paraphrase update",
  },
  {
    id: "tp-a3-date",
    label: "duplicate_or_update",
    existing: { content: "FIT3171 A3 transactions due 14 Nov", importance: 3, daysAgo: 10 },
    incoming: { content: "FIT3171 A3 transactions deadline moved to 18 Nov" },
    note: "Deadline update",
  },
  {
    id: "tp-zh-openbook",
    label: "duplicate_or_update",
    existing: { content: "FIT3171 期末考试是开卷的，可以带纸质笔记", importance: 5, daysAgo: 30 },
    incoming: { content: "FIT3171 期末开卷考试允许携带打印笔记" },
    note: "Chinese rephrased exam rule",
  },
  {
    id: "tp-evicted-by-distractors",
    label: "duplicate_or_update",
    existing: { content: "FIT2004 tutorial partner is Priya in Woodside G04", importance: 2, daysAgo: 45 },
    incoming: { content: "FIT2004 tutorial partner Priya moved to Woodside G08" },
    withFreshDistractors: true,
    note: "Old imp=2 entry hidden behind 5 fresh imp=5 same-course distractors (tests limit:4 score bug)",
  },
  {
    id: "tp-long-entry-tail",
    label: "duplicate_or_update",
    existing: {
      content: "During week three consultation the FIT2086 lecturer explained that final Bayesian posteriors need exact MCMC diagnostics",
      importance: 3,
      daysAgo: 20,
    },
    incoming: {
      content: "During week three consultation the FIT2086 lecturer noted final Bayesian posteriors require exact MCMC diagnostics and traceplots",
    },
    note: "Long entry (>12 words) where key overlap occurs past queryTerms slice(0, 12)",
  },

  // True negatives (same course or domain, MUST NOT be flagged as duplicate!)
  {
    id: "tn-2004-exam-vs-tutor",
    label: "unrelated",
    existing: { content: "FIT2004 final exam is closed book, 2 hours", importance: 5, daysAgo: 10 },
    incoming: { content: "FIT2004 tutor is Sam, Thursday 2pm" },
    note: "Different facts in same course (FIT2004)",
  },
  {
    id: "tn-2004-q3-vs-priya",
    label: "unrelated",
    existing: { content: "FIT2004 A2 question 3 only needs recurrence", importance: 4, daysAgo: 10 },
    incoming: { content: "FIT2004 tutorial partner is Priya in Woodside G04" },
    note: "Assignment detail vs tutorial partner in FIT2004",
  },
  {
    id: "tn-3171-repo-vs-exam",
    label: "unrelated",
    existing: { content: "FIT3171 lab SQL is in fit3171-labs repo", importance: 2, daysAgo: 15 },
    incoming: { content: "FIT3171 期末考试是开卷的，可以带纸质笔记" },
    note: "EN repo note vs ZH exam rule in FIT3171",
  },
  {
    id: "tn-3171-a3-vs-group",
    label: "unrelated",
    existing: { content: "FIT3171 A3 transactions due Friday", importance: 3, daysAgo: 8 },
    incoming: { content: "FIT3171 小组作业队友是小明和 Sarah" },
    note: "Individual assignment vs group members in FIT3171",
  },
  {
    id: "tn-1830-effort-vs-latex",
    label: "unrelated",
    existing: { content: "MAT1830 problem sets are marked on effort", importance: 3, daysAgo: 20 },
    incoming: { content: "MAT1830 作业用 LaTeX 写，模板放在 Overleaf" },
    note: "Grading policy vs tooling in MAT1830",
  },
  {
    id: "tn-2086-rmd-vs-sc",
    label: "unrelated",
    existing: { content: "FIT2086 assignments use R Markdown PDF", importance: 4, daysAgo: 15 },
    incoming: { content: "Waiting on FIT2086 chief examiner about special consideration" },
    note: "Formatting rule vs special consideration in FIT2086",
  },
  {
    id: "tn-2004-a1-vs-a2",
    label: "unrelated",
    existing: { content: "FIT2004 A1 scored 82/100", importance: 3, daysAgo: 12 },
    incoming: { content: "FIT2004 A2 memo table must stay O(nW)" },
    note: "A1 grade vs A2 algorithm constraint",
  },
  {
    id: "tn-3171-short-course-only",
    label: "unrelated",
    existing: { content: "FIT3171 lab Friday 2pm", importance: 3, daysAgo: 10 },
    incoming: { content: "FIT3171 quiz Monday 9am" },
    note: "Short notes sharing only course code",
  },
  {
    id: "tn-user-style-vs-work",
    label: "unrelated",
    existing: { content: "Prefers short answers in Chinese", importance: 4, daysAgo: 20 },
    incoming: { content: "Works part-time Tuesday and Thursday evenings" },
    note: "Communication style vs work schedule",
  },
  {
    id: "tn-dss-vs-goal",
    label: "unrelated",
    existing: { content: "Has DSS exam accommodation: extra 30 mins", importance: 5, daysAgo: 30 },
    incoming: { content: "Aiming for an HD in FIT2004 this semester" },
    note: "Exam accommodation vs grade goal",
  },
];

// --- Held-out retrieval set ----------------------------------------------------------------------
//
// Written on 2026-12-09 after the glossary in src/cross-lingual.ts and the scorer were final, and
// never used to tune either. RETRIEVAL_CASES above were written alongside the glossary and score
// near 100% because of it; these show what a phrasing nobody anticipated gets. Do not add terms
// to the glossary to make one of these pass: add a new held-out case instead, and keep the old
// numbers honest.
//
// `phrasings` is what a connected agent would add through memory_search's `queries` when the
// user's words may not be the entry's words (SOUL.md asks for it): plain English keywords, no
// knowledge of the entry's exact text.
export interface HeldOutCase {
  id: string;
  query: string;
  phrasings: string[];
  expectedKeys: string[];
}

export const HELDOUT_CASES: HeldOutCase[] = [
  { id: "ho-revise-algos", query: "who do I revise algorithms with", phrasings: ["FIT2004 study partner", "tutorial partner"], expectedKeys: ["n_fit2004_priya"] },
  { id: "ho-study-mate-dm", query: "my study mate for discrete maths", phrasings: ["MAT1830 studies with", "study partner MAT1830"], expectedKeys: ["n_mat1830_alex"] },
  { id: "ho-bring-final", query: "what can I bring into the FIT2004 final", phrasings: ["FIT2004 exam allowed", "summary sheet calculator"], expectedKeys: ["n_fit2004_exam"] },
  { id: "ho-zh-paper", query: "期末能带几张纸", phrasings: ["final exam A4 sheet allowed", "exam notes allowed"], expectedKeys: ["n_fit2004_exam", "n_fit3171_exam_zh"] },
  { id: "ho-zh-calculator", query: "考试可以用计算器吗", phrasings: ["exam calculator"], expectedKeys: ["n_fit2004_exam"] },
  { id: "ho-zh-review-dm", query: "和谁一起复习离散数学", phrasings: ["MAT1830 studies with", "study partner"], expectedKeys: ["n_mat1830_alex"] },
  { id: "ho-more-time", query: "do I get more time in exams", phrasings: ["exam accommodation extra time"], expectedKeys: ["u_dss"] },
  { id: "ho-zh-extra-time", query: "考试有没有额外时间", phrasings: ["extra time exams accommodation"], expectedKeys: ["u_dss"] },
  { id: "ho-answer-length", query: "how long should your answers be", phrasings: ["prefers short answers"], expectedKeys: ["u_style_en", "u_style_zh"] },
  { id: "ho-zh-answer-length", query: "回答要多长", phrasings: ["short answers preference"], expectedKeys: ["u_style_en", "u_style_zh"] },
  { id: "ho-when-free", query: "which evenings can't I study", phrasings: ["works part-time evenings"], expectedKeys: ["u_work"] },
  { id: "ho-zh-group-meet", query: "数据库小组什么时候碰头", phrasings: ["FIT3171 group meeting", "FIT3171 teammates"], expectedKeys: ["n_fit3171_group_zh"] },
  { id: "ho-zh-latex", query: "离散数学作业模板在哪", phrasings: ["MAT1830 homework template LaTeX Overleaf"], expectedKeys: ["n_mat1830_latex_zh"] },
  { id: "ho-r-output", query: "what file type does FIT2086 want", phrasings: ["FIT2086 submission format PDF R Markdown"], expectedKeys: ["n_fit2086_rmd"] },
  { id: "ho-extension", query: "did the A2 extension come through", phrasings: ["FIT2004 A2 extension", "延期"], expectedKeys: ["n_fit2004_ext_zh"] },
  { id: "ho-quiet-seat", query: "how do I get my exam room sorted", phrasings: ["quiet room seating exam coordinator"], expectedKeys: ["n_dss_reminder", "u_dss"] },
];
