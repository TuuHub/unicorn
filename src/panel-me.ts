// The student's side of /me (me.ts): the page as the panel shows it, saving, ticking tasks, and
// taking a change back.

import { clientMark } from "./marks";
import { ME_LIMIT, ME_SECTIONS, MeError, MePage, meSections, YOU, type MeVersion } from "./me";
import type { TaskStatus } from "./checklist";

const HEADERS = { "cache-control": "private, no-store" };
const STATUSES: TaskStatus[] = ["todo", "doing", "done"];

/** Null for the student; an app's name and logo for an agent. */
function who(author: string): { name: string; id: string } | null {
  return author === YOU ? null : { name: author, id: clientMark(author).id };
}

export function meView(page: MeVersion) {
  return { id: page.id, content: page.content, sections: meSections(page.content), names: ME_SECTIONS, limit: ME_LIMIT, updatedAt: page.updatedAt, by: who(page.author) };
}

/** GET /panel/api/me: the page and its newest changes. */
export async function handleMeApi(page: MePage): Promise<Response> {
  const [current, changes] = await Promise.all([page.current(), page.history()]);
  return Response.json({ ok: true, me: meView(current), changes: changes.map(({ author, ...change }) => ({ ...change, by: who(author) })) }, { headers: HEADERS });
}

/** POST /panel/me/save {base, content}, /panel/me/task {line, text, status}, /panel/me/restore {base, id}. */
export async function handleMePost(page: MePage, path: string, form: FormData): Promise<Response> {
  const text = (name: string) => String(form.get(name) ?? "");
  const answer = (current: MeVersion) => Response.json({ ok: true, me: meView(current) }, { headers: HEADERS });
  const refuse = (error: string, status: number, current?: MeVersion) => Response.json({ ok: false, error, ...(current ? { me: meView(current) } : {}) }, { status, headers: HEADERS });
  const save = async (content: string) => {
    const saved = await page.save(Number(text("base")), content, YOU);
    return saved ? answer(saved) : refuse("The page changed since you opened it.", 409, await page.current());
  };
  try {
    if (path === "/panel/me/save") return await save(text("content"));
    if (path === "/panel/me/task") {
      const status = STATUSES.find((known) => known === text("status"));
      return status ? answer((await page.setTask(YOU, Number(text("line")), text("text"), status)).after) : refuse("Unknown status.", 400);
    }
    if (path === "/panel/me/restore") {
      const version = await page.at(Number(text("id")));
      return version ? await save(version.content) : refuse("That version is gone.", 404);
    }
    return refuse("Not found.", 404);
  } catch (error) {
    if (error instanceof MeError) return refuse(error.message, 409, await page.current());
    throw error;
  }
}
