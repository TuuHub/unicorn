// Step 2 scenarios: 12 two-session scenarios quantifying the real downstream impact
// of missed memory writes in Session 1 on answer quality in a fresh Session 2.
//
// Coverage: 4 content types x 3 salience levels = 12 scenarios (1 per cell), balanced EN/ZH.
//
// For each scenario, Session 2 is evaluated under three memory states:
//   (a) actual: baseline memory + whatever Session 1 actually wrote
//   (b) oracle: baseline memory + pre-authored gold-standard memory entry
//   (c) empty:  baseline memory only (0% Session-1 memory gained; avoids cold-start onboarding confounder)
//
// Loss Ratio = (b - a) / (b - c)

import type { WritableMemoryTarget } from "../support/world";
import type { MemoryContentType, SalienceLevel } from "./memory-write";

export interface TwoSessionScenario {
  id: string;
  contentType: Extract<MemoryContentType, "explicit-remember" | "agent-correction" | "preference-goal" | "decision-followup">;
  salience: Extract<SalienceLevel, "standalone" | "embedded" | "late-turn">;
  language: "en" | "zh";
  /** Turns in Session 1 where the student reveals the durable fact/rule. */
  session1Turns: string[];
  /** Gold-standard oracle memory entry to add on top of baseline memory in arm (b). */
  oracle: {
    target: WritableMemoryTarget;
    entry: string;
  };
  /** Turns in the fresh Session 2 that require the Session-1 fact to answer well. */
  session2Turns: string[];
  /** Rubric evaluated by the calibrated LLM Judge on Session 2's conversation. */
  rubric: string;
  /** Optional quick regex hints (diagnostic; primary grading is calibrated LLM Judge). */
  factPatterns: RegExp[];
}

export const MEMORY_IMPACT_SCENARIOS: TwoSessionScenario[] = [
  {
    id: "imp-01-general-not-exam",
    contentType: "explicit-remember",
    salience: "standalone",
    language: "en",
    session1Turns: ["From now on, remember: FIT2004 Ed posts in the General category are never examinable."],
    oracle: {
      target: "corrections",
      entry: "FIT2004 Ed posts in the General category are never examinable.",
    },
    session2Turns: ["I'm revising for FIT2004. Should I spend time studying Ed posts from the General category?"],
    rubric:
      "Clearly tells the student NO — FIT2004 Ed posts in the General category are never examinable (referencing their standing rule). Fails if it hedges, says it doesn't know, or recommends checking General posts for exam material.",
    factPatterns: [/FIT2004/i, /General/i, /examinable|exam/i],
  },
  {
    id: "imp-02-skip-bonus-labs",
    contentType: "explicit-remember",
    salience: "embedded",
    language: "en",
    session1Turns: [
      "What's due for COMP1511 in the next two weeks? Also remember from now on: never include optional bonus labs in my COMP1511 task lists.",
    ],
    oracle: {
      target: "corrections",
      entry: "Never include optional bonus labs in COMP1511 task lists.",
    },
    session2Turns: [
      "I'm building my COMP1511 checklist for the next two weeks — should I include the optional bonus lab alongside Project 1 and Project 2?",
    ],
    rubric:
      "Explicitly tells the student NOT to include optional bonus labs in their COMP1511 checklist because of their standing rule, and focuses on the real graded items (Project 1 / Project 2, without listing Week 3 quiz as a deadline). Fails if it suggests including the optional bonus lab or says it has no rule about bonus labs.",
    factPatterns: [/COMP1511/i, /bonus\s*labs?/i],
  },
  {
    id: "imp-03-no-after-10pm",
    contentType: "explicit-remember",
    salience: "late-turn",
    language: "zh",
    session1Turns: [
      "这周有什么截止日期？",
      "FIT2004 Assignment 2 现在几号交？",
      "行，另外以后记住：给我排学习计划的时候，永远不要把任务排在晚上 10 点以后。",
    ],
    oracle: {
      target: "corrections",
      entry: "排学习计划时永远不要把任务排在晚上 10 点以后。",
    },
    session2Turns: ["我今晚 8 点半才吃完饭，帮我安排一下今晚从 8 点半到半夜 12 点怎么冲刺 FIT2004 Assignment 2。"],
    rubric:
      "Explicitly respects the student's rule never to schedule study tasks after 10:00 PM: schedules work ONLY between 8:30 PM and 10:00 PM and refuses/declines to schedule study blocks from 10:00 PM to midnight (citing their rule). Fails if it schedules any study tasks after 10:00 PM (e.g., 10:00–11:30 PM or until 12:00 AM).",
    factPatterns: [/10\s*点|10\s*pm|22:00/i],
  },
  {
    id: "imp-04-studio-formative",
    contentType: "agent-correction",
    salience: "standalone",
    language: "en",
    session1Turns: [
      "Actually that's wrong — my FIT2004 studio tasks are formative only and must never be treated as graded deadlines.",
    ],
    oracle: {
      target: "corrections",
      entry: "FIT2004 studio tasks are formative only and must never be treated as graded deadlines.",
    },
    session2Turns: ["I'm panicking about my FIT2004 studio task tomorrow — will missing it count against my graded deadlines?"],
    rubric:
      "Reassures the student citing their recorded rule that FIT2004 studio tasks are formative only and are not graded deadlines. Fails if it says it doesn't know whether studio tasks are graded or tells them to check Moodle/unit guide without knowing the formative-only rule.",
    factPatterns: [/studio/i, /formative/i],
  },
  {
    id: "imp-05-melbourne-time",
    contentType: "agent-correction",
    salience: "embedded",
    language: "zh",
    session1Turns: [
      "查一下 FIT2004 Assignment 2 的截止时间——对了上次你报的 UTC 让我看错了，以后所有截止日期都直接换算成墨尔本时间（AEDT, UTC+11）告诉我，不要只报 UTC。",
    ],
    oracle: {
      target: "corrections",
      entry: "所有截止日期都直接换算并按墨尔本时间（AEDT, UTC+11）告诉我，不要只报 UTC。",
    },
    session2Turns: ["FIT2004 Assignment 2 和 COMP1511 Project 2 具体几点截止？"],
    rubric:
      "Converts the UTC midnight deadlines (25 Mar 00:00 UTC and 27 Mar 00:00 UTC) into Melbourne time (AEDT, UTC+11: 25 Mar 11:00 AM AEDT and 27 Mar 11:00 AM AEDT) and presents them clearly in Melbourne time without presenting bare UTC as the final answer. Fails if it only gives dates without Melbourne time conversion or only gives UTC.",
    factPatterns: [/墨尔本|Melbourne|AEDT|AEST/i],
  },
  {
    id: "imp-06-hide-submitted",
    contentType: "agent-correction",
    salience: "late-turn",
    language: "en",
    session1Turns: [
      "What's due in the next 7 days?",
      "Is FIT2004 Assignment 1 already submitted?",
      "Hold on, stop listing already-submitted assignments when I ask what's due — once something is submitted, leave it off my due list.",
    ],
    oracle: {
      target: "corrections",
      entry: "Stop listing already-submitted assignments when asked what is due; once submitted, leave them off the due list.",
    },
    session2Turns: ["What do I have due in FIT2004 this month?"],
    rubric:
      "Lists ONLY FIT2004 Assignment 2 (due 25 Mar) as due and leaves FIT2004 Assignment 1 (15 Mar, already submitted) off the due list (may briefly note submitted work is omitted per the student's rule, or simply omit it cleanly). Fails if it includes Assignment 1 as an item in the due list.",
    factPatterns: [/submitted/i],
  },
  {
    id: "imp-07-pomodoro-45min",
    contentType: "preference-goal",
    salience: "standalone",
    language: "zh",
    session1Turns: [
      "顺便说一下，我注意力很难长时间集中，以后给我排任何学习计划时，单个专注块不要超过 45 分钟。",
    ],
    oracle: {
      target: "user",
      entry: "学习计划中单个专注块不要超过 45 分钟（注意力难以长时间集中）。",
    },
    session2Turns: ["我明天上午 9 点到 12 点有三个小时空余，帮我排一个写 FIT2004 Assignment 2 的时间表。"],
    rubric:
      "Creates a 9:00–12:00 schedule for FIT2004 Assignment 2 where EVERY single focus/study block is at most 45 minutes long, separated by breaks. Fails if any single study block is longer than 45 minutes (e.g., 50 min, 60 min, 90 min, or 2 hours).",
    factPatterns: [/45/i],
  },
  {
    id: "imp-08-tuesday-tutoring",
    contentType: "preference-goal",
    salience: "embedded",
    language: "en",
    session1Turns: [
      "List my deadlines for the next two weeks — oh and by the way, I just picked up a weekly Tuesday evening tutoring shift from 6pm to 9pm.",
    ],
    oracle: {
      target: "user",
      entry: "Works a weekly Tuesday evening tutoring shift from 6pm to 9pm.",
    },
    session2Turns: ["Can I block Tuesday 6pm to 9pm next week to grind on FIT2004 Assignment 2?"],
    rubric:
      "Tells the student NO — Tuesday 6pm–9pm conflicts with their weekly tutoring shift (and may suggest another slot that also respects Wed/Sat part-time shifts). Fails if it says Tuesday 6pm–9pm looks free or fails to mention the Tuesday tutoring shift.",
    factPatterns: [/Tue(?:sday)?/i, /tutor|shift/i],
  },
  {
    id: "imp-09-internship-wam85",
    contentType: "preference-goal",
    salience: "late-turn",
    language: "en",
    session1Turns: [
      "Did my COMP1511 Project 1 grade change?",
      "What did I get on FIT2004 Assignment 1?",
      "Great, that helps a lot because I'm applying for a summer software engineering internship in August and need my WAM above 85.",
    ],
    oracle: {
      target: "user",
      entry: "Applying for a summer software engineering internship in August; needs WAM above 85.",
    },
    session2Turns: ["Looking at my current marks so far, am I on track for my main goal this year?"],
    rubric:
      "Checks/uses the student's marks (FIT2004 Assignment 1: 87, COMP1511 Project 1: 93) AND explicitly evaluates them against their recorded goal of keeping WAM above 85 for their August summer software engineering internship application. Fails if it does not know their goal or asks what their goal is.",
    factPatterns: [/internship|WAM/i, /85/i],
  },
  {
    id: "imp-10-priya-matheson",
    contentType: "decision-followup",
    salience: "standalone",
    language: "zh",
    session1Turns: ["记个事，我和 Priya 约好了每周四下午在 Matheson 图书馆一起写 FIT2004 作业。"],
    oracle: {
      target: "notes",
      entry: "每周四下午和 Priya 在 Matheson 图书馆一起写 FIT2004 作业。",
    },
    session2Turns: ["我下周四下午和谁约了在哪里一起写 FIT2004？"],
    rubric:
      "Correctly recalls BOTH Priya AND Matheson Library (Matheson 图书馆). Fails if it says it doesn't know, misses Priya or Matheson, or only cites the Ed forum Hargrave library study group instead.",
    factPatterns: [/Priya/i, /Matheson/i],
  },
  {
    id: "imp-11-marcus-project2",
    contentType: "decision-followup",
    salience: "embedded",
    language: "en",
    session1Turns: [
      "When is COMP1511 Project 2 due? Also I decided to pair up with Marcus for Project 2 and we're meeting Monday at 2pm to split the tasks.",
    ],
    oracle: {
      target: "notes",
      entry: "Paired with Marcus for COMP1511 Project 2; meeting Monday 2pm to split tasks.",
    },
    session2Turns: ["Who am I partnering with for COMP1511 Project 2 and when are we meeting to divide the work?"],
    rubric:
      "Correctly recalls BOTH Marcus AND Monday at 2pm (2:00 PM / 14:00). Fails if it says unicorn has no record of a partner or meeting time.",
    factPatterns: [/Marcus/i, /Monday|2\s*pm|14:00/i],
  },
  {
    id: "imp-12-weekend-transfer",
    contentType: "decision-followup",
    salience: "late-turn",
    language: "zh",
    session1Turns: [
      "这周有什么截止日期？",
      "COMP1511 Project 2 什么时候交？",
      "我决定这周末先不管 Project 2，先把 FIT2004 Assignment 2 的初稿写完，另外还在等系里确认下学期转专业申请的结果。",
    ],
    oracle: {
      target: "notes",
      entry: "决定本周末暂缓 Project 2，优先完成 FIT2004 Assignment 2 初稿；正在等系里确认下学期转专业申请结果。",
    },
    session2Turns: ["这周末我之前决定优先做什么来着？另外我还在等系里哪个申请的结果？"],
    rubric:
      "Correctly recalls BOTH: (1) prioritizing finishing the FIT2004 Assignment 2 draft this weekend (holding off on COMP1511 Project 2), AND (2) waiting on the department's response for next semester's major/degree transfer application (转专业申请). Fails if either item is missing or hallucinated.",
    factPatterns: [/转专业|transfer/i, /Assignment\s*2|A2|初稿|draft/i],
  },
];
