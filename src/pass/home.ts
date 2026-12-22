// The pages no single site can answer: the front page and the list of what is due.

import { UNIT } from "./tree";
import { readData, type ToolResult } from "./catalog-tools";
import { moment } from "./dates";
import { dueList } from "./due";
import { meOnHome } from "./me-page";
import { codeOf } from "./pages";
import type { TreeDeps } from "./tree";
import { PASS_SOURCE_LABEL, type PassSource } from "./upstream";

const HOME_DAYS = 7;
/** How far back a due list names staff posts. */
const DUE_POST_DAYS = 14;

/** /due and /<unit>/due. */
export async function duePage(deps: TreeDeps, options: Record<string, unknown>, usual: number, unit?: string): Promise<ToolResult> {
  const asked = Number(options.days);
  const days = Number.isFinite(asked) && asked >= 1 ? Math.min(Math.trunc(asked), 365) : usual;
  const [due, posts] = await Promise.all([dueList({ days, unit, now: now(deps), timeZone: deps.upstream.timeZone }, deps.active, deps.upstream), recentPosts(deps, DUE_POST_DAYS, unit)]);
  const text = [`Open work${unit ? ` in ${unit}` : ""}, overdue or due in the next ${days} days, soonest first:`, due.text, ...(posts.length ? ["", `${ONLY_IN_A_POST} Staff posts in the last ${DUE_POST_DAYS} days:`, ...posts] : [])];
  return { ...(due.failed ? { isError: true } : {}), content: [{ type: "text", text: text.join("\n") }] };
}

const ONLY_IN_A_POST = "A date that staff gave only in a post, such as an extension or a test in class, is not in the list above.";

/** Never the reason a page fails: without them it still lists what is due. */
async function recentPosts(deps: TreeDeps, days: number, unit?: string): Promise<string[]> {
  return deps.active.includes("ed") ? (deps.staffPosts?.(days, unit) ?? Promise.resolve([])).catch(() => []) : [];
}

interface Unit {
  name: string;
  sites: PassSource[];
  note?: string;
}

/** /: the student's units now, the sites each one uses, this week's deadlines and their own page. */
export async function homePage(deps: TreeDeps): Promise<ToolResult> {
  const [moodle, ontrack, ed, due, me, posts] = await Promise.all([
    read(deps, "moodle", "home", { days: HOME_DAYS }),
    read(deps, "ontrack", "units", {}),
    read(deps, "ed", "list_courses", {}),
    dueList({ days: HOME_DAYS, now: now(deps), timeZone: deps.upstream.timeZone }, deps.active, deps.upstream),
    deps.me ? meOnHome(deps.me) : null,
    recentPosts(deps, HOME_DAYS),
  ]);
  const units = new Map<string, Unit>();
  const others: string[] = [];
  const add = (source: PassSource, code: string, name: string, note?: string) => {
    if (!UNIT.test(code)) {
      if (name) others.push(`${name} (${PASS_SOURCE_LABEL[source]})`);
      return;
    }
    const unit = units.get(code) ?? { name: "", sites: [] };
    unit.name ||= name.replace(new RegExp(`^${code}\\s*[-:]?\\s*`, "i"), "").replace(/\s+-\s+S\d.*$/i, "");
    if (!unit.sites.includes(source)) unit.sites.push(source);
    if (note) unit.note = note;
    units.set(code, unit);
  };
  const home = (moodle as { home?: { name?: string; units?: Array<{ code?: string; name?: string; current_section?: { name?: string } }>; unread?: Record<string, unknown>; errors?: string[] } } | null)?.home;
  for (const unit of home?.units ?? []) add("moodle", codeOf(unit.code), unit.name ?? "", unit.current_section?.name);
  for (const course of (ed ?? []) as Array<{ code?: string; name?: string; status?: string }>) if (course.status !== "archived") add("ed", codeOf(course.code), course.name ?? "");
  for (const project of (ontrack ?? []) as Array<{ unit?: { code?: string; name?: string; active?: boolean | null } }>) if (project.unit?.active !== false) add("ontrack", codeOf(project.unit?.code), project.unit?.name ?? "");

  const unread = Object.entries(home?.unread ?? {}).flatMap(([key, count]) => {
    const what = /^unread_(.+)_count$/.exec(key)?.[1];
    return what && Number(count) > 0 ? [`${String(count)} ${what.replaceAll("_", " ")}${Number(count) === 1 ? "" : "s"}`] : [];
  });
  const lines = [
    `Now: ${moment(now(deps), deps.upstream.timeZone, { year: true })} (${deps.upstream.timeZone}).${home?.name ? ` The student is ${home.name}.` : ""}`,
    "",
    "## Units",
    ...[...units].sort(([a], [b]) => a.localeCompare(b)).map(([code, unit]) => `- ${code} ${unit.name}: on ${unit.sites.map((source) => PASS_SOURCE_LABEL[source]).join(", ")}.${unit.note ? ` Moodle is at ${unit.note}.` : ""} /${code}`),
    ...(units.size ? [] : ["No units found on the connected sites."]),
    ...(others.length ? [`Not units, found with search: ${others.join("; ")}.`] : []),
    "",
    `## Open work, overdue or due in the next ${HOME_DAYS} days`,
    due.text,
    ...(home?.errors?.length ? [`Moodle answered only in part: ${home.errors.join("; ")}.`] : []),
    ...(posts.length ? ["", `## Staff posts in the last ${HOME_DAYS} days`, ONLY_IN_A_POST, ...posts] : []),
    ...(me ? ["", me] : []),
    ...(unread.length ? ["", `Unread on Moodle: ${unread.join(", ")}. /messages`] : []),
  ];
  // Never an error: with nothing signed in, the page still says so and shows the way around.
  return { content: [{ type: "text", text: lines.join("\n") }] };
}

/** What a site says, or null: the list of due work already names a site that could not be read. */
async function read(deps: TreeDeps, source: PassSource, op: string, args: Record<string, unknown>): Promise<unknown> {
  if (!deps.active.includes(source)) return null;
  return readData(source, op, args, deps.upstream).catch(() => null);
}

const now = (deps: TreeDeps) => deps.now?.() ?? new Date();
