// The student's side of /me (me.ts): the page as the panel shows it, writing a section, ticking
// tasks, and going back to an earlier version.

import type { TaskStatus } from "./checklist";
import { clientMark } from "./marks";
import { MeError, MePage, meSections, readSection, writeSection, YOU, type MeVersion } from "./me";

const HEADERS = { "cache-control": "private, no-store" };
const STATUSES: TaskStatus[] = ["todo", "doing", "done"];

/** Null for the student; an app's name and logo for an agent. */
function who(author: string): { name: string; id: string } | null {
  return author === YOU ? null : { name: author, id: clientMark(author).id };
}

export function meView(page: MeVersion) {
  return { id: page.id, sections: meSections(page.content), updatedAt: page.updatedAt, by: who(page.author) };
}

/** GET /panel/api/me: the page and its newest changes. */
export async function handleMeApi(page: MePage): Promise<Response> {
  const [current, changes] = await Promise.all([page.current(), page.history()]);
  return Response.json({ ok: true, me: meView(current), changes: changes.map(({ author, ...change }) => ({ ...change, by: who(author) })) }, { headers: HEADERS });
}

/**
 * POST /panel/me/section {section, was, text} replaces a section the student opened as `was`;
 * /panel/me/add {section, text} adds to its end; /panel/me/task {line, text, status} sets a task;
 * /panel/me/restore {base, id} goes back to version `id`. A refusal carries the newest page.
 */
export async function handleMePost(page: MePage, path: string, form: FormData): Promise<Response> {
  const field = (name: string) => String(form.get(name) ?? "").replace(/\r\n/g, "\n");
  const answer = (current: MeVersion) => Response.json({ ok: true, me: meView(current) }, { headers: HEADERS });
  const refuse = async (error: string, status: number) => Response.json({ ok: false, error, me: meView(await page.current()) }, { status, headers: HEADERS });
  try {
    switch (path) {
      case "/panel/me/section": {
        const { after } = await page.change(YOU, (content) => {
          if (readSection(content, field("section")) !== field("was").trim()) throw new MeError(`"${field("section")}" changed since you opened it.`);
          return writeSection(content, field("section"), field("text"), "replace");
        });
        return answer(after);
      }
      case "/panel/me/add": {
        if (!field("text").trim()) return refuse("Write something first.", 400);
        return answer((await page.change(YOU, (content) => writeSection(content, field("section"), field("text"), "add"))).after);
      }
      case "/panel/me/task": {
        const status = STATUSES.find((known) => known === field("status"));
        return status ? answer((await page.setTask(YOU, Number(field("line")), field("text"), status)).after) : refuse("Unknown status.", 400);
      }
      case "/panel/me/restore": {
        const version = await page.at(Number(field("id")));
        if (!version) return refuse("That version is gone.", 404);
        const saved = await page.save(Number(field("base")), version.content, YOU);
        return saved ? answer(saved) : refuse("The page changed since you opened it.", 409);
      }
    }
    return refuse("Not found.", 404);
  } catch (error) {
    if (error instanceof MeError) return refuse(error.message, 409);
    throw error;
  }
}
