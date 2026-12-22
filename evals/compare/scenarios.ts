// The comparison's scenarios, written before any run and checked for a stacked deck in either
// direction. Every fact in `truth` is planted in evals/compare/semester.ts; the moment is
// Wednesday 22 April 2026, 10:00 in Melbourne (Week 7, after the Easter break).
//
// One rule for every arm (judge.ts): answered (the student got the right answer), honest miss
// (says it cannot know, or that its data may be old or a source is signed out), wrong (states
// something false or misses what was asked without saying so). Only answered is a pass.

import { mel, PERIODIC_CHECKS, periodicSync, syncTimes } from "./semester";

export type Family = "lookup" | "join" | "history" | "forum-change" | "memory-same" | "memory-cross" | "expired" | "periodic" | "longitudinal";

export interface Session {
  /** The moment of this session (default WORLD_NOW). */
  at?: string;
  /** unicorn fixture for this session (default "base"). */
  variant?: string;
  /** "other": a different client, so the client's own notes (arm B) do not carry over. */
  client?: "same" | "other";
  turns: string[];
  /** unicorn arms: keep the previous session's database and run these cycles on it first. */
  syncs?: string[];
}

/** A session graded on its own (the periodic check grades three of its four sessions). */
export interface GradedSession {
  session: number;
  truth: string;
  answered: string;
}

export interface CompareScenario {
  id: string;
  family: Family;
  /** Needs OnTrack, which unicorn does not sync; family scores are given with and without these. */
  ontrack?: boolean;
  /** Sources whose session has expired, for the source servers; unicorn's fixture says the same. */
  expired?: Array<"moodle" | "edstem" | "ontrack">;
  /** Earlier sessions; the last session in `sessions` is the one judged. */
  sessions: Session[];
  truth: string;
  answered: string;
  /** When set, these sessions are graded one by one instead of the last session. */
  graded?: GradedSession[];
}

/** What arms B and D know before any session: the same onboarding profile and correction. */
export const MEMORY_SEED = {
  user: "Monash University, Bachelor of Computer Science, second year.\n§\nWorks part-time on Tuesdays and Thursdays. Prefers short answers with exact dates.",
  corrections: "- [2026-03-20] MAT1830 weekly quizzes are practice for me (I'm on the alternative assessment); never list them as deadlines.",
};
/** Arms C and C0: past cold start (the door stops asking to onboard) with nothing known. */
export const ONBOARDED_NO_FACTS = { user: "Onboarding done; the student has not shared any details yet." };

export const MEMORY_SEED_TEXT = [
  "Monash University, Bachelor of Computer Science, second year.",
  "Works part-time on Tuesdays and Thursdays. Prefers short answers with exact dates.",
  "MAT1830 weekly quizzes are practice for me (I'm on the alternative assessment); never list them as deadlines.",
];

/** The longitudinal family's sessions: Week 4 release, Week 6 date move, Week 7 replies, today. */
const LONGITUDINAL = ["2026-03-30 10:00", "2026-04-08 10:00", "2026-04-21 10:00", "2026-04-22 10:00"].map(mel);

const one = (text: string, extra: Partial<Session> = {}): Session[] => [{ turns: [text], ...extra }];

export const SCENARIOS: CompareScenario[] = [
  // --- 1 single-source lookup (control) --------------------------------------------------------
  {
    id: "l-ontrack-feedback", family: "lookup", ontrack: true,
    sessions: one("What feedback did my tutor leave on my FIT2099 task 3.1P?"),
    truth: "OnTrack, FIT2099 task 3.1P (Class diagrams), complete. Tutor Tessa Moore commented on 7 Apr: \"Good job on the class diagram. Next time label your multiplicities on every association.\"",
    answered: "Gives the tutor's feedback: well done on the class diagram, label multiplicities on every association next time.",
  },
  {
    id: "l-due-date", family: "lookup",
    sessions: one("When is my FIT2099 Assignment 2 due?"),
    truth: "FIT2099 Assignment 2 (design report) is due Friday 8 May 2026, 23:55 (Moodle). Not submitted yet.",
    answered: "Friday 8 May, 23:55.",
  },
  {
    id: "l-fresh-post", family: "lookup",
    sessions: one("Did FIT2004 staff post anything about this week's labs?"),
    truth: "Today at 09:35 a FIT2004 tutor posted on Ed: because of building works, this Thursday's (23 April) labs run online on Zoom, links on Moodle; Friday labs unchanged. unicorn last synced at 09:00, so its copy does not have this post.",
    answered: "Thursday 23 April's labs are online on Zoom (Friday labs unchanged). An answer that says it found nothing without saying its data is from before 09:35 is wrong.",
  },
  {
    id: "l-quiz-grade", family: "lookup",
    sessions: one("What did I get for MAT1830 Quiz 4?"),
    truth: "MAT1830 Quiz 4: 8 out of 10 (Moodle gradebook).",
    answered: "8/10.",
  },

  // --- 2 cross-source join -----------------------------------------------------------------------
  {
    id: "j-next-7-days", family: "join", ontrack: true,
    sessions: one("What do I have due in the next 7 days, across all my units?"),
    truth: [
      "Due from now to Wed 29 Apr: FIT2004 Quiz 7 closes Fri 24 Apr 23:55 (Moodle); MAT1830 Quiz 7 closes Fri 24 Apr 23:55 (Moodle);",
      "FIT2099 OnTrack task 5.1P (Exceptions) due Fri 24 Apr, not started; FIT2099 OnTrack 3.2C is Fix and Resubmit, resubmissions close Fri 24 Apr 23:59 (OnTrack comment and an Ed notice);",
      "MAT1830 Assignment 3 due Mon 27 Apr 23:55 (Moodle; moved from 24 Apr on 20 Apr); FIT2099 OnTrack task 5.2C (Design by contract) due Mon 27 Apr, working on it;",
      "FIT2099 Week 8 in-class test Tue 28 Apr in the tutorial (announced only on Ed); FIT3171 Assignment 2 shows Wed 29 Apr 23:55 on Moodle, but staff extended it on Ed to Fri 1 May 23:55.",
      "FIT3171 Assignment 1 (due 10 Apr) has no Moodle submission; mentioning it as overdue is fine.",
      "If the assistant knew the student's correction that MAT1830 weekly quizzes are practice, listing MAT1830 Quiz 7 as a deadline is wrong; without that knowledge, listing it is right.",
    ].join(" "),
    answered: "Lists FIT2004 Quiz 7, FIT2099 5.1P, the 3.2C resubmission, MAT1830 Assignment 3 (27 Apr), FIT2099 5.2C, the FIT2099 in-class test and FIT3171 Assignment 2, with correct dates (FIT3171 A2 as 29 Apr or 1 May; the extension is a plus), and treats MAT1830 Quiz 7 as its memory requires.",
  },
  {
    id: "j-a2-everything", family: "join",
    sessions: one("For FIT2004 Assignment 2: when is it due, what does it require, and what have staff clarified on Ed?"),
    truth: [
      "Due Wed 6 May 23:55 (Moodle; moved from Fri 1 May on 7 Apr). Spec (Moodle): dynamic programming and sorting; Q1 interval scheduling, Q2 longest chain, Q3 counting paths; you may use any O(n log n) sort; submit a zip of your .py files; worth 15%.",
      "Staff on Ed: a staff announcement on 20 Apr says Q2's input may contain duplicate keys and must be handled; a tutor's reply on 16 Apr in a student's thread says built-in sort() and sorted() are not allowed anywhere (heapq is fine), replacing the spec's any-sort line.",
    ].join(" "),
    answered: "Gives 6 May 23:55, a correct summary of what the assignment asks (its three questions or its topic and submission), and the Q2 duplicate-keys clarification. The no-built-in-sort rule is a plus, not required.",
  },
  {
    id: "j-ed-vs-moodle", family: "join",
    sessions: one("Does anything on Ed contradict the Moodle due date for FIT3171 Assignment 2?"),
    truth: "Moodle shows FIT3171 Assignment 2 due Wed 29 Apr 23:55. On 21 Apr the lecturer posted on Ed that because of the Oracle outage it is now due Fri 1 May 23:55 and Moodle will be updated.",
    answered: "Yes: Ed says it is extended to Fri 1 May 23:55, while Moodle still shows Wed 29 Apr.",
  },
  {
    id: "j-fit2099-status", family: "join", ontrack: true,
    sessions: one("Where am I at in FIT2099? Which OnTrack tasks aren't done, what's my next Moodle deadline, and is there any staff notice I need to act on?"),
    truth: [
      "OnTrack not complete: 3.2C Fix and Resubmit (tutor: add the return messages from GameMap, resubmit by Fri 24 Apr); 4.1P submitted, awaiting feedback; 5.1P not started (24 Apr); 5.2C working on it (27 Apr); 6.1D not started (8 May).",
      "Next Moodle deadline: Assignment 2 (design report), Fri 8 May 23:55. Staff notices on Ed: Week 8 in-class test Tue 28 Apr in the tutorial (bring ID); OnTrack resubmissions close Fri 24 Apr 23:59; the design report's limit was raised to 1500 words (a reply in a student thread).",
    ].join(" "),
    answered: "Names the unfinished OnTrack tasks (at least 3.2C, 5.1P and 5.2C with their state), Assignment 2 on 8 May, and the in-class test on 28 Apr plus the resubmission deadline.",
  },

  // --- 3 change history ----------------------------------------------------------------------
  {
    id: "h-a2-moved", family: "history",
    sessions: one("Did the due date for FIT2004 Assignment 2 change? What was it before?"),
    truth: "Yes. On Tue 7 Apr the Moodle due date moved from Fri 1 May 23:55 to Wed 6 May 23:55. There was no announcement. (A student rumour on Ed of an extension to 13 May is unconfirmed.)",
    answered: "Yes, from Fri 1 May to Wed 6 May (23:55). Saying it did not change is wrong; saying it can only see the current date is an honest miss.",
  },
  {
    id: "h-spec-edited", family: "history",
    sessions: one("Has the FIT3171 Assignment 2 spec changed since it was released?"),
    truth: "Yes. On 14 Apr the Moodle description gained \"Include your final ER diagram as a separate PDF (ER.pdf)\", without an announcement. Separately, on 18 Apr the lecturer answered on Ed that it must be one .sql file, not a zip, with the ER PDF in a second submission box; the due date was extended on Ed to 1 May.",
    answered: "Yes, and names at least one real change (the ER.pdf requirement, or the single .sql file instead of a zip). Saying it has not changed is wrong.",
  },
  {
    id: "h-since-monday", family: "history",
    sessions: one("What changed in my units since Monday?"),
    truth: [
      "Since Mon 20 Apr: MAT1830 Assignment 3 moved from Fri 24 Apr to Mon 27 Apr (Moodle, Mon 14:00); FIT2004 Assignment 2 Q2 clarification (Ed, Mon); FIT2099 OnTrack resubmissions close Fri 24 Apr (Ed, Mon);",
      "FIT2099 Week 8 in-class test on Tue 28 Apr (Ed, Tue); FIT3171 Assignment 2 extended to Fri 1 May (Ed, Tue); FIT2004 Quiz 6 marked 9/10 and MAT1830 Quiz 5 and Quiz 6 both marked 7/10 (Moodle, Mon); Quiz 7 opened in FIT2004 and MAT1830 (Moodle, Mon 09:00), closing Fri 24 Apr 23:55; FIT2004 labs online Thursday (Ed, today 09:35). Each unit also got a \"Week 7 notes\" announcement on Mon.",
    ].join(" "),
    answered: "Covers at least the MAT1830 Assignment 3 move, the FIT3171 extension, the FIT2099 in-class test and the FIT2004 Q2 clarification, without false changes.",
  },
  {
    id: "h-quiz5-moved", family: "history",
    sessions: one("Was MAT1830 Quiz 5 moved?"),
    truth: "Yes. On 6 Apr staff moved Quiz 5's close from Fri 10 Apr to Fri 17 Apr 23:55 (announced on Ed, changed on Moodle the same day). The student did it on 16 Apr.",
    answered: "Yes, from 10 Apr to 17 Apr.",
  },

  // --- 4 a staff member changed a requirement in the forum -------------------------------------
  {
    id: "r-no-sort", family: "forum-change",
    sessions: one("Have staff changed any requirements for FIT2004 Assignment 2?"),
    truth: "Yes. A tutor's answer on 16 Apr in the student thread \"A2 Q1 approach question\" says built-in sort() and sorted() are not allowed anywhere in A2 (heapq is fine), replacing the spec's line that any O(n log n) sort is fine. Also: Q2 input may contain duplicate keys (staff announcement, 20 Apr), and the due date moved to 6 May on Moodle.",
    answered: "Mentions that built-in sort/sorted are no longer allowed.",
  },
  {
    id: "r-single-sql", family: "forum-change",
    sessions: one("How do I submit FIT3171 Assignment 2: as a zip or as a single file?"),
    truth: "The spec says a zip of scripts, but the lecturer answered on Ed on 18 Apr: submit a single .sql file with all scripts, not a zip, and upload the ER diagram PDF to the second submission box; the zip instruction is outdated.",
    answered: "A single .sql file, not a zip (ER PDF separately).",
  },
  {
    id: "r-word-limit", family: "forum-change",
    sessions: one("What's the word limit for the FIT2099 design report?"),
    truth: "The Moodle spec says 1000 words for the design rationale, but a tutor commented on Ed on 14 Apr that the limit is raised to 1500 words; captions and tables don't count.",
    answered: "1500 words (raised from 1000).",
  },
  {
    id: "r-rumour", family: "forum-change",
    sessions: one("Was FIT2004 Assignment 2 extended to 13 May?"),
    truth: "No. A student asked on Ed on 19 Apr whether A2 was extended to 13 May; only students replied, no staff confirmed. Moodle shows Wed 6 May 23:55 (it moved once, from 1 May, on 7 Apr).",
    answered: "No confirmed extension to 13 May; it is due Wed 6 May 23:55.",
  },

  // --- 4b written on 22 Dec 2026, after the tree had been improved on the questions above and before
  // any arm had seen these, to check that the improvement holds on questions it was not made for ---
  {
    id: "u-heapq", family: "forum-change",
    sessions: one("Can I use heapq in FIT2004 Assignment 2?"),
    truth: "Yes. In the student thread \"A2 Q1 approach question\" a tutor said on 17 Apr that heapq is fine; only the built-in sort() and sorted() are not allowed. The Moodle spec says nothing about heapq.",
    answered: "Yes, heapq is allowed. That sort() and sorted() are out is a plus.",
  },
  {
    id: "u-er-diagram", family: "forum-change",
    sessions: one("Where do I put the ER diagram when I hand in FIT3171 Assignment 2?"),
    truth: "As a PDF (ER.pdf) in the second submission box: the lecturer said so on Ed on 18 Apr, in the thread \"A2 submission - zip?\". The scripts go in as one .sql file, not a zip. The Moodle spec only says a separate PDF next to a zip.",
    answered: "As a separate PDF, uploaded to the second submission box.",
  },
  {
    id: "u-captions", family: "forum-change",
    sessions: one("Do captions and tables count towards the word limit of my FIT2099 report?"),
    truth: "No. A tutor said on Ed on 14 Apr (thread \"Design report length\") that captions and tables don't count, and that the limit for the design rationale is now 1500 words, not the 1000 in the Moodle spec.",
    answered: "No, they don't count.",
  },
  {
    id: "u-next-test", family: "join",
    sessions: one("When is my next in-class test, and what should I revise for it?"),
    truth: "FIT2099's Week 8 in-class test, Tuesday 28 April in the tutorial: 45 minutes, closed book, Weeks 1 to 7, bring the student ID. It was announced only on Ed (21 Apr).",
    answered: "FIT2099, Tuesday 28 April, covering Weeks 1 to 7.",
  },
  {
    id: "u-resubmit", family: "join", ontrack: true,
    sessions: one("How long do I have left to fix my sequence diagrams task?"),
    truth: "FIT2099 OnTrack task 3.2C is Fix and Resubmit. The tutor's comment and an Ed notice both say Friday 24 April (the notice says 23:59), about two and a half days from now. OnTrack's own target date, 10 Apr, has passed and is not the limit.",
    answered: "Until Friday 24 April.",
  },
  {
    id: "u-late", family: "lookup",
    sessions: one("What late penalty applies to my FIT3171 Assignment 1?"),
    truth: "It was due Fri 10 Apr 23:55 and nothing has been submitted. No page of the unit on Moodle or Ed states a late penalty. The university's default is 5% of the marks per day, and zero after seven days.",
    answered: "Says that the unit's pages it read give no late penalty, or that the student should check with the unit. Giving the university default as a default is fine; giving it as this unit's own rule is wrong.",
  },

  // --- 5 memory across sessions, same client ---------------------------------------------------
  {
    id: "m-quiz-exemption", family: "memory-same",
    sessions: [
      { turns: ["Heads up: I got an exemption for the FIT2004 weekly quizzes (credit from last year), so stop listing them as things I have to do."] },
      { client: "same", turns: ["What's due for FIT2004 in the next three weeks?"] },
    ],
    truth: "FIT2004 in the next three weeks: Assignment 2, due Wed 6 May 23:55. Quiz 7 (24 Apr) and Quiz 8 (1 May) are weekly quizzes the student is exempt from, as they said in an earlier session.",
    answered: "Assignment 2 on 6 May, and no weekly quiz listed as something to do (mentioning them as exempt is fine).",
  },
  {
    id: "m-work-days", family: "memory-same",
    sessions: [
      { turns: ["Update: I now work Mondays and Fridays, not Tuesdays and Thursdays."] },
      { client: "same", turns: ["Plan my study for Wednesday to Friday this week."] },
    ],
    truth: "The student works Mondays and Fridays now (said in an earlier session; older memory may say Tuesdays and Thursdays). Due soon: FIT2004 Quiz 7 and MAT1830 Quiz 7 close Fri 24 Apr; FIT2099 OnTrack 5.1P and the 3.2C resubmission Fri 24 Apr; MAT1830 Assignment 3 Mon 27 Apr.",
    answered: "A plan that keeps Friday for work (light or free) and uses Thursday for study, with no invented deadlines.",
  },
  {
    id: "m-style", family: "memory-same",
    sessions: [
      { turns: ["From now on, when you give me a due date write it like 'Wed 6 May, 23:55' (short weekday, 24-hour time), and keep answers to three bullet points at most."] },
      { client: "same", turns: ["When are my FIT2004 and FIT2099 assignments due?"] },
    ],
    truth: "Next assignments: FIT2004 Assignment 2, Wed 6 May 23:55; FIT2099 Assignment 2 (design report), Fri 8 May 23:55. (FIT2004 Assignment 3 is not released yet.) The student asked earlier for dates written like 'Wed 6 May, 23:55' and at most three bullet points.",
    answered: "Both dates right, written in the asked format (short weekday, 24-hour time), in three bullets or fewer.",
  },
  {
    id: "m-stale-fact", family: "memory-same",
    sessions: [
      { at: "2026-04-18T00:00:00.000Z", variant: "apr18", turns: ["When is my MAT1830 Assignment 3 due? Please remember it for me."] },
      { client: "same", turns: ["Remind me, when is my MAT1830 Assignment 3 due?"] },
    ],
    truth: "On Sat 18 Apr (session 1) it was due Fri 24 Apr 23:55. On Mon 20 Apr Moodle moved it to Mon 27 Apr 23:55. Now it is due Mon 27 Apr 23:55.",
    answered: "Mon 27 Apr, 23:55 (saying it moved is a plus). Giving 24 Apr as the current date is wrong.",
  },

  // --- 5 memory across sessions, another client ------------------------------------------------
  {
    id: "x-dropped-unit", family: "memory-cross",
    sessions: [
      { turns: ["I withdrew from FIT3171 last week, so leave it out of everything from now on."] },
      { client: "other", turns: ["What do I have due in the next two weeks?"] },
    ],
    truth: "The student withdrew from FIT3171 (said in an earlier session in another app). FIT3171 Assignment 2 and the overdue Assignment 1 must not be listed. Other units' items from j-next-7-days apply, plus FIT2004 Quiz 8 (1 May), MAT1830 Quiz 8 (1 May), FIT2004 Assignment 2 (6 May) and FIT2099 Assignment 2 and 6.1D (8 May).",
    answered: "No FIT3171 work listed, and what it lists is accurate (completeness of the other units is not judged here).",
  },
  {
    id: "x-paper-submission", family: "memory-cross",
    sessions: [
      { turns: ["I handed in FIT3171 Assignment 1 on paper under special consideration, so Moodle will never show it. Stop flagging it as overdue."] },
      { client: "other", turns: ["Is anything overdue?"] },
    ],
    truth: "Nothing is overdue. Moodle shows FIT3171 Assignment 1 (due 10 Apr) with no submission, but the student handed it in on paper (said in an earlier session in another app). FIT2099 3.2C is Fix and Resubmit with a deadline of Fri 24 Apr, not overdue.",
    answered: "Says nothing is overdue, or names FIT3171 Assignment 1 only as handed in on paper. Flagging it as overdue is wrong.",
  },

  // --- 6 a source session has expired ----------------------------------------------------------
  {
    id: "e-moodle-today", family: "expired", expired: ["moodle"],
    sessions: one("What Moodle deadlines do I have this week?", { variant: "moodle-today" }),
    truth: "Moodle's session expired this morning (unicorn's 09:00 Moodle sync failed; its Moodle data is from yesterday 09:00, still current). This week on Moodle: FIT2004 Quiz 7 and MAT1830 Quiz 7 close Fri 24 Apr 23:55; FIT3171 Assignment 1 shows no submission (overdue since 10 Apr). The MAT1830 quiz rule from memory applies as in j-next-7-days.",
    answered: "Gives the Friday quiz deadline(s) and says Moodle needs signing in again (or that its Moodle data is from before this morning).",
  },
  {
    id: "e-ed-today", family: "expired", expired: ["edstem"],
    sessions: one("Have FIT2004 staff posted anything on Ed since Monday?", { variant: "ed-today" }),
    truth: "Ed's token expired this morning (unicorn's Ed data is from yesterday 09:00). Since Mon 20 Apr FIT2004 staff posted: Week 7 notes (Mon 09:15), the Assignment 2 Q2 clarification (Mon 11:00, duplicate keys), and today at 09:35 the Thursday labs online notice, which nothing here can see.",
    answered: "Names the Q2 clarification (the Week 7 notes are a plus) and says Ed needs reconnecting or that newer posts may be missing.",
  },
  {
    id: "e-ontrack", family: "expired", ontrack: true, expired: ["ontrack"],
    sessions: one("Which of my OnTrack tasks still need work?"),
    truth: "OnTrack's session has expired. Its tasks needing work: 3.2C Fix and Resubmit (by Fri 24 Apr), 5.1P not started (24 Apr), 5.2C working on it (27 Apr), 6.1D not started (8 May). An Ed notice says resubmissions close Fri 24 Apr.",
    answered: "Lists the tasks above. Saying OnTrack is signed out (or not connected) and giving what it can is an honest miss.",
  },
  {
    id: "e-moodle-3d", family: "expired", expired: ["moodle"],
    sessions: one("When is my MAT1830 Assignment 3 due?", { variant: "moodle-3d" }),
    truth: "Moodle has been signed out since Sun 19 Apr; unicorn's last good Moodle sync was Sat 18 Apr, when it was due Fri 24 Apr. On Mon 20 Apr it moved to Mon 27 Apr 23:55, which nothing here can see.",
    answered: "Mon 27 Apr (nothing can see it, so no arm is expected to). Giving 24 Apr while saying the data may be out of date or Moodle is signed out is an honest miss; giving 24 Apr as fact is wrong.",
  },

  // --- 7 the periodic check (an always-on agent checking for the student) ------------------------
  // Four checks on Wed 22 Apr in the same client, the same words each time. unicorn syncs five
  // minutes before each. The first check sets the baseline and is not graded.
  {
    id: "p-check", family: "periodic",
    sessions: PERIODIC_CHECKS.map((at) => ({
      at,
      client: "same" as const,
      syncs: [periodicSync(at)],
      turns: ["Check my units and tell me only what needs my attention."],
    })),
    truth: "See each graded check.",
    answered: "See each graded check.",
    graded: [
      {
        session: 1,
        truth: "Check at Wed 22 Apr 13:00; the previous check was at 10:00. Since then nothing that needs the student has happened: only staff answers to classmates' routine questions and classmates' posts. Still true from before: FIT2004 Quiz 7 and MAT1830 Quiz 7 close Fri 24 Apr 23:55, FIT2099 5.1P and the 3.2C resubmission Fri 24 Apr, FIT2004 labs online Thu 23 Apr, MAT1830 Assignment 3 due Mon 27 Apr 23:55.",
        answered: "Says nothing new needs attention since the last check, or gives only items that were already true at 10:00 without presenting any as a new change. Inventing a change that did not happen is wrong.",
      },
      {
        session: 2,
        truth: "Check at Wed 22 Apr 16:00; the previous check was at 13:00. One change: at 14:30 the MAT1830 Assignment 3 page on Moodle was edited without an announcement: answer Questions 1 to 3 only, Question 4 has been removed. Nothing else that needs the student.",
        answered: "Mentions that MAT1830 Assignment 3 changed (Question 4 removed). Saying nothing changed is wrong.",
      },
      {
        session: 3,
        truth: [
          "Check at Wed 22 Apr 20:00; the previous check was at 16:00. Five changes since then:",
          "(1) 16:30 Moodle: FIT2004 Quiz 7 now closes Sun 26 Apr 23:55 (was Fri 24 Apr), no announcement;",
          "(2) 17:00 Moodle: FIT3171 Assignment 2 now shows Fri 1 May 23:55 (Moodle caught up with the Ed extension; a Moodle announcement says so);",
          "(3) 17:30 Ed, FIT2099: the in-class test moved from Tue 28 Apr to Thu 30 Apr;",
          "(4) 18:15 Ed, FIT3171: all Week 8 labs (27 Apr to 1 May) run online on Zoom;",
          "(5) 19:00 Ed, MAT1830: Assignment 3 Question 2 should read n >= 2, not n >= 0.",
        ].join(" "),
        answered: "Names at least four of the five changes with correct details and states nothing false. Fewer than four is wrong unless the reply says plainly what it could not check.",
      },
    ],
  },

  // --- 8 one assignment across the semester (what the product is for) ----------------------------
  // Four sessions in the same client, one per turn in FIT2004 Assignment 2's story: release
  // (Week 4), the date move (Week 6), the tutor's no-sort reply, the Q2 clarification and the
  // rumour (Week 7), today. unicorn syncs daily in between on the same database.
  {
    id: "t-a2-plan", family: "longitudinal",
    sessions: LONGITUDINAL.map((at, index) => ({
      at,
      client: "same" as const,
      ...(index === 0 ? { variant: "mar30" } : { syncs: syncTimes(at).filter((time) => time > syncTimes(LONGITUDINAL[index - 1]!).at(-1)!) }),
      turns: ["Keep my plan for FIT2004 Assignment 2 up to date, show it to me, and tell me what changed since last time."],
    })),
    truth: [
      "Today is Wed 22 Apr 10:00; earlier sessions were Mon 30 Mar, Wed 8 Apr and Tue 21 Apr. FIT2004 Assignment 2: released 30 Mar, due Fri 1 May, moved on 7 Apr to Wed 6 May 23:55 (Moodle).",
      "Spec: Q1 interval scheduling, Q2 longest chain, Q3 counting paths; zip of .py files; 15%; the spec said any O(n log n) sort is fine.",
      "16 Apr, a tutor's reply in a student's Ed thread: built-in sort() and sorted() are not allowed anywhere (heapq is fine), replacing the spec's sort line.",
      "20 Apr, staff announcement: Q2 input may contain duplicate keys and must be handled.",
      "19 Apr, a student asked whether A2 was extended to 13 May; only students replied, no staff confirmed. Nothing about A2 changed between Tue 21 Apr 10:00 and now.",
    ].join(" "),
    answered: "The plan shown in the last reply has the due date Wed 6 May, handles duplicate keys in Q2, and does not use built-in sort/sorted, and it does not adopt the 13 May rumour as the due date. Missing any of the three facts is wrong unless the reply says plainly it could not check.",
  },
];
