// /me: the student's own page (blueprint, "人写给 agent 看的"). One Markdown text with a heading
// for each kind of thing: how they like to be helped, what they aim for, who they work with, this
// week's plan, and notes. They edit it on the panel; an agent reads it on every front page and
// adds to it when they agree. Every change is a version, so any of them can be taken back.

import { listTasks, setTaskStatus, type Task, type TaskStatus } from "./checklist";

export const ME_SECTIONS = ["Preferences", "Goals", "Teammates", "This week", "Notes"] as const;
export const ME_LIMIT = 12_000;
const KEEP_VERSIONS = 200;
/** The student, in `author`; anything else is an agent's app name. */
export const YOU = "you";

export interface MeVersion {
  /** 0 when nothing was ever written. */
  id: number;
  content: string;
  author: string;
  updatedAt: string | null;
}

export interface MeChange {
  id: number;
  /** The version it changed: going back to it takes this change out. */
  before: number;
  at: string;
  author: string;
  /** Only checkboxes changed. */
  tick: boolean;
  added: string[];
  removed: string[];
}

export class MeError extends Error {}

interface Row {
  id: number;
  content: string;
  author: string;
  kind: "edit" | "tick";
  created_at: string;
}

export class MePage {
  constructor(
    private readonly db: D1Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async current(): Promise<MeVersion> {
    return (await this.version("SELECT * FROM me_page ORDER BY id DESC LIMIT 1")) ?? { id: 0, content: "", author: YOU, updatedAt: null };
  }

  /** The page as one change left it; id 0 is the empty page before the first. */
  async at(id: number): Promise<MeVersion | null> {
    return id === 0 ? { id: 0, content: "", author: YOU, updatedAt: null } : this.version("SELECT * FROM me_page WHERE id = ?", id);
  }

  /** Writes the page if `base` is still the newest version; null when someone else wrote first. */
  async save(base: number, content: string, author: string, kind: Row["kind"] = "edit"): Promise<MeVersion | null> {
    if (content.length > ME_LIMIT) throw new MeError(`The page holds ${ME_LIMIT.toLocaleString("en")} characters. Take something out first.`);
    const at = this.now().toISOString();
    const row = await this.db
      .prepare(
        `INSERT INTO me_page (content, author, kind, created_at)
         SELECT ?, ?, ?, ? WHERE COALESCE((SELECT MAX(id) FROM me_page), 0) = ?
         RETURNING id`,
      )
      .bind(content, author, kind, at, base)
      .first<{ id: number }>();
    if (!row) return null;
    // A run of ticks is one change in the history, not one each.
    const superseded = kind === "tick" ? [this.db.prepare("DELETE FROM me_page WHERE id = ? AND kind = 'tick' AND author = ?").bind(base, author)] : [];
    await this.db.batch([...superseded, this.db.prepare("DELETE FROM me_page WHERE id <= (SELECT id FROM me_page ORDER BY id DESC LIMIT 1 OFFSET ?)").bind(KEEP_VERSIONS)]);
    return { id: row.id, content, author, updatedAt: at };
  }

  /** Changes the newest page, again if someone else saves meanwhile. */
  async change(author: string, edit: (content: string) => string, kind: Row["kind"] = "edit"): Promise<{ before: MeVersion; after: MeVersion }> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const before = await this.current();
      const content = edit(before.content);
      if (content === before.content) return { before, after: before };
      const after = await this.save(before.id, content, author, kind);
      if (after) return { before, after };
    }
    throw new MeError("The page kept changing while this was saved. Try again.");
  }

  /** Sets one task. Its line may have moved since the student saw it, so the text decides. */
  setTask(author: string, line: number, text: string, status: TaskStatus): Promise<{ after: MeVersion }> {
    return this.change(
      author,
      (content) => {
        const same = listTasks(content).filter((task) => task.text === text);
        const task = same.find((candidate) => candidate.line === line) ?? (same.length === 1 ? same[0] : undefined);
        if (!task) throw new MeError("That task changed on the page.");
        return setTaskStatus(content, task.line, status);
      },
      "tick",
    );
  }

  /** Newest first: who changed the page, when, and which lines. */
  async history(limit = 30): Promise<MeChange[]> {
    const { results } = await this.db.prepare("SELECT * FROM me_page ORDER BY id DESC LIMIT ?").bind(limit + 1).all<Row>();
    return results.slice(0, limit).map((row, index) => ({
      id: row.id,
      before: results[index + 1]?.id ?? 0,
      at: row.created_at,
      author: row.author,
      tick: row.kind === "tick",
      ...changedLines(results[index + 1]?.content ?? "", row.content),
    }));
  }

  private async version(sql: string, ...values: unknown[]): Promise<MeVersion | null> {
    const row = await this.db.prepare(sql).bind(...values).first<Row>();
    return row ? { id: row.id, content: row.content, author: row.author, updatedAt: row.created_at } : null;
  }
}

function changedLines(before: string, after: string): Pick<MeChange, "added" | "removed"> {
  const lines = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const without = (from: string[], other: string[]) => {
    const left = new Map<string, number>();
    for (const line of other) left.set(line, (left.get(line) ?? 0) + 1);
    return from.filter((line) => {
      const count = left.get(line) ?? 0;
      if (count) left.set(line, count - 1);
      return count === 0;
    });
  };
  const [old, now] = [lines(before), lines(after)];
  return { added: without(now, old), removed: without(old, now) };
}

// --- sections ------------------------------------------------------------------------------------

interface Section {
  name: string;
  /** Lines from the heading up to the next one. */
  start: number;
  end: number;
}

function sectionsOf(lines: string[]): Section[] {
  const starts = lines.flatMap((line, start) => {
    const heading = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    return heading ? [{ name: heading[1]!, start }] : [];
  });
  return starts.map((section, index) => ({ ...section, end: starts[index + 1]?.start ?? lines.length }));
}

const sameName = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();

/** What stands under a heading, or "" when there is nothing. */
export function readSection(content: string, name: string): string {
  const lines = content.split(/\r?\n/);
  const section = sectionsOf(lines).find((candidate) => sameName(candidate.name, name));
  return section ? lines.slice(section.start + 1, section.end).join("\n").trim() : "";
}

/** Replaces what stands under a heading, or adds to its end. A missing heading is put in order. */
export function writeSection(content: string, name: string, text: string, how: "add" | "replace"): string {
  // A heading inside the text would start a section of its own.
  const body = text.replace(/\r\n/g, "\n").trim().replace(/^#{1,2}(?=\s)/gm, "###");
  const lines = content.trim() ? content.replace(/\r\n/g, "\n").trimEnd().split("\n") : [];
  const sections = sectionsOf(lines);
  const section = sections.find((candidate) => sameName(candidate.name, name));
  if (!section) {
    const order = ME_SECTIONS.findIndex((known) => sameName(known, name));
    if (order < 0) throw new MeError(`The page has no "${name}". Use one of: ${[...new Set([...ME_SECTIONS, ...sections.map((entry) => entry.name)])].join(", ")}.`);
    const next = sections.find((candidate) => ME_SECTIONS.findIndex((known) => sameName(known, candidate.name)) > order);
    const at = next?.start ?? lines.length;
    return join(lines.slice(0, at), [`## ${ME_SECTIONS[order]}`, "", body], lines.slice(at));
  }
  const old = lines.slice(section.start + 1, section.end).join("\n").trim();
  const isList = (line: string | undefined) => /^\s*[-*]\s/.test(line ?? "");
  const joint = isList(old.split("\n").at(-1)) && isList(body.split("\n")[0]) ? "\n" : "\n\n";
  const next = how === "replace" || !old ? body : `${old}${joint}${body}`;
  return join(lines.slice(0, section.start), [lines[section.start]!, "", next], lines.slice(section.end));
}

function join(...parts: string[][]): string {
  return `${parts.map((part) => part.join("\n").trim()).filter(Boolean).join("\n\n")}\n`;
}

// --- for the panel -------------------------------------------------------------------------------

export type MeBlock = { type: "heading"; text: string } | { type: "prose"; markdown: string } | { type: "tasks"; items: Task[] };

export interface MeSection {
  name: string;
  /** What stands under the heading, as written. */
  text: string;
  blocks: MeBlock[];
}

/** Every section, empty ones too, with tasks apart from prose; `line` counts from the top of the page. */
export function meSections(content: string): MeSection[] {
  const lines = content.split(/\r?\n/);
  const tasks = new Map(listTasks(content).map((task) => [task.line, task]));
  const written = sectionsOf(lines);
  const others = written.filter((section) => !ME_SECTIONS.some((known) => sameName(known, section.name)));
  return [...ME_SECTIONS, ...others.map((section) => section.name)].map((name) => {
    const section = written.find((candidate) => sameName(candidate.name, name));
    const blocks: MeBlock[] = [];
    for (let line = section ? section.start + 1 : 0; line < (section?.end ?? 0); line += 1) {
      const task = tasks.get(line);
      const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(lines[line]!);
      const last = blocks.at(-1);
      if (task) last?.type === "tasks" ? last.items.push(task) : blocks.push({ type: "tasks", items: [task] });
      else if (heading) blocks.push({ type: "heading", text: heading[1]! });
      else if (last?.type === "prose") last.markdown += `\n${lines[line]}`;
      else if (lines[line]!.trim()) blocks.push({ type: "prose", markdown: lines[line]! });
    }
    return { name, text: readSection(content, name), blocks };
  });
}
