// Lists from the sites, kept in D1: what is due, marks, tasks, sections and threads. A site takes
// seconds to answer, is sometimes down, and says the same all day, so a list that was read in the
// last hour is not asked for again. The page says when it was read.
//
// Only lists. A brief, a thread or a file is always read from its site, since that is what the
// student acts on. A list is out of date sooner than an hour once the hourly sync has looked at its
// site or the agent has done something there, so it never says less than `changes` does. When a site
// can't be read, the last copy is given with the reason, whatever its age.

import { moment } from "./dates";
import { PASS_SOURCE_LABEL, PASS_SOURCES, type PassSource } from "./upstream";

const LISTS = new Set([
  "moodle:home",
  "moodle:units",
  "moodle:unit",
  "moodle:due",
  "moodle:grades",
  "moodle:news",
  "moodle:calendar",
  "ed:list_courses",
  "ed:list_threads",
  "ed:list_lessons",
  "ed:list_modules",
  "ed:list_grades",
  "ontrack:units",
  "ontrack:tasks",
]);

/** An hour, and the time the hourly sync takes to come round to them. */
const FRESH_MINUTES = 70;
/** The sync reads again what was opened in these days, so the first page of a day is quick too. */
const IN_USE_DAYS = 7;
const REFRESH_AT_MOST = 20;
const REFRESH_AT_ONCE = 3;
/** A D1 row holds 2 MB. */
const MAX_CHARS = 900_000;
const DROP_AFTER_DAYS = 30;

type Args = Record<string, unknown>;
type Read = () => Promise<unknown>;

interface Row {
  data_json: string;
  read_at: string;
  fresh_until: string;
  used_at: string;
}

/** The kept lists as one request sees them: it also remembers which of them the page was made of. */
export class KeptLists {
  private live = false;
  private readonly readAt = new Map<PassSource, string>();
  private readonly failed = new Map<PassSource, string>();

  constructor(
    private readonly db: D1Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Starts a page. `live` asks the sites, whatever is kept. */
  open(live: boolean): void {
    this.live = live;
    this.readAt.clear();
    this.failed.clear();
  }

  /** The page asked for its lists as the sites have them now. */
  get asked(): boolean {
    return this.live;
  }

  /** `why` puts a failure into words for the page. */
  async read(source: PassSource, op: string, args: Args, read: Read, why: (error: unknown) => string): Promise<unknown> {
    if (!LISTS.has(`${source}:${op}`)) return read();
    const row = await this.row(source, op, args).catch(() => null);
    const now = this.now();
    if (row && !this.live && row.fresh_until > now.toISOString()) {
      if (row.used_at < daysBefore(now, 1)) await this.touch(source, op, args).catch(() => undefined);
      return this.kept(source, row);
    }
    let data: unknown;
    try {
      data = await read();
    } catch (error) {
      if (!row) throw error;
      this.failed.set(source, why(error));
      return this.kept(source, row);
    }
    await this.keep(source, op, args, data, now).catch((error: unknown) => console.error(JSON.stringify({ event: "list_not_kept", op: `${source}:${op}`, message: error instanceof Error ? error.message : String(error) })));
    return data;
  }

  /** What the page has to say about the age of its lists, for its top. */
  notes(timeZone: string): string[] {
    const at = (source: PassSource) => moment(this.readAt.get(source)!, timeZone);
    const old = PASS_SOURCES.filter((source) => this.failed.has(source));
    const kept = PASS_SOURCES.filter((source) => this.readAt.has(source) && !this.failed.has(source));
    return [
      ...old.map((source) => `${PASS_SOURCE_LABEL[source]} could not be read just now. ${this.failed.get(source)} What is below from ${PASS_SOURCE_LABEL[source]} was read ${at(source)} and can be out of date: tell the student.`),
      ...(kept.length ? [`Lists below were read earlier: ${kept.map((source) => `${PASS_SOURCE_LABEL[source]} ${at(source)}`).join(", ")}. If the student has done something on a site since, fetch again with options {"fresh": true}.`] : []),
    ];
  }

  /** Something was done on the site: what is kept is only good for when the site can't be read. */
  async outdate(sources: readonly PassSource[]): Promise<void> {
    if (!sources.length) return;
    await this.db
      .prepare(`UPDATE kept_lists SET fresh_until = ?1 WHERE fresh_until > ?1 AND source IN (${sources.map((_source, index) => `?${index + 2}`).join(", ")})`)
      .bind(this.now().toISOString(), ...sources)
      .run();
  }

  /** The student signed out, or signed in, perhaps as somebody else. */
  async forget(source: string): Promise<void> {
    // "moodle:marks" is what marks.ts keeps next to the lists.
    await this.db.prepare("DELETE FROM kept_lists WHERE source = ?1 OR source LIKE ?1 || ':%'").bind(source).run();
  }

  /** Reads again the lists of a site that were opened in the last days. */
  async refresh(source: PassSource, read: (op: string, args: Args) => Promise<unknown>): Promise<{ read: number; failed: number; reasons?: string[] }> {
    const { results } = await this.db
      .prepare("SELECT op, args FROM kept_lists WHERE source = ? AND used_at >= ? ORDER BY used_at DESC LIMIT ?")
      .bind(source, daysBefore(this.now(), IN_USE_DAYS), REFRESH_AT_MOST)
      .all<{ op: string; args: string }>();
    const waiting = results.filter((row) => LISTS.has(`${source}:${row.op}`));
    const count = { read: 0, failed: 0 };
    const reasons = new Set<string>();
    await Promise.all(
      Array.from({ length: REFRESH_AT_ONCE }, async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          const args = JSON.parse(next.args) as Args;
          const now = this.now();
          try {
            await this.keep(source, next.op, args, await read(next.op, args), now, false);
            count.read += 1;
          } catch (error) {
            // The copy stays, out of date. The next page that needs it reads the site and says why not.
            count.failed += 1;
            reasons.add(`${next.op}: ${reasonOf(error)}`);
          }
        }
      }),
    );
    return reasons.size ? { ...count, reasons: [...reasons].slice(0, 5) } : count;
  }

  async prune(): Promise<void> {
    await this.db.prepare("DELETE FROM kept_lists WHERE used_at < ?").bind(daysBefore(this.now(), DROP_AFTER_DAYS)).run();
  }

  private kept(source: PassSource, row: Row): unknown {
    const before = this.readAt.get(source);
    if (!before || row.read_at < before) this.readAt.set(source, row.read_at);
    return JSON.parse(row.data_json);
  }

  private row(source: PassSource, op: string, args: Args): Promise<Row | null> {
    return this.db.prepare("SELECT data_json, read_at, fresh_until, used_at FROM kept_lists WHERE source = ? AND op = ? AND args = ?").bind(source, op, keyOf(args)).first<Row>();
  }

  private async touch(source: PassSource, op: string, args: Args): Promise<void> {
    await this.db.prepare("UPDATE kept_lists SET used_at = ? WHERE source = ? AND op = ? AND args = ?").bind(this.now().toISOString(), source, op, keyOf(args)).run();
  }

  /** `asked` is when the site was asked: an action that finished after that is not in the answer. */
  private async keep(source: PassSource, op: string, args: Args, data: unknown, asked: Date, used = true): Promise<void> {
    const json = JSON.stringify(data);
    if (json === undefined || json.length > MAX_CHARS) return;
    const now = this.now();
    await this.db
      .prepare(
        `INSERT INTO kept_lists (source, op, args, data_json, read_at, fresh_until, used_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT (source, op, args) DO UPDATE SET
           data_json = excluded.data_json,
           read_at = excluded.read_at,
           fresh_until = CASE WHEN kept_lists.fresh_until > ?5 AND kept_lists.fresh_until <= ?7 THEN kept_lists.fresh_until ELSE excluded.fresh_until END,
           used_at = CASE WHEN ?8 THEN excluded.used_at ELSE kept_lists.used_at END`,
      )
      .bind(source, op, keyOf(args), json, asked.toISOString(), new Date(asked.getTime() + FRESH_MINUTES * 60_000).toISOString(), now.toISOString(), used ? 1 : 0)
      .run();
  }
}

/** A failure for the log: no addresses, because those can carry a session key. */
function reasonOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/https?:\S+/g, "<address>").replace(/\b(sesskey|token|key)=\S+/gi, "$1=…").slice(0, 160);
}

/** The same arguments in any order are the same list. */
function keyOf(args: Args): string {
  return JSON.stringify(Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))));
}

function daysBefore(at: Date, days: number): string {
  return new Date(at.getTime() - days * 86_400_000).toISOString();
}
