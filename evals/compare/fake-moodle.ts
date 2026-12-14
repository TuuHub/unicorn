// Moodle, served from the semester world as it stood at one moment, in the two forms its readers
// take:
//
// - For the Moodle MCP server (source arms): a MoodleClientPort, the model-level interface that
//   moodle-cli's gateway and server run on. The gateway, the tool list and every renderer are
//   moodle-cli's own; only the client under them is fake. Forum search runs moodle-cli's own
//   search over this port, and the due list goes through its own action-event parser.
// - For unicorn's MoodlePlugin: the dashboard page and the AJAX batch it posts (enrolled courses
//   and the action-event timeline), plus the gradebook reader it takes as an option.
//
// moodle-cli's source is not a dependency of unicorn, so its pieces come in through `deps`
// (see evals/compare/stdio/sources.ts); this file has no import from it.
import { type MoodleItem, type SemesterWorld, type Unit, valueAt, ZONE } from "./semester";

export const MOODLE_BASE = "https://learning.monash.example";

export interface FakeMoodleOptions {
  at: () => string;
  /** The session cookie has expired: every read fails as Moodle does when it wants a login. */
  expired?: () => boolean;
}

/** moodle-cli pieces the port needs, taken from its source so errors and parsing are its own. */
export interface MoodleSourceDeps {
  ApiError: new (message: string, moodleErrorCode?: string) => Error;
  parseTodoItems: (events: unknown) => Array<{ id: number; overdue: boolean; actionable: boolean; course_id: number; due_at: number }>;
  searchForumContent: (source: unknown, query: string, options: Record<string, unknown>) => Promise<unknown[]>;
}

const seconds = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
const shortname = (unit: Unit) => `${unit.code}_S1_2026`;
const fullname = (unit: Unit) => `${unit.code} ${unit.name} - S1 2026`;
const url = (item: MoodleItem) => `${MOODLE_BASE}/mod/${item.modname}/view.php?id=${item.cmid}`;
const attachmentUrl = (cmid: number, name: string) => `${MOODLE_BASE}/pluginfile.php/${cmid}/mod_assign/introattachment/0/${encodeURIComponent(name)}`;

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function assignmentFilesAt(item: MoodleItem, at: string): Array<{ name: string; mimeType: string; url: string; content: string }> {
  if (!item.files?.length) return [];
  const out: Array<{ name: string; mimeType: string; url: string; content: string }> = [];
  for (const file of item.files) {
    const content = valueAt(file.content, at);
    if (content === undefined) continue;
    out.push({
      name: file.name,
      mimeType: file.mimeType ?? "text/plain",
      url: attachmentUrl(item.cmid, file.name),
      content,
    });
  }
  return out;
}

function findAttachment(world: SemesterWorld, pathname: string, at: string): { name: string; mimeType: string; content: string } | null {
  const match = /^\/pluginfile\.php\/(\d+)\/mod_assign\/introattachment\/0\/(.+)$/.exec(pathname);
  if (!match) return null;
  const cmid = Number(match[1]);
  let filename: string;
  try {
    filename = decodeURIComponent(match[2]!);
  } catch {
    filename = match[2]!;
  }
  const item = world.moodle.find((entry) => entry.cmid === cmid && entry.modname === "assign" && entry.visibleFrom <= at);
  if (!item) return null;
  const found = assignmentFilesAt(item, at).find((file) => file.name === filename);
  return found ? { name: found.name, mimeType: found.mimeType, content: found.content } : null;
}

function attachmentResponse(file: { name: string; mimeType: string; content: string }): Response {
  const safeName = file.name.replace(/["\\\r\n]/g, "_");
  return new Response(file.content, {
    status: 200,
    headers: {
      "content-type": `${file.mimeType}; charset=utf-8`,
      "content-disposition": `attachment; filename="${safeName}"`,
    },
  });
}

export function pretty(iso: string): string {
  return new Intl.DateTimeFormat("en-AU", { timeZone: ZONE, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));
}

function remaining(fromIso: string, toIso: string): string {
  const diff = new Date(toIso).getTime() - new Date(fromIso).getTime();
  const abs = Math.abs(diff);
  const days = Math.floor(abs / 86_400_000);
  const hours = Math.floor((abs % 86_400_000) / 3_600_000);
  const text = `${days} days ${hours} hours`;
  return diff >= 0 ? text : `Assignment is overdue by: ${text}`;
}

/** Assessments Moodle's timeline lists at `at`: visible, due within `window` days back, not handed in. */
export function actionEvents(world: SemesterWorld, at: string, windowDays: number, toIso?: string): Record<string, unknown>[] {
  const from = new Date(new Date(at).getTime() - windowDays * 86_400_000).toISOString();
  return world.moodle
    .filter((item) => (item.modname === "assign" || item.modname === "quiz") && item.visibleFrom <= at)
    .flatMap((item) => {
      const due = valueAt(item.due, at);
      if (!due || due < from || (toIso && due > toIso)) return [];
      if (item.submittedAt && item.submittedAt <= at) return [];
      const unit = world.units.find((entry) => entry.code === item.unit)!;
      return [{
        id: 400000 + item.cmid - 6100000,
        name: item.modname === "assign" ? `${item.name} is due` : `${item.name} closes`,
        activityname: item.name,
        activitystr: item.modname === "assign" ? "Assignment" : "Quiz",
        modulename: item.modname,
        instance: item.cmid,
        eventtype: item.modname === "assign" ? "due" : "close",
        purpose: "assessment",
        timestart: seconds(due),
        timesort: seconds(due),
        timeduration: 0,
        overdue: due < at,
        url: url(item),
        formattedtime: pretty(due),
        course: { id: unit.moodleId, fullname: fullname(unit), shortname: shortname(unit), viewurl: `${MOODLE_BASE}/course/view.php?id=${unit.moodleId}` },
        action: { name: item.modname === "assign" ? "Add submission" : "Attempt quiz now", url: url(item), itemcount: 1, actionable: true, showitemcount: false },
      }];
    })
    .sort((a, b) => (a.timesort as number) - (b.timesort as number));
}

function gradeItem(item: MoodleItem, at: string) {
  const graded = item.grade && item.grade.at <= at ? item.grade : undefined;
  const range = `0–${item.grade?.max ?? (item.modname === "quiz" ? 10 : 100)}`;
  return {
    name: item.name,
    item_type: "mod",
    modname: item.modname,
    cmid: item.cmid,
    grade: graded ? graded.value.toFixed(2) : "-",
    range,
    percentage: graded ? `${((graded.value / graded.max) * 100).toFixed(2)} %` : "-",
    weight: "-",
    contribution: "-",
    feedback: graded?.feedback ?? "",
    url: url(item),
    status: graded ? "Graded" : item.submittedAt && item.submittedAt <= at ? "Submitted" : "",
  };
}

/** The gradebook of one unit at `at`, as moodle-cli's getCourseGrades returns it. */
export function courseGrades(world: SemesterWorld, unit: Unit, at: string) {
  const items = world.moodle
    .filter((item) => item.unit === unit.code && (item.modname === "assign" || item.modname === "quiz") && item.visibleFrom <= at)
    .map((item) => gradeItem(item, at));
  return { course_id: unit.moodleId, course_name: fullname(unit), learner_name: world.student.name, total_grade: "-", total_range: "0–100", total_percentage: "-", items };
}

function courseJson(unit: Unit) {
  return {
    id: unit.moodleId,
    shortname: shortname(unit),
    fullname: fullname(unit),
    category: 12,
    visible: true,
    startdate: seconds("2026-03-01T13:00:00.000Z"),
    enddate: seconds("2026-06-30T14:00:00.000Z"),
  };
}

/** The port moodle-cli's gateway runs on. Untyped here; the stdio wrapper hands it to the gateway. */
export function fakeMoodlePort(world: SemesterWorld, options: FakeMoodleOptions, deps: MoodleSourceDeps) {
  const check = () => {
    if (options.expired?.()) throw new deps.ApiError("Session expired", "servicerequireslogin");
  };
  const unitById = (id: number) => world.units.find((unit) => unit.moodleId === id);
  const visible = (at: string) => world.moodle.filter((item) => item.visibleFrom <= at);
  const activity = (item: MoodleItem, at: string) => ({
    id: item.cmid,
    course_id: world.units.find((unit) => unit.code === item.unit)!.moodleId,
    name: item.name,
    modname: item.modname,
    url: url(item),
    visible: true,
    description: valueAt(item.intro, at) ?? "",
  });
  const sectionName = (section: number) => (section === 0 ? "General" : `Week ${section}`);
  const forumCmid = (unit: Unit) => world.moodle.find((item) => item.unit === unit.code && item.modname === "forum")!.cmid;
  const forumRef = (unit: Unit) => ({ id: forumCmid(unit), name: "Announcements", course_id: unit.moodleId, course_name: fullname(unit), url: `${MOODLE_BASE}/mod/forum/view.php?id=${forumCmid(unit)}` });
  const discussion = (newsId: number, at: string) => {
    const news = world.news.find((entry) => entry.id === newsId && entry.at <= at);
    if (!news) throw new deps.ApiError(`Discussion ${newsId} was not found.`, "invalidrecord");
    const unit = world.units.find((entry) => entry.code === news.unit)!;
    const author = world.edUsers.find((person) => person.id === news.author)!;
    const created = seconds(news.at);
    return {
      id: news.id,
      subject: news.subject,
      course_id: unit.moodleId,
      forum_id: forumCmid(unit),
      group_id: 0,
      group_name: "",
      url: `${MOODLE_BASE}/mod/forum/discuss.php?d=${news.id}`,
      posts: [{
        id: news.id * 10,
        discussion_id: news.id,
        subject: news.subject,
        message_html: `<p>${news.message}</p>`,
        message_text: news.message,
        image_urls: [],
        links: [],
        tables: [],
        author: { id: author.id, fullname: author.name, profile_url: "", profile_image_url: "" },
        parent_id: 0,
        time_created: created,
        time_modified: created,
        created_pretty: pretty(news.at),
        unread: false,
        is_deleted: false,
        is_private_reply: false,
        url: `${MOODLE_BASE}/mod/forum/discuss.php?d=${news.id}#p${news.id * 10}`,
        reply_url: "",
      }],
    };
  };

  const port = {
    baseUrl: MOODLE_BASE,
    async getSiteInfo() {
      check();
      return { userid: world.student.id, username: "srivera", fullname: world.student.name, sitename: "Monash Learning", siteurl: MOODLE_BASE, lang: "en", timezone: ZONE };
    },
    async getCourses() {
      check();
      return world.units.map(courseJson);
    },
    async getCourseContents(courseId: number) {
      check();
      const unit = unitById(courseId);
      if (!unit) throw new deps.ApiError("Course or activity not accessible.", "requireloginerror");
      const at = options.at();
      const items = visible(at).filter((item) => item.unit === unit.code);
      const sections = [...new Set([0, ...items.map((item) => item.section)])].sort((a, b) => a - b);
      return sections.map((section) => ({
        id: courseId * 100 + section,
        name: sectionName(section),
        section,
        visible: true,
        summary: "",
        activities: items.filter((item) => item.section === section).map((item) => activity(item, at)),
      }));
    },
    async getActivities(courseId: number) {
      check();
      const unit = unitById(courseId);
      if (!unit) throw new deps.ApiError("Course or activity not accessible.", "requireloginerror");
      const at = options.at();
      return visible(at).filter((item) => item.unit === unit.code).map((item) => activity(item, at));
    },
    async getActivity(cmid: number) {
      check();
      const at = options.at();
      const item = visible(at).find((entry) => entry.cmid === cmid);
      if (!item) throw new deps.ApiError(`Activity ${cmid} is not available to you.`, "requireloginerror");
      const unit = world.units.find((entry) => entry.code === item.unit)!;
      const base = { id: item.cmid, name: item.name, course_id: unit.moodleId, course_name: fullname(unit), section_name: sectionName(item.section), url: url(item) };
      const due = valueAt(item.due, at);
      const submitted = Boolean(item.submittedAt && item.submittedAt <= at);
      const graded = item.grade && item.grade.at <= at ? item.grade : undefined;
      if (item.modname === "assign") {
        return {
          ...base,
          type: "assign",
          due_pretty: due ? pretty(due) : "",
          description: valueAt(item.intro, at) ?? "",
          ...(due ? { due_at: due } : {}),
          submission_state: submitted ? "submitted" : "new",
          submission_status: submitted ? "Submitted for grading" : "No submissions have been made yet",
          grading_status: graded ? "Graded" : "Not marked",
          time_remaining: submitted ? `Assignment was submitted ${pretty(item.submittedAt!)}` : due ? remaining(at, due) : "",
          grade: graded ? `${graded.value.toFixed(2)} / ${graded.max.toFixed(2)}` : "",
          graded_on: graded ? pretty(graded.at) : "",
          graded_by: graded ? world.units.find((entry) => entry.code === item.unit)!.staff[1]?.name ?? "" : "",
          feedback_comments: graded?.feedback ?? "",
          criteria: [],
          file_entries: assignmentFilesAt(item, at).map((file) => ({ name: file.name, url: file.url, requires_authentication: true })),
        };
      }
      if (item.modname === "quiz") {
        return {
          ...base,
          type: "quiz",
          opens_pretty: pretty(item.visibleFrom),
          closes_pretty: due ? pretty(due) : "",
          attempts_allowed: "1",
          time_limit: "30 mins",
          availability: due && due < at ? "This quiz has closed." : `This quiz will close on ${due ? pretty(due) : "?"}.`,
          grade: graded ? `${graded.value.toFixed(2)} / ${graded.max.toFixed(2)}` : "",
          attempts: submitted
            ? [{ id: item.cmid * 10, number: 1, status: "Finished", started: pretty(item.submittedAt!), completed: pretty(item.submittedAt!), duration: "24 mins", marks: graded ? `${graded.value.toFixed(2)}/${graded.max.toFixed(2)}` : "", grade: graded ? `${graded.value.toFixed(2)} out of ${graded.max.toFixed(2)}` : "", review_url: "" }]
            : [],
        };
      }
      if (item.modname === "page") return { ...base, type: "page", content_text: valueAt(item.intro, at) ?? "" };
      if (item.modname === "resource") return { ...base, type: "resource", target_name: `${item.name}.pdf`, target_url: `${url(item)}&redirect=1`, file_entries: [{ name: `${item.name}.pdf`, url: `${url(item)}&redirect=1`, requires_authentication: true }] };
      return { ...activity(item, at), type: item.modname };
    },
    async getCourseGrades(courseId: number) {
      check();
      const unit = unitById(courseId);
      if (!unit) throw new deps.ApiError("Course or activity not accessible.", "requireloginerror");
      return courseGrades(world, unit, options.at());
    },
    async getTodo(limit = 20, days?: number, courseId?: number) {
      check();
      const at = options.at();
      const to = days ? new Date(new Date(at).getTime() + days * 86_400_000).toISOString() : undefined;
      // The client asks for 14 days back and keeps overdue items only when still actionable.
      const items = deps.parseTodoItems(actionEvents(world, at, 14, to)).filter((item) => !item.overdue || item.actionable);
      return items.filter((item) => courseId === undefined || item.course_id === courseId).slice(0, limit);
    },
    async getCalendar(days = 30, courseId?: number) {
      check();
      const at = options.at();
      const to = new Date(new Date(at).getTime() + days * 86_400_000).toISOString();
      return world.moodle
        .filter((item) => (item.modname === "assign" || item.modname === "quiz") && item.visibleFrom <= at)
        .flatMap((item) => {
          const due = valueAt(item.due, at);
          const unit = world.units.find((entry) => entry.code === item.unit)!;
          if (!due || due < at || due > to || (courseId !== undefined && unit.moodleId !== courseId)) return [];
          return [{ id: 400000 + item.cmid - 6100000, name: item.modname === "assign" ? `${item.name} is due` : `${item.name} closes`, description: "", starts_at: seconds(due), duration: 0, event_type: item.modname === "assign" ? "due" : "close", course_id: unit.moodleId, course_name: fullname(unit), location: "", url: url(item) }];
        })
        .sort((a, b) => a.starts_at - b.starts_at);
    },
    async getOverview(todoLimit = 10, todoDays = 14) {
      check();
      return { user: await port.getSiteInfo(), courses: await port.getCourses(), todo: await port.getTodo(todoLimit, todoDays), errors: [] };
    },
    async getConversations() {
      check();
      return [];
    },
    async getConversation(id: number) {
      check();
      throw new deps.ApiError(`Conversation ${id} was not found.`, "invalidrecord");
    },
    async getQuizAttempt(id: number) {
      check();
      throw new deps.ApiError(`Attempt ${id} cannot be reviewed.`, "noreview");
    },
    async getForums(courseId?: number) {
      check();
      return world.units.filter((unit) => courseId === undefined || unit.moodleId === courseId).map(forumRef);
    },
    async getNewsForums(courseId?: number) {
      return port.getForums(courseId);
    },
    async getForumDiscussionRefs(forumId: number) {
      check();
      const at = options.at();
      const unit = world.units.find((entry) => forumCmid(entry) === forumId);
      if (!unit) throw new deps.ApiError(`Forum ${forumId} was not found.`, "invalidrecord");
      return world.news
        .filter((news) => news.unit === unit.code && news.at <= at)
        .sort((a, b) => b.at.localeCompare(a.at))
        .map((news) => ({ id: news.id, subject: news.subject, author: world.edUsers.find((person) => person.id === news.author)?.name, replies: 0, unread: 0, group_id: 0, group_name: "", url: `${MOODLE_BASE}/mod/forum/discuss.php?d=${news.id}` }));
    },
    async getForumDiscussion(discussionId: number) {
      check();
      return discussion(discussionId, options.at());
    },
    async searchForumContent(input: { query: string } & Record<string, unknown>) {
      check();
      const { query, ...rest } = input;
      return deps.searchForumContent(port, query, { ...rest, baseUrl: MOODLE_BASE });
    },
    async requestAbsolute(rawUrl: string): Promise<Response> {
      check();
      try {
        const target = new URL(rawUrl);
        const file = findAttachment(world, target.pathname, options.at());
        if (file) return attachmentResponse(file);
      } catch {
        // Invalid URL falls through to 404.
      }
      return new Response("", { status: 404 });
    },
  };
  return port;
}

/**
 * What unicorn's MoodlePlugin fetches: the dashboard (for the sesskey) and one AJAX batch of
 * enrolled courses and the action-event timeline. An expired session redirects to the login
 * page, which the plugin reports as a failed sync.
 */
export function fakeMoodleFetch(world: SemesterWorld, options: FakeMoodleOptions): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (options.expired?.()) return new Response("", { status: 303, headers: { location: `${MOODLE_BASE}/login/index.php` } });
    if (target.pathname === "/my/") {
      return new Response(`<html><script>M.cfg = {"wwwroot":"${MOODLE_BASE}","sesskey":"evalsesskey"};</script></html>`, { status: 200, headers: { "content-type": "text/html" } });
    }
    if (target.pathname === "/lib/ajax/service.php") {
      const batch = JSON.parse(String(init?.body ?? "[]")) as Array<{ index: number; methodname: string; args: Record<string, unknown> }>;
      const at = options.at();
      const answers = batch.map((call) => {
        if (call.methodname === "core_course_get_enrolled_courses_by_timeline_classification") {
          return { error: false, data: { courses: world.units.map(courseJson), nextoffset: world.units.length } };
        }
        if (call.methodname === "core_calendar_get_action_events_by_timesort") {
          const from = Number(call.args.timesortfrom ?? 0);
          const windowDays = Math.max(0, (seconds(at) - from) / 86_400);
          const limit = Number(call.args.limitnum ?? 50);
          return { error: false, data: { events: actionEvents(world, at, windowDays).slice(0, limit), firstid: 0, lastid: 0 } };
        }
        return { error: true, exception: { errorcode: "servicenotavailable", message: `${call.methodname} is not served in this world.` } };
      });
      return new Response(JSON.stringify(answers), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.pathname === "/mod/assign/view.php") {
      const at = options.at();
      const cmid = Number(target.searchParams.get("id"));
      const item = world.moodle.find((entry) => entry.cmid === cmid && entry.modname === "assign" && entry.visibleFrom <= at);
      if (!item) return new Response("", { status: 404 });
      const intro = valueAt(item.intro, at) ?? "";
      const files = assignmentFilesAt(item, at);
      const links = files
        .map((file) => `<div><a href="${escapeHtml(file.url)}">${escapeHtml(file.name)}</a></div>`)
        .join("");
      const html = [
        "<html><body><div role=\"main\">",
        `<h1>${escapeHtml(item.name)}</h1>`,
        `<div id="intro"><div class="no-overflow"><p>${escapeHtml(intro)}</p></div></div>`,
        files.length ? `<div class="fileuploadattachments">${links}</div>` : "",
        "</div></body></html>",
      ].join("");
      return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    }
    const attachment = findAttachment(world, target.pathname, options.at());
    if (attachment) return attachmentResponse(attachment);
    return new Response("", { status: 404 });
  };
}
