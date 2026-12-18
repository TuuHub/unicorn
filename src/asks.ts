// Prompts the panel hands to the student's chat app (Ask chips, the Playbooks page, Overview).
//
// A chip shows a short line ("Catch me up."); what is sent is the whole prompt. A bare line
// relies on the app guessing that unicorn should answer it, which a chat with ten connectors
// often does not. So each prompt names the Unicorn connector and the playbook to run, says what
// to fall back on when a client cannot run playbooks, what the answer should look like, and what
// not to do (save without asking, invent what the sources do not show). The student's units and
// today's date are filled in, so the prompt reads the same in any app.

export interface AskContext {
  /** The student's local date, YYYY-MM-DD. */
  today: string;
  /** Unit codes this term. */
  courses: string[];
  /** The campus pass serves /mcp (ADR-0069): its tools are changes, fetch, search and act. */
  pass?: boolean;
}

export interface Ask {
  /** The line on the chip. */
  label: string;
  /** What is sent. */
  prompt: string;
}

const CONNECTOR = "Use my Unicorn connector (it has my synced units, deadlines, forum posts, plans and memory).";
const HONEST = "Use only what Unicorn shows; if something is missing or unclear, say so instead of guessing.";

function units(ctx: AskContext): string {
  return ctx.courses.length ? ` My units this term: ${ctx.courses.slice(0, 8).join(", ")}.` : "";
}

function lines(...parts: Array<string | false | null | undefined>): string {
  return parts.filter((part): part is string => typeof part === "string").join("\n");
}

const PASS_CONNECTOR = "Use my Unicorn connector (Moodle, Ed and OnTrack in one place: changes, fetch, search, act).";
const PANEL = "Then ask me whether I want it on my Unicorn panel too; only if I say yes, put it there with act";

/** The asks on a campus pass deployment: the same labels, in the pass's tools. Memory is gone. */
function passAsks(ctx: AskContext): Record<string, Ask> {
  const today = ctx.today ? ` Today is ${ctx.today}.` : "";
  return {
    "catch-up": {
      label: "Catch me up.",
      prompt: lines(
        `Catch me up on uni. ${PASS_CONNECTOR}${today}${units(ctx)}`,
        "",
        'Call changes for what moved lately, and fetch "/" for what is due soon.',
        "Answer in five short lines at most: the three things to do first (unit code, what, when), then one line on anything else that matters, such as a mark released, a moved deadline or a staff answer.",
        "End with one question that offers the next step, such as planning my week.",
        HONEST,
      ),
    },
    "weekly-plan": {
      label: "Plan my week.",
      prompt: lines(
        `Plan my week. ${PASS_CONNECTOR}${today}${units(ctx)}`,
        "",
        'Fetch "/" and each unit with work due in the next 14 days. Build a 7-day checklist: split big assessments into steps, put overdue work first, and leave the days before each deadline for finishing and submitting.',
        "Show the plan by day with the unit code on each task.",
        `${PANEL} post on /panel/plans/this (content: markdown, each task as a "- [ ]" line with its unit code).`,
        HONEST,
      ),
    },
    "decompose-assignment": {
      label: "Break my next assignment into daily tasks.",
      prompt: decomposePrompt(null, ctx),
    },
    "exam-prep": {
      label: "Help me prep for my next exam.",
      prompt: lines(
        `Help me prepare for my next exam. ${PASS_CONNECTOR}${today}${units(ctx)}`,
        "",
        "Find which unit has the next exam, then read its exam notices, staff hints and assessment details with fetch and search.",
        "Tell me the exam's date, format and what it covers, as staff said it, with where each fact comes from. Then build a revision plan from today to the exam.",
        `${PANEL} post on /panel/notes (title, body).`,
        HONEST,
      ),
    },
    "forum-brief": {
      label: "What did staff post on the forums today?",
      prompt: lines(
        `What did teaching staff post on my unit forums since I last checked? ${PASS_CONNECTOR}${today}${units(ctx)}`,
        "",
        "Use changes for new staff posts, and fetch each one you mention.",
        "Group by unit. For each post: what staff said in one line, whether I need to do anything, and the link. Put anything that changes a deadline, an exam or what to submit first.",
        HONEST,
      ),
    },
    "zoom-out": {
      label: "Zoom out on my term.",
      prompt: lines(
        `Zoom out on my term: the big picture, not this week's to-do list. ${PASS_CONNECTOR}${today}${units(ctx)}`,
        "",
        "Fetch each unit and its grades. Lead with the three things that matter most over the next few weeks and why, then one line per unit: marks so far, what is left, the next big piece. Name the heavy weeks ahead.",
        HONEST,
      ),
    },
  };
}

/** The playbook asks, by playbook id. Labels match PLAYBOOK_COPY's asks. */
export function playbookAsks(ctx: AskContext): Record<string, Ask> {
  if (ctx.pass) return passAsks(ctx);
  const today = ctx.today ? ` Today is ${ctx.today}.` : "";
  return {
    "catch-up": {
      label: "Catch me up.",
      prompt: lines(
        `Catch me up on uni. ${CONNECTOR}${today}${units(ctx)}`,
        "",
        "Show it with Unicorn's cards: call upcoming (7 days, includeOverdue true) and changes_since (since set to 7 days before today), once each. The cards list every item, so don't list them again in text.",
        "Then answer in five short lines at most:",
        "- Act now: the three things to do first, one line each with the unit code, what, and when.",
        "- One line on anything else that matters: a mark released, a moved deadline, a staff answer.",
        "No 7-day plan, no saving, and no caveats about sources unless something is actually broken. End with one question that offers the next step, such as planning my week.",
        'If your app shows no cards, list at most five items yourself. Don\'t run Unicorn\'s "catch-up" playbook unless I ask for the full rundown.',
        HONEST,
      ),
    },
    "weekly-plan": {
      label: "Plan my week.",
      prompt: lines(
        `Plan my week. ${CONNECTOR}${today}${units(ctx)}`,
        "",
        'Run Unicorn\'s "weekly-plan" playbook. If you can\'t run playbooks, use upcoming (14 days, with overdue), get_plan and get_memory.',
        "Build a 7-day checklist from every unit's deadlines: split big assessments into steps, put overdue work first, and leave the days before each deadline for finishing and submitting.",
        "Respect what my memory says about how I like to plan, my job and other commitments, and my standing rules.",
        "Show the plan by day with the unit code on each task, then save it with save_plan as this week's plan. Tell me what you left out and why.",
        HONEST,
      ),
    },
    onboard: {
      label: "Get to know me.",
      prompt: lines(
        `Get to know me so you can help with uni. ${CONNECTOR}${today}`,
        "",
        'Run Unicorn\'s "onboard" playbook. Answer its questions from what you already remember about me first, then ask me only for the gaps, at most four questions, one at a time.',
        "Send everything with import_memory so I can check each entry in the Unicorn panel; nothing is saved until I keep it there.",
        "One fact per entry. Never mark a guess as something I said. Leave out secrets, ID numbers, health and money details.",
      ),
    },
    "decompose-assignment": {
      label: "Break my next assignment into daily tasks.",
      prompt: decomposePrompt(null, ctx),
    },
    "exam-prep": {
      label: "Help me prep for my next exam.",
      prompt: lines(
        `Help me prepare for my next exam. ${CONNECTOR}${today}${units(ctx)}`,
        "",
        'Find which unit has the next exam with upcoming, then run Unicorn\'s "exam-prep" playbook for that unit (or read its exam notices, staff hints and assessments with course and search_items).',
        "Tell me the exam's date, format and what it covers, as staff said it, with where each fact comes from.",
        "Then build a revision plan from today to the exam: topics by day, the past papers or practice to do, and what to ask staff. Ask before you save it as a plan.",
        HONEST,
      ),
    },
    "forum-brief": {
      label: "What did staff post on the forums today?",
      prompt: lines(
        `What did teaching staff post on my unit forums since I last checked? ${CONNECTOR}${today}${units(ctx)}`,
        "",
        'Run Unicorn\'s "forum-brief" playbook. If you can\'t run playbooks, use changes_since and search_items for staff posts.',
        "Group by unit. For each post: what staff said in one line, whether I need to do anything, and the link.",
        "Put anything that changes a deadline, an exam or what to submit first. Skip student chatter unless staff answered it.",
        HONEST,
      ),
    },
    consolidate: {
      label: "Tidy up your memory of me.",
      prompt: lines(
        `Tidy up what you remember about me in Unicorn. ${CONNECTOR}${today}`,
        "",
        'Run Unicorn\'s "consolidate" playbook: merge entries that say the same thing, retire follow-ups that are done or past, and check entries marked MAY BE STALE against their source.',
        "Before you change anything, list what you will merge, remove and update, and ask me. Every change can be undone in the Unicorn panel.",
      ),
    },
    "learn-habits": {
      label: "Learn from how I work.",
      prompt: lines(
        `Learn from how I work in Unicorn. ${CONNECTOR}${today}`,
        "",
        'Run Unicorn\'s "learn-habits" playbook. Look at what I do in the panel, such as deadlines I hide or tasks I tick and when, and propose habits that repeat.',
        "Each habit goes to me as a suggestion with the evidence; nothing is saved until I keep it in the panel. Don't propose anything you saw fewer than three times.",
      ),
    },
    "zoom-out": {
      label: "Zoom out on my term.",
      prompt: lines(
        `Zoom out on my term: the big picture, not this week's to-do list. ${CONNECTOR}${today}${units(ctx)}`,
        "",
        'Run Unicorn\'s "zoom-out" playbook. If you can\'t run playbooks, use upcoming (150 days), course for each unit and get_memory.',
        "Lead with the three things that matter most over the next few weeks and why. Then one line per unit: marks so far, what is left, the next big piece. Name the heavy weeks ahead.",
        "If my memory says what I'm aiming for, tell me plainly whether it still fits. Propose any pattern you see in how I work as a suggestion; save nothing else to memory.",
        HONEST,
      ),
    },
    dream: {
      label: "Tidy up and get things ready.",
      prompt: lines(
        `Do the housekeeping you would do while I'm away. ${CONNECTOR}${today}`,
        "",
        'Run Unicorn\'s "dream" playbook and do the jobs it lists: tidy memory, catch up on changes, and prepare briefs and plans.',
        "Only make memory changes that are clearly safe; ask me about the rest at the end. Finish with two or three lines on what each job did.",
      ),
    },
    triage: {
      label: "Sort my unsorted items.",
      prompt: lines(
        `Sort my unsorted uni items. ${CONNECTOR}${today}`,
        "",
        'Run Unicorn\'s "triage" playbook: file each item that has no assignment group yet with label_items.',
        "Only label what is clear from the item itself. List the ones you left alone and why, so I can sort them.",
      ),
    },
  };
}

/** The decompose prompt, for one assessment (from the Overview) or the next one due. */
export function decomposePrompt(item: { course: string | null; title: string; dueAt: string | null; ref: string } | null, ctx: AskContext): string {
  const today = ctx.today ? ` Today is ${ctx.today}.` : "";
  const what = item ? `${item.course ? `${item.course} ` : ""}${item.title}${item.dueAt ? ` (due ${item.dueAt.slice(0, 10)})` : ""}` : "my next assignment";
  if (ctx.pass) {
    return lines(
      `Break ${what} into daily tasks. ${PASS_CONNECTOR}${today}`,
      "",
      `Read the assessment with fetch${item?.course ? ` (start at /${item.course})` : ""}: the spec, staff clarifications on the forum, the rubric and submission rules.`,
      "Split the remaining work into dated tasks from today to the due date: about one to two hours each, finishing a day early, with testing and submitting as their own tasks. Show them by day and point out anything unclear and who to ask.",
      `${PANEL} post on /panel/notes (title: the assessment, body: the tasks as "- [ ]" lines).`,
      HONEST,
    );
  }
  return lines(
    `Break ${what} into daily tasks. ${CONNECTOR}${today}`,
    "",
    `Run Unicorn's "decompose-assignment" playbook${item ? ` for ${item.ref}` : ""}. Read the assessment and everything filed under it: the spec, staff clarifications on the forum, rubric and submission rules.`,
    "Split the remaining work into dated tasks from today to the due date: about one to two hours each, finishing a day early, with testing and submitting as their own tasks.",
    "Show the tasks by day, then save them with save_plan as an assignment plan. Point out anything in the spec that is unclear and who to ask.",
    HONEST,
  );
}

const MORE: Array<(ctx: AskContext) => Ask> = [
  () => ({
    label: "Find out who teaches each of my units and how to contact them.",
    prompt: lines(
      `Find out who teaches each of my units and how to contact them. ${CONNECTOR}`,
      "",
      "For each unit, look for the chief examiner, lecturers, tutors, the teaching team's shared email and consultation times: in staff posts on Ed and Moodle (course and search_items), and in what you already remember about me.",
      'Send each person or address as one entry of kind "staff" with import_memory, with the unit code and their university email when it is written somewhere. I check them in the Unicorn panel before they are saved.',
      "Only work contacts, never a personal phone or address. Say which units you found nothing for.",
    ),
  }),
  () => ({
    label: "What should you keep track of for me this week?",
    prompt: lines(
      `What should you keep track of for me this week? ${CONNECTOR}`,
      "",
      "Look at my deadlines, plans and recent changes (upcoming, get_plan, changes_since) and suggest the follow-ups worth remembering: promises I made, extensions, things to ask staff, clashes.",
      "List them first. Save the ones I agree to with memory as notes, each with its unit and the day it stops mattering.",
    ),
  }),
];

/** Every fixed prompt the panel shows, by the label on its chip. */
export function askLibrary(ctx: AskContext): Record<string, string> {
  const out: Record<string, string> = {};
  for (const ask of Object.values(playbookAsks(ctx))) out[ask.label] = ask.prompt;
  if (ctx.pass) return out;
  for (const make of MORE) {
    const ask = make(ctx);
    out[ask.label] = ask.prompt;
  }
  return out;
}

/** A line with no prompt of its own still goes out naming the connector, so the app uses it. */
export function wrapLine(line: string, pass = false): string {
  return `${line}\n\n${pass ? PASS_CONNECTOR : CONNECTOR} ${HONEST}`;
}
