// Prompts the panel hands to the student's chat app (Ask chips, Overview).
//
// A chip shows a short line ("Catch me up."); what is sent is the whole prompt. A bare line relies
// on the app guessing that unicorn should answer it, which a chat with ten connectors often does
// not. So each prompt names the Unicorn connector and its tools, what the answer should look like,
// and what not to do. The student's units and today's date are filled in, so the prompt reads the
// same in any app.

export interface AskContext {
  /** The student's local date, YYYY-MM-DD. */
  today: string;
  /** Unit codes this term. */
  courses: string[];
}

export interface Ask {
  /** The line on the chip. */
  label: string;
  /** What is sent. */
  prompt: string;
}

const CONNECTOR = "Use my Unicorn connector (Moodle, Ed and OnTrack in one place: changes, fetch, search, act).";
const HONEST = "Use only what Unicorn shows; if something is missing or unclear, say so instead of guessing.";

function lines(...parts: string[]): string {
  return parts.join("\n");
}

function today(ctx: AskContext): string {
  return ctx.today ? ` Today is ${ctx.today}.` : "";
}

function units(ctx: AskContext): string {
  return ctx.courses.length ? ` My units this term: ${ctx.courses.slice(0, 8).join(", ")}.` : "";
}

const keepOnMe = (section: string, how: string) => `Then ask me whether to keep it on my own page in Unicorn. Only if I say yes, put it there with act: ${how} /me, section "${section}", each task as a "- [ ]" line with its unit code.`;

export function catchUpAsk(ctx: AskContext): Ask {
  return {
    label: "Catch me up.",
    prompt: lines(
      `Catch me up on uni. ${CONNECTOR}${today(ctx)}${units(ctx)}`,
      "",
      "Call changes for what moved lately, and fetch /due for what is due soon.",
      "Answer in five short lines at most: the three things to do first (unit code, what, when), then one line on anything else that matters, such as a mark released, a moved deadline or a staff answer.",
      "End with one question that offers the next step, such as planning my week.",
      HONEST,
    ),
  };
}

export function planAsk(ctx: AskContext): Ask {
  return {
    label: "Plan my week.",
    prompt: lines(
      `Plan my week. ${CONNECTOR}${today(ctx)}${units(ctx)}`,
      "",
      "Fetch /me for how I like to plan and what is already planned, and /due for the next 14 days, then the pages it lists. Build a 7-day checklist: split big assessments into steps, put overdue work first, and leave the days before each deadline for finishing and submitting.",
      "Show the plan by day with the unit code on each task.",
      keepOnMe("This week", "edit"),
      HONEST,
    ),
  };
}

/** Break one assessment into tasks: the one the Overview names, or the next one due. */
export function decomposeAsk(item: { course: string | null; title: string; dueAt: string | null } | null, ctx: AskContext): Ask {
  const what = item ? `${item.course ? `${item.course} ` : ""}${item.title}` : null;
  return {
    label: what ? `Break ${what} into daily tasks.` : "Break my next assignment into daily tasks.",
    prompt: lines(
      `Break ${what ? `${what}${item?.dueAt ? ` (due ${item.dueAt.slice(0, 10)})` : ""}` : "my next assignment"} into daily tasks. ${CONNECTOR}${today(ctx)}`,
      "",
      `Read the assessment with fetch${item?.course ? ` (start at /${item.course})` : ""}: the spec, staff clarifications on the forum, the rubric and submission rules.`,
      "Split the remaining work into dated tasks from today to the due date: about one to two hours each, finishing a day early, with testing and submitting as their own tasks. Show them by day and point out anything unclear and who to ask.",
      keepOnMe("This week", "post"),
      HONEST,
    ),
  };
}

/** Every fixed prompt the panel shows, by the label on its chip. */
export function askLibrary(ctx: AskContext): Record<string, string> {
  const asks: Ask[] = [
    catchUpAsk(ctx),
    planAsk(ctx),
    decomposeAsk(null, ctx),
    {
      label: "Help me prep for my next exam.",
      prompt: lines(
        `Help me prepare for my next exam. ${CONNECTOR}${today(ctx)}${units(ctx)}`,
        "",
        "Find which unit has the next exam, then read its exam notices, staff hints and assessment details with fetch and search.",
        "Tell me the exam's date, format and what it covers, as staff said it, with where each fact comes from. Then build a revision plan from today to the exam.",
        HONEST,
      ),
    },
    {
      label: "What did staff post on the forums today?",
      prompt: lines(
        `What did teaching staff post on my unit forums since I last checked? ${CONNECTOR}${today(ctx)}${units(ctx)}`,
        "",
        "Use changes for new staff posts, and fetch each one you mention.",
        "Group by unit. For each post: what staff said in one line, whether I need to do anything, and the link. Put anything that changes a deadline, an exam or what to submit first.",
        HONEST,
      ),
    },
    {
      label: "Zoom out on my term.",
      prompt: lines(
        `Zoom out on my term: the big picture, not this week's to-do list. ${CONNECTOR}${today(ctx)}${units(ctx)}`,
        "",
        "Fetch each unit and its grades. Lead with the three things that matter most over the next few weeks and why, then one line per unit: marks so far, what is left, the next big piece. Name the heavy weeks ahead.",
        HONEST,
      ),
    },
    {
      label: "Get to know me.",
      prompt: lines(
        `Get to know me so you can help with uni. ${CONNECTOR}${today(ctx)}`,
        "",
        "Fetch /me to see what is there already. Start from what you remember about me, then ask me only for the gaps, at most four questions, one at a time: how I like to be helped, the marks I aim for, who I work with, and what else fills my week.",
        'Show me what you would keep, and only what I agree to goes on my own page with act: post /me, sections "Preferences", "Goals" and "Teammates". Leave out secrets, ID numbers, health and money details.',
      ),
    },
  ];
  return Object.fromEntries(asks.map((ask) => [ask.label, ask.prompt]));
}
