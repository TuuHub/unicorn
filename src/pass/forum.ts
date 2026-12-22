// What staff said on Ed about one assessment, under the assessment's own page. A tutor's answer in a
// student's thread can change what the brief asks for, and nothing on Moodle or OnTrack says so. This
// points at those threads from what the hourly sync keeps; the agent opens the ones that matter.

import { ASSESSMENT_KINDS } from "../kernel/courses";
import { quoteSourceText } from "../provenance";
import { moment } from "./dates";

export interface ForumDeps {
  db: D1Database;
  timeZone: string;
  now?: () => Date;
}

const MAX_THREADS = 12;
/** A unit code comes back every semester; its threads from the last one are not about this work. */
const SEMESTER_DAYS = 180;

export async function staffOn(path: string, deps: ForumDeps): Promise<string[]> {
  const item = /^\/moodle\/items\/(\d+)$/.exec(path);
  const task = /^\/([A-Z]{3,4}\d{4})\/ontrack\/([\w.-]+)$/.exec(path);
  if (!item && !task) return [];
  const [source, url] = item ? ["campus-moodle", `%id=${item[1]}`] : ["campus-ontrack", `%/dashboard/${task![2]}`];
  const { results: found } = await deps.db
    .prepare("SELECT kind, title, course FROM items WHERE source = ?1 AND url LIKE ?2 AND (?3 IS NULL OR course = ?3)")
    .bind(source, url, task?.[1] ?? null)
    .all<{ kind: string; title: string; course: string | null }>();
  const work = found.find((row) => ASSESSMENT_KINDS.has(row.kind) && row.course);
  if (!work) return [];

  const about = namesOf(task?.[2] ?? work.title);
  const since = new Date((deps.now?.() ?? new Date()).getTime() - SEMESTER_DAYS * 86_400_000).toISOString();
  const { results } = await deps.db
    .prepare(
      `SELECT item_id, title, body, timestamp AS at, (is_staff & 1) AS posted FROM items
       WHERE source = 'campus-ed' AND kind = 'thread' AND course = ?1 AND archived_at IS NULL AND timestamp >= ?2
         AND ((is_staff & 1) = 1 OR json_extract(raw_json, '$.isStaffAnswered') = 1)
       ORDER BY timestamp DESC`,
    )
    .bind(work.course, since)
    .all<{ item_id: string; title: string; body: string | null; at: string; posted: number }>();
  const threads = results.filter((row) => about.test(`${row.title}\n${row.body ?? ""}`));
  const lines = threads
    .slice(0, MAX_THREADS)
    .map((row) => `- ${moment(row.at, deps.timeZone)} ${quoteSourceText(row.title, { singleLine: true })}, ${row.posted ? "staff post" : "a student asked, staff answered"}. /ed/threads/${row.item_id.replace("thread:", "")}`);
  if (threads.length > MAX_THREADS) lines.push(`- and ${threads.length - MAX_THREADS} older: search for them in ${work.course}.`);
  return lines;
}

/**
 * Threads the hourly sync has kept, of every unit, that have all the words in the title or first
 * post. Ed itself searches one unit at a time and reads up to a thousand threads for it, too much
 * for a question about all units at once.
 */
export async function keptThreads(query: string, limit: number, deps: ForumDeps): Promise<string[]> {
  const words = query.split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) return [];
  const { results } = await deps.db
    .prepare(
      `SELECT item_id, course, title, timestamp AS at, (is_staff & 1) AS posted, json_extract(raw_json, '$.isStaffAnswered') AS answered FROM items
       WHERE source = 'campus-ed' AND kind = 'thread' AND archived_at IS NULL
         ${words.map((_word, index) => `AND instr(lower(title || ' ' || COALESCE(body, '')), ?${index + 2}) > 0`).join(" ")}
       ORDER BY timestamp DESC LIMIT ?1`,
    )
    .bind(limit, ...words.map((word) => word.toLowerCase()))
    .all<{ item_id: string; course: string | null; title: string; at: string; posted: number; answered: number | null }>();
  return results.map((row) => {
    const facts = [moment(row.at, deps.timeZone), row.posted ? "staff post" : row.answered ? "staff answered" : ""].filter(Boolean);
    return `- ${row.course ? `${row.course} ` : ""}${quoteSourceText(row.title, { singleLine: true })} (${facts.join(", ")}). /ed/threads/${row.item_id.replace("thread:", "")}`;
  });
}

/**
 * How people write an assessment's name on a forum: "Assignment 2 (design report)" is also "A2",
 * "Asgn 2" and "the design report". Anything else goes by its whole name.
 */
export function namesOf(title: string): RegExp {
  const name = title.replace(/\s+(?:is due|closes|opens)$/i, "").trim();
  const forms: string[] = [];
  const numbered = /^(assignment|assessment(?: task)?|assign|a|quiz|[a-z]+(?: [a-z]+)?)\s*#?\s*0*(\d{1,2})\b(?!\.)/i.exec(name);
  const aside = /\(([^()]*\s[^()]*)\)/.exec(name)?.[1];
  if (numbered) {
    const [, word, number] = numbered as unknown as [string, string, string];
    const spelled = /^a/i.test(word) && /^(?:assignment|assessment(?: task)?|assign|a)$/i.test(word) ? "(?:a|as|ass|asg|asm|asgn|assn|assgn|assign|assignment|assessment|assessment task|at)" : escape(word);
    forms.push(`${spelled}\\s*#?\\s*0*${number}`);
  } else {
    forms.push(escape(name.replace(/\s*\([^()]*\)/g, "")));
  }
  if (aside) forms.push(escape(aside));
  return new RegExp(`(?<![\\w.])(?:${forms.join("|")})(?![\\w])`, "i");
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
