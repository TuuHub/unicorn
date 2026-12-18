// Ed's JSON API, served from the semester world as it stood at one moment. Both sides read it
// through edstem-cli's real EdClient: the Ed MCP server for the source arms, and unicorn's
// EdPlugin when it syncs. Only the reads those two make are served; anything else is a 404.
//
// Payload shapes follow edstem-cli's own fixtures (tests/fixtures/*.json): a thread list carries
// `threads` and `users`; a thread carries `answers` and `comments` with nested `comments`.
import { type EdPost, type EdThread, type SemesterWorld, threadAt } from "./semester";

export const ED_API = "https://edstem.org/api/";

export interface FakeEdOptions {
  /** The moment the API answers for. */
  at: () => string;
  /** The token was revoked or expired: every call answers 401 bad_token, as Ed does. */
  expired?: () => boolean;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function fakeEdFetch(world: SemesterWorld, options: FakeEdOptions): typeof fetch {
  const people = new Map(world.edUsers.map((person) => [person.id, person]));
  const byId = new Map(world.threads.map((thread) => [thread.id, thread]));
  const units = new Map(world.units.map((unit) => [unit.edId, unit]));
  const staffIds = new Set(world.units.flatMap((unit) => unit.staff.map((person) => person.id)));

  // Staff belong to one unit each, so a person's Ed course role is their role everywhere.
  const userJson = (id: number, _courseId?: number) => {
    const person = people.get(id)!;
    return { id, name: person.name, role: "user", course_role: person.role, avatar: null, email: "" };
  };

  const postJson = (thread: EdThread, post: EdPost, parent: number | null): Record<string, unknown> => ({
    id: post.id,
    user_id: post.author,
    course_id: world.units.find((unit) => unit.code === thread.unit)!.edId,
    thread_id: thread.id,
    parent_id: parent,
    number: 0,
    type: post.kind,
    kind: "normal",
    content: `<document version="2.0"><paragraph>${escapeXml(post.body)}</paragraph></document>`,
    document: post.body,
    flag_count: 0,
    vote_count: post.endorsed ? 3 : 0,
    is_endorsed: Boolean(post.endorsed),
    is_anonymous: false,
    is_private: false,
    is_resolved: false,
    created_at: post.at,
    comments: post.replies.map((reply) => postJson(thread, reply, post.id)),
  });

  const flatten = (posts: EdPost[]): EdPost[] => posts.flatMap((post) => [post, ...flatten(post.replies)]);

  const threadJson = (thread: EdThread, detail: boolean): Record<string, unknown> => {
    const courseId = world.units.find((unit) => unit.code === thread.unit)!.edId;
    const all = flatten(thread.posts);
    const answers = thread.posts.filter((post) => post.kind === "answer");
    const lastActivity = [thread.at, ...all.map((post) => post.at)].sort().at(-1)!;
    const staffAnswered = answers.some((post) => staffIds.has(post.author));
    return {
      id: thread.id,
      user_id: thread.author,
      course_id: courseId,
      number: thread.number,
      type: thread.type,
      title: thread.title,
      content: `<document version="2.0"><paragraph>${escapeXml(thread.body)}</paragraph></document>`,
      document: thread.body,
      category: thread.category,
      subcategory: "",
      subsubcategory: "",
      flag_count: 0,
      star_count: 0,
      view_count: 20 + (thread.id % 180),
      unique_view_count: 15 + (thread.id % 150),
      vote_count: thread.id % 7,
      reply_count: all.length,
      unresolved_count: 0,
      is_locked: false,
      is_pinned: Boolean(thread.pinned),
      is_private: false,
      is_endorsed: false,
      is_answered: answers.length > 0,
      is_student_answered: answers.some((post) => !staffIds.has(post.author)),
      is_staff_answered: staffAnswered,
      is_archived: false,
      is_anonymous: false,
      is_megathread: false,
      anonymous_comments: false,
      approved_status: "approved",
      created_at: thread.at,
      updated_at: lastActivity,
      deleted_at: null,
      pinned_at: thread.pinned ? thread.at : null,
      ...(detail
        ? {
            answers: answers.map((post) => postJson(thread, post, null)),
            comments: thread.posts.filter((post) => post.kind === "comment").map((post) => postJson(thread, post, null)),
          }
        : { user: userJson(thread.author, courseId) }),
    };
  };

  const usersFor = (threads: EdThread[], courseId: number) => {
    const ids = new Set<number>();
    for (const thread of threads) {
      ids.add(thread.author);
      for (const post of flatten(thread.posts)) ids.add(post.author);
    }
    return [...ids].map((id) => userJson(id, courseId));
  };

  const visibleThreads = (courseId: number, at: string) => {
    const unit = units.get(courseId);
    if (!unit) return null;
    return world.threads
      .filter((thread) => thread.unit === unit.code)
      .map((thread) => threadAt(thread, at))
      .filter((thread): thread is EdThread => Boolean(thread));
  };

  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (options.expired?.()) return json(401, { code: "bad_token", message: "Invalid token" });
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET") return json(403, { code: "forbidden", message: "Read-only in this world." });
    const path = url.pathname.replace(/^\/api\//, "");
    const at = options.at();

    if (path === "user") {
      const student = world.student;
      return json(200, {
        user: { id: student.id, name: student.name, email: "", role: "user", course_role: null, avatar: null },
        courses: world.units.map((unit) => ({
          course: { id: unit.edId, code: unit.code, name: `${unit.code} ${unit.name}`, year: "2026", session: "S1", status: "active" },
          role: { user_id: student.id, course_id: unit.edId, role: "student" },
          lab: null,
        })),
      });
    }

    let match = /^courses\/(\d+)\/threads$/.exec(path);
    if (match) {
      const courseId = Number(match[1]);
      const threads = visibleThreads(courseId, at);
      if (!threads) return json(404, { code: "not_found", message: "Course not found" });
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 30), 100);
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const sort = url.searchParams.get("sort") ?? "new";
      const ordered = [...threads].sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        const key = (thread: EdThread) => (sort === "active" ? [thread.at, ...flatten(thread.posts).map((post) => post.at)].sort().at(-1)! : thread.at);
        return key(b).localeCompare(key(a));
      });
      const page = ordered.slice(offset, offset + limit);
      return json(200, { threads: page.map((thread) => threadJson(thread, false)), users: usersFor(page, courseId) });
    }

    match = /^threads\/(\d+)$/.exec(path) ?? null;
    const byNumber = /^courses\/(\d+)\/threads\/(\d+)$/.exec(path);
    if (match || byNumber) {
      const raw = match
        ? byId.get(Number(match[1]))
        : world.threads.find((thread) => units.get(Number(byNumber![1]))?.code === thread.unit && thread.number === Number(byNumber![2]));
      const thread = raw ? threadAt(raw, at) : undefined;
      if (!thread) return json(404, { code: "not_found", message: "Thread not found" });
      const courseId = world.units.find((unit) => unit.code === thread.unit)!.edId;
      return json(200, { thread: threadJson(thread, true), users: usersFor([thread], courseId) });
    }

    if (/^users\/\d+\/profile\/activity$/.test(path)) {
      // The student's own posts: none in this world.
      return json(200, { items: [] });
    }
    if (/^courses\/\d+\/lessons$/.test(path)) return json(200, { lessons: [], modules: [] });

    return json(404, { code: "not_found", message: `Not found: ${path}` });
  };
}

function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
