// /me: the student's own page as part of the tree. An agent reads it on every front page and at
// /me, and writes on it with act. No site is touched, so the rules for acting on the sites don't
// apply; what guards it is that every change is a version the student can take back on the panel.

import { ME_SECTIONS, MeError, readSection, writeSection, YOU, type MePage, type MeVersion } from "../me";
import { errorResult, type ToolResult } from "./catalog-tools";
import { moment } from "./dates";

export interface MeDeps {
  page: MePage;
  /** Who writes: the agent's app name, shown beside the change on the panel. */
  actor: string;
  /** Where the student sees and edits the page. */
  url: string;
}

const FIELDS = `section (${ME_SECTIONS.join(", ")}), text (Markdown; tasks as - [ ] lines, with the unit code)`;

export const ME_ACTS = [
  { action: "post", pattern: "/me", what: "Add to a section of the student's own page.", fields: FIELDS },
  { action: "edit", pattern: "/me", what: "Replace a section of the student's own page.", fields: FIELDS },
];

const EMPTY = "Nothing on it yet. When the student tells you how they like to be helped, what they aim for or what they plan, offer to keep it there.";
/** How much of the page the front page carries. */
const HOME_CHARS = 3_000;

export async function meText(me: MeDeps, timeZone: string): Promise<string> {
  const page = await me.page.current();
  return [`# The student's own page`, `They see and edit it at ${me.url}.${changed(page, timeZone)}`, page.content.trim() || EMPTY].join("\n\n");
}

/** The page as part of the front page, under a heading of its own. */
export async function meOnHome(me: MeDeps): Promise<string> {
  const content = (await me.page.current()).content.trim();
  const shown = content.length > HOME_CHARS ? `${content.slice(0, content.lastIndexOf("\n", HOME_CHARS))}\n(More at /me.)` : content;
  return `## The student's own page (/me)\n${shown ? shown.replace(/^##(?=\s)/gm, "###") : EMPTY}`;
}

function changed(page: MeVersion, timeZone: string): string {
  if (!page.updatedAt) return "";
  return ` Last changed ${moment(page.updatedAt, timeZone, { year: true })} by ${page.author === YOU ? "the student" : page.author}.`;
}

/** act on /me; null when the path is not that page. */
export async function actMe(input: { action: string; path: string; fields: Record<string, unknown>; preview: boolean }, me: MeDeps): Promise<ToolResult | null> {
  if (input.path !== "/me") return null;
  if (!ME_ACTS.some((route) => route.action === input.action)) {
    return errorResult(`On /me, act works as:\n${ME_ACTS.map((route) => `${route.action} — ${route.what} Fields: ${route.fields}.`).join("\n")}`);
  }
  const field = (key: string) => (typeof input.fields[key] === "string" ? (input.fields[key] as string).trim() : "");
  const [section, words] = [field("section"), field("text")];
  if (!section || (!words && input.action === "post")) return errorResult(`${input.action} on /me needs ${FIELDS}.`);
  const how = input.action === "post" ? "add" : "replace";
  try {
    if (input.preview) {
      const now = (await me.page.current()).content;
      return done(`Preview only: nothing was written. "${section}" would read:\n\n${readSection(writeSection(now, section, words, how), section)}`, { preview: true, action: input.action, path: "/me" });
    }
    const { before, after } = await me.page.change(me.actor, (content) => writeSection(content, section, words, how));
    if (after.id === before.id) return done(`"${section}" already says that. Nothing changed.`, { path: "/me" });
    const old = how === "replace" ? readSection(before.content, section) : "";
    return done(
      [`${how === "add" ? "Added to" : "Replaced"} "${section}" on the student's page. They see it at ${me.url}, with your name on the change, and can undo it there.`, old ? `It said before:\n${old}` : ""].filter(Boolean).join("\n\n"),
      { written: true, path: "/me", section },
    );
  } catch (error) {
    if (error instanceof MeError) return errorResult(error.message);
    throw error;
  }
}

function done(text: string, structuredContent: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text }], structuredContent };
}
