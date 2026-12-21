// The student's panel as part of the tree (ADR-0069, amendment 3). Some students would rather
// look at a page than scroll a chat, so the agent can put things there: a note, this week's plan,
// an answer to a message the student left it. It asks the student first, like any act.
//
//   /panel                    what is under it
//   /panel/notes              the notebook: notes and messages left for the agent
//   /panel/notes/<id>         one note
//   /panel/plans/<week>       a week's plan ("this", "next" or 2026-W51), markdown checklist
//
// act: post /panel/notes {title?, body}; reply /panel/notes/<id> {reply}; post /panel/plans/<week> {content}.

import { D1DoorRepository } from "../mcp/door-repository";
import { D1Notebook, NotebookError, noteHeading, type Note } from "../notebook";
import { isoWeek } from "../panel-campus";
import { errorResult, type ToolResult } from "./catalog-tools";

export interface PanelPathDeps {
  db: D1Database;
  /** Who writes: the agent's app name, shown on the panel. */
  actor: string;
  timeZone: string;
  /** The panel's address, so the agent can point the student to it. */
  panelUrl: string;
  now?: () => Date;
}

type Fields = Record<string, unknown>;

export const PANEL_CHILDREN = [
  "/panel/notes — the student's notebook on the panel: their notes, and messages they left for you (answer with act reply)",
  "/panel/plans/this — this week's plan on the panel (also next, or an ISO week like 2026-W51)",
];

export const PANEL_ACTS = [
  { action: "post", pattern: "/panel/notes", what: "Put a note on the student's panel.", fields: "body, title" },
  { action: "reply", pattern: "/panel/notes/:id", what: "Answer a message the student left for you on the panel.", fields: "reply" },
  { action: "post", pattern: "/panel/plans/:week", what: "Write the week's plan on the student's panel (replaces it).", fields: "content (markdown; tasks as - [ ] lines, with the unit code)" },
];

const WEEK = /^\d{4}-W\d{2}$/;

function text(value: string, structured: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text: value }], structuredContent: structured };
}

function weekOf(name: string, deps: PanelPathDeps): string | null {
  const now = deps.now ? deps.now() : new Date();
  if (name === "this") return isoWeek(now.toISOString(), deps.timeZone);
  if (name === "next") return isoWeek(new Date(now.getTime() + 7 * 86_400_000).toISOString(), deps.timeZone);
  return WEEK.test(name) ? name : null;
}

function noteLine(note: Note): string {
  const who = note.author === "you" ? "the student" : note.author;
  const state = note.forAgent ? (note.reply ? `answered by ${note.repliedBy}` : "WAITING for your answer") : `by ${who}`;
  return `/panel/notes/${note.id} — ${noteHeading(note)} (${state}, ${note.updatedAt.slice(0, 10)})`;
}

function noteText(note: Note): string {
  return [
    `# ${noteHeading(note)}`,
    `${note.forAgent ? "A message the student left for you" : `A note by ${note.author === "you" ? "the student" : note.author}`}, ${note.createdAt.slice(0, 10)}.`,
    note.body,
    note.reply ? `Answer (${note.repliedBy}, ${note.repliedAt?.slice(0, 10)}):\n${note.reply}` : note.forAgent ? 'Not answered yet: act reply on this path with {reply: "..."}.' : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** fetch for a /panel path; null when the path is not one. */
export async function fetchPanel(path: string, deps: PanelPathDeps): Promise<ToolResult | null> {
  if (path !== "/panel" && !path.startsWith("/panel/")) return null;
  const notebook = new D1Notebook(deps.db, deps.now);
  if (path === "/panel") return text(`The student's panel (${deps.panelUrl}). Paths under /panel:\n${PANEL_CHILDREN.join("\n")}`, { children: PANEL_CHILDREN });
  if (path === "/panel/notes") {
    const notes = await notebook.list({ limit: 30 });
    return text(notes.length ? `Notes on the panel, newest first:\n${notes.map(noteLine).join("\n")}` : "No notes on the panel yet.", {
      notes: notes.map((note) => ({ id: note.id, heading: noteHeading(note), author: note.author, forAgent: note.forAgent, answered: Boolean(note.reply), updatedAt: note.updatedAt })),
    });
  }
  const one = path.match(/^\/panel\/notes\/([^/]+)$/);
  if (one) {
    const note = await notebook.get(decodeURIComponent(one[1]!));
    return note ? text(noteText(note), { note }) : errorResult(`No note ${one[1]}. fetch /panel/notes lists them.`);
  }
  if (path === "/panel/plans") return text(`Plans by week:\n${PANEL_CHILDREN[1]}`, {});
  const plan = path.match(/^\/panel\/plans\/([^/]+)$/);
  if (plan) {
    const week = weekOf(plan[1]!, deps);
    if (!week) return errorResult('A plan path names a week: /panel/plans/this, /panel/plans/next or /panel/plans/2026-W51.');
    const saved = await new D1DoorRepository(deps.db).getPlan("weekly", week);
    return text(saved ? `# Plan for ${week}\n\n${saved.content}` : `No plan for ${week} on the panel yet.`, { week, plan: saved });
  }
  return errorResult(`No path ${path}. Under /panel:\n${PANEL_CHILDREN.join("\n")}`);
}

/** act on a /panel path; null when the path is not one. */
export async function actPanel(input: { action: string; path: string; fields: Fields; preview: boolean }, deps: PanelPathDeps): Promise<ToolResult | null> {
  const { action, path, fields } = input;
  if (path !== "/panel" && !path.startsWith("/panel/")) return null;
  const str = (key: string) => (typeof fields[key] === "string" ? (fields[key] as string).trim() : "");
  const show = (what: string, shown: string) =>
    text(`Preview only: nothing was written. ${what} It shows on the student's panel (${deps.panelUrl}) as:\n\n${shown}`, {
      preview: true,
      action,
      path,
      source: "panel",
    });
  try {
    if (action === "post" && path === "/panel/notes") {
      const body = str("body");
      if (!body) return errorResult("A note needs body (and may have title).");
      if (input.preview) return show("A new note.", [str("title"), body].filter(Boolean).join("\n\n"));
      const note = await new D1Notebook(deps.db, deps.now).create({ title: str("title"), body, author: deps.actor });
      return text(`Put on the panel: ${deps.panelUrl}notes/ (/panel/notes/${note.id}).`, { written: true, path: `/panel/notes/${note.id}`, id: note.id });
    }
    const reply = path.match(/^\/panel\/notes\/([^/]+)$/);
    if (action === "reply" && reply) {
      const answer = str("reply") || str("body");
      if (!answer) return errorResult("A reply needs reply.");
      const notebook = new D1Notebook(deps.db, deps.now);
      const note = await notebook.get(decodeURIComponent(reply[1]!));
      if (!note) return errorResult(`No note ${reply[1]}. fetch /panel/notes lists them.`);
      await notebook.answer(note.id, answer, deps.actor);
      return text(`Answered on the panel, under "${noteHeading(note)}".`, { written: true, path, id: note.id });
    }
    const plan = path.match(/^\/panel\/plans\/([^/]+)$/);
    if (action === "post" && plan) {
      const week = weekOf(plan[1]!, deps);
      if (!week) return errorResult("A plan path names a week: /panel/plans/this, /panel/plans/next or /panel/plans/2026-W51.");
      const content = str("content") || str("body");
      if (!content) return errorResult("A plan needs content: markdown, tasks as - [ ] lines.");
      if (input.preview) return show(`This replaces the plan for ${week}.`, content);
      const plans = new D1DoorRepository(deps.db);
      const before = await plans.getPlan("weekly", week);
      await plans.savePlan("weekly", week, content);
      const replaced = before && before.content !== content ? `\n\nIt replaced this one. Put it back if the student wants it:\n${before.content}` : "";
      return text(`The plan for ${week} is on the panel (This week's plan on the Overview).${replaced}`, { written: true, path: `/panel/plans/${week}`, week });
    }
  } catch (error) {
    if (error instanceof NotebookError) return errorResult(error.message);
    throw error;
  }
  const where = PANEL_ACTS.map((route) => `${route.action} ${route.pattern} — ${route.what} Fields: ${route.fields}.`).join("\n");
  return errorResult(`On the panel, act works as:\n${where}`);
}
