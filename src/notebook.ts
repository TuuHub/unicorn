// ADR-0061: the notebook. The Overview's Notes widget and the Notes page show it, and the door's
// `notebook` / `write_note` tools read and write it, so the student and their agents share one
// set of notes.
//
// A note marked `forAgent` is a message the student left for their agent: it stays open until an
// agent answers it with `reply`, and every new door session is told about the open ones. That is
// as close to two-way as MCP allows; the server cannot start a conversation (MCP 2026-07-28).
//
// Agents never delete or rewrite a note the student wrote. They add their own notes, append to any
// note (the addition is signed), and reply to messages left for them.

import type { Waker } from "./agent-hooks";
import { bumpDataEpoch } from "./db-cache";

export const NOTE_TITLE_LIMIT = 120;
export const NOTE_BODY_LIMIT = 20_000;
export const NOTE_REPLY_LIMIT = 4_000;
export const NOTEBOOK_LIMIT = 500;
export const YOU = "you";

export interface Note {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  /** "you" for the student, otherwise the agent that wrote it ("Claude", "ChatGPT"). */
  author: string;
  /** A message for the student's agent. Open until it has a reply. */
  forAgent: boolean;
  reply: string | null;
  repliedBy: string | null;
  repliedAt: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  /** The last time unicorn woke the student's agent for this message (ADR-0063). */
  wake: NoteWake | null;
}

export interface NoteWake {
  at: string;
  ok: boolean;
  /** What happened, for the student: "Woke Claude routine." or why it failed. */
  text: string;
  /** The session the wake opened, when the hook says (a Claude Code routine does). */
  link: string | null;
}

export interface NoteQuery {
  query?: string;
  /** Only messages left for the agent that have no reply yet. */
  openForAgent?: boolean;
  archived?: boolean;
  limit?: number;
}

export class NotebookError extends Error {}

interface Row {
  id: string;
  title: string;
  body: string;
  pinned: number;
  author: string;
  for_agent: number;
  reply: string | null;
  replied_by: string | null;
  replied_at: string | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  woke_at?: string | null;
  wake_status?: string | null;
  wake_link?: string | null;
}

function parseWake(row: Row): NoteWake | null {
  if (!row.woke_at) return null;
  let status: { ok?: unknown; text?: unknown } = {};
  try {
    status = JSON.parse(row.wake_status ?? "{}");
  } catch {
    // An unreadable status still says when it happened.
  }
  return { at: row.woke_at, ok: status.ok === true, text: typeof status.text === "string" ? status.text : "", link: row.wake_link ?? null };
}

function toNote(row: Row): Note {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    pinned: row.pinned === 1,
    author: row.author,
    forAgent: row.for_agent === 1,
    reply: row.reply,
    repliedBy: row.replied_by,
    repliedAt: row.replied_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
    wake: parseWake(row),
  };
}

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return `n_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function clean(text: string, limit: number, what: string): string {
  const value = text.replace(/\r\n?/g, "\n");
  if (value.length > limit) throw new NotebookError(`${what} is limited to ${limit.toLocaleString("en")} characters.`);
  return value;
}

function cleanTitle(title: string): string {
  return clean(title.replace(/\s+/g, " ").trim(), NOTE_TITLE_LIMIT, "A title");
}

/** A note's title, or its first line when it has none. */
export function noteHeading(note: Pick<Note, "title" | "body">): string {
  if (note.title) return note.title;
  const line = note.body.split("\n").find((entry) => entry.trim()) ?? "";
  return line.trim().slice(0, 80) || "Untitled";
}

export class D1Notebook {
  constructor(
    private readonly db: D1Database,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async list(query: NoteQuery = {}): Promise<Note[]> {
    const where: string[] = [query.archived ? "archived_at IS NOT NULL" : "archived_at IS NULL"];
    const binds: unknown[] = [];
    if (query.openForAgent) where.push("for_agent = 1 AND reply IS NULL");
    const terms = (query.query ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 6);
    for (const term of terms) {
      where.push("(lower(title) LIKE ? ESCAPE '\\' OR lower(body) LIKE ? ESCAPE '\\' OR lower(coalesce(reply, '')) LIKE ? ESCAPE '\\')");
      const like = `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
      binds.push(like, like, like);
    }
    const limit = Math.min(Math.max(query.limit ?? 100, 1), NOTEBOOK_LIMIT);
    const rows = await this.db
      .prepare(`SELECT * FROM notebook WHERE ${where.join(" AND ")} ORDER BY pinned DESC, updated_at DESC LIMIT ?`)
      .bind(...binds, limit)
      .all<Row>();
    return rows.results.map(toNote);
  }

  async get(id: string): Promise<Note | null> {
    const row = await this.db.prepare("SELECT * FROM notebook WHERE id = ?").bind(id).first<Row>();
    return row ? toNote(row) : null;
  }

  async countOpenForAgent(): Promise<number> {
    const row = await this.db.prepare("SELECT COUNT(*) AS n FROM notebook WHERE archived_at IS NULL AND for_agent = 1 AND reply IS NULL").first<{ n: number }>();
    return row?.n ?? 0;
  }

  async create(input: { title?: string; body?: string; pinned?: boolean; forAgent?: boolean; author?: string }): Promise<Note> {
    const live = await this.db.prepare("SELECT COUNT(*) AS n FROM notebook WHERE archived_at IS NULL").first<{ n: number }>();
    if ((live?.n ?? 0) >= NOTEBOOK_LIMIT) throw new NotebookError(`The notebook holds ${NOTEBOOK_LIMIT} notes. Archive some first.`);
    const at = this.now().toISOString();
    const note: Note = {
      id: newId(),
      title: cleanTitle(input.title ?? ""),
      body: clean(input.body ?? "", NOTE_BODY_LIMIT, "A note"),
      pinned: Boolean(input.pinned),
      author: (input.author ?? YOU).slice(0, 40) || YOU,
      forAgent: Boolean(input.forAgent),
      reply: null,
      repliedBy: null,
      repliedAt: null,
      createdAt: at,
      updatedAt: at,
      archivedAt: null,
      wake: null,
    };
    await this.db
      .prepare(
        `INSERT INTO notebook (id, title, body, pinned, author, for_agent, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(note.id, note.title, note.body, note.pinned ? 1 : 0, note.author, note.forAgent ? 1 : 0, at, at)
      .run();
    bumpDataEpoch(this.db);
    return note;
  }

  /**
   * Changes what is given. Asking the agent again (forAgent true on a note that has a reply)
   * clears the reply, so the message is open once more.
   */
  async update(id: string, patch: { title?: string; body?: string; pinned?: boolean; forAgent?: boolean; archived?: boolean; askAgain?: boolean }): Promise<Note> {
    const note = await this.require(id);
    const next: Note = { ...note };
    if (patch.title !== undefined) next.title = cleanTitle(patch.title);
    if (patch.body !== undefined) next.body = clean(patch.body, NOTE_BODY_LIMIT, "A note");
    if (patch.pinned !== undefined) next.pinned = patch.pinned;
    if (patch.forAgent !== undefined) next.forAgent = patch.forAgent;
    if (patch.archived !== undefined) next.archivedAt = patch.archived ? (note.archivedAt ?? this.now().toISOString()) : null;
    const asked = Boolean(patch.askAgain || (patch.forAgent === true && !note.forAgent));
    if (asked) {
      next.reply = null;
      next.repliedBy = null;
      next.repliedAt = null;
      // A new question wakes the agent again.
      next.wake = null;
    }
    const contentChanged = next.title !== note.title || next.body !== note.body;
    next.updatedAt = contentChanged || patch.forAgent !== undefined || patch.askAgain ? this.now().toISOString() : note.updatedAt;
    await this.save(next, asked);
    return next;
  }

  /** Adds text to the end of a note, signed by whoever added it unless it is the student. */
  async append(id: string, text: string, by: string): Promise<Note> {
    const note = await this.require(id);
    if (note.archivedAt) throw new NotebookError("That note is archived.");
    const addition = text.trim();
    if (!addition) throw new NotebookError("Nothing to add.");
    const stamp = by === YOU ? "" : `\n\n— ${by}, ${this.now().toISOString().slice(0, 10)}`;
    const body = note.body ? `${note.body.replace(/\s+$/, "")}\n\n${addition}${stamp}` : `${addition}${stamp}`;
    return this.saveChanged({ ...note, body: clean(body, NOTE_BODY_LIMIT, "A note") });
  }

  /** An agent's answer to a message left for it. Replying again replaces the answer. */
  async answer(id: string, reply: string, by: string): Promise<Note> {
    const note = await this.require(id);
    if (!note.forAgent) throw new NotebookError("That note is not a message for the agent. Use append to add to it.");
    const text = clean(reply.trim(), NOTE_REPLY_LIMIT, "A reply");
    if (!text) throw new NotebookError("The reply is empty.");
    const at = this.now().toISOString();
    return this.saveChanged({ ...note, reply: text, repliedBy: by.slice(0, 40), repliedAt: at }, at);
  }

  /** Records that unicorn woke the agent for this message (ADR-0063). Leaves updatedAt alone. */
  async recordWake(id: string, wake: NoteWake): Promise<void> {
    await this.db
      .prepare("UPDATE notebook SET woke_at = ?, wake_status = ?, wake_link = ? WHERE id = ?")
      .bind(wake.at, JSON.stringify({ ok: wake.ok, text: wake.text }), wake.link, id)
      .run();
    bumpDataEpoch(this.db);
  }

  async remove(id: string): Promise<boolean> {
    const result = await this.db.prepare("DELETE FROM notebook WHERE id = ?").bind(id).run();
    bumpDataEpoch(this.db);
    return (result.meta?.changes ?? 0) > 0;
  }

  /**
   * The Notes widget used to keep one scratchpad in `settings` ("overview_widgets".notes), and
   * told the student only they saw it. It stays private until the student moves it here
   * themselves (`share-private` on the panel); this is that move. Its date is kept.
   */
  async importScratchpad(text: string, updatedAt: string | null): Promise<Note> {
    if (!text.trim()) throw new NotebookError("The private note is empty.");
    const note = await this.create({ body: text });
    if (!updatedAt) return note;
    await this.db.prepare("UPDATE notebook SET created_at = ?, updated_at = ? WHERE id = ?").bind(updatedAt, updatedAt, note.id).run();
    return { ...note, createdAt: updatedAt, updatedAt };
  }

  private async require(id: string): Promise<Note> {
    const note = await this.get(id);
    if (!note) throw new NotebookError(`No note "${id}".`);
    return note;
  }

  private async saveChanged(note: Note, at = this.now().toISOString()): Promise<Note> {
    const next = { ...note, updatedAt: at };
    await this.save(next);
    return next;
  }

  // The wake columns belong to recordWake, which can run while the student is still typing; a save
  // only ever clears them (asking again), never writes back an older wake.
  private async save(note: Note, clearWake = false): Promise<void> {
    await this.db
      .prepare(
        `UPDATE notebook SET title = ?, body = ?, pinned = ?, for_agent = ?, reply = ?, replied_by = ?, replied_at = ?,
         updated_at = ?, archived_at = ?${clearWake ? ", woke_at = NULL, wake_status = NULL, wake_link = NULL" : ""} WHERE id = ?`,
      )
      .bind(note.title, note.body, note.pinned ? 1 : 0, note.forAgent ? 1 : 0, note.reply, note.repliedBy, note.repliedAt, note.updatedAt, note.archivedAt, note.id)
      .run();
    bumpDataEpoch(this.db);
  }
}

// --- telling the student (ADR-0063) ------------------------------------------------------------

export type AgentNoteEvent = { kind: "reply" | "add" | "append"; note: Note; by: string; text: string };

function excerpt(text: string, limit = 280): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

/**
 * The notification for something an agent wrote, or null when it is not worth a message: an agent
 * adding to its own note is housekeeping.
 */
export function agentNoteMessage(event: AgentNoteEvent): { key: string; title: string; body: string; path: string } | null {
  const { note, by } = event;
  const heading = noteHeading(note);
  const path = `/panel/notes/?id=${note.id}`;
  if (event.kind === "reply") return { key: `note-reply:${note.id}:${note.repliedAt}`, title: `${by} replied to your note`, body: `“${heading}”\n\n${excerpt(event.text)}`, path };
  if (event.kind === "add") return { key: `note-add:${note.id}`, title: `${by} left you a note`, body: note.title ? `“${note.title}”\n\n${excerpt(note.body)}` : excerpt(note.body), path };
  if (note.author !== YOU) return null;
  return { key: `note-append:${note.id}:${note.updatedAt}`, title: `${by} added to your note`, body: `“${heading}”\n\n${excerpt(event.text)}`, path };
}

// --- the panel ---------------------------------------------------------------------------------

/** The old scratchpad, where it still lives: private to the student, never read by an agent. */
export interface PrivateScratchpad {
  text: string;
  updatedAt: string | null;
  clear(): Promise<void>;
}

/**
 * What the panel gets: the live notes, pinned on top and newest next, then the latest archived
 * ones, and the old private scratchpad when there is one. The scratchpad is never moved into the
 * notebook by itself: the widget promised "only you see these", and every connected agent reads
 * the notebook.
 */
export async function loadNotebookForPanel(db: D1Database, scratchpad: Pick<PrivateScratchpad, "text" | "updatedAt">, now: () => Date = () => new Date()) {
  const book = new D1Notebook(db, now);
  const [live, archived] = await Promise.all([book.list({ limit: 200 }).catch((): Note[] => []), book.list({ archived: true, limit: 50 }).catch((): Note[] => [])]);
  return {
    notes: [...live, ...archived],
    openForAgent: live.filter((note) => note.forAgent && !note.reply).length,
    privateNote: scratchpad.text.trim() ? { text: scratchpad.text, updatedAt: scratchpad.updatedAt } : null,
  };
}

/**
 * POST /panel/notes. `action`: create (title, body, pinned, forAgent), update (id plus any of
 * title, body, pinned, forAgent, archived), ask-again (id), wake (id), delete (id). Answers with
 * the note. share-private moves the old private scratchpad into the notebook (where agents can
 * read it) and delete-private removes it; only the student does either, from the panel.
 *
 * With a waker (ADR-0063), a message wakes the student's agent once it is written: a note created
 * as a message (the Overview widget), "Ask again", and `wake`, which the Notes page sends when the
 * student leaves a message they wrote there. Autosaves never wake anyone, so the agent never gets a
 * half-written sentence.
 */
export async function handleNotesPost(db: D1Database, form: FormData, now: Date, waker?: Waker, scratchpad?: PrivateScratchpad): Promise<Response> {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  const book = new D1Notebook(db, () => now);
  const text = (name: string) => (form.has(name) ? String(form.get(name) ?? "") : undefined);
  const flag = (name: string) => (form.has(name) ? form.get(name) === "1" || form.get(name) === "true" : undefined);
  const id = text("id") ?? "";
  const wake = async (note: Note, askedAgain: boolean): Promise<Note> => {
    if (!waker || !wantsWakeNote(note)) return note;
    try {
      const result = await waker.wake(note, askedAgain);
      return result ? { ...note, wake: result } : note;
    } catch {
      // The note is saved; a hook that fails is recorded on the hook and does not fail the save.
      return note;
    }
  };
  try {
    switch (text("action")) {
      case "create": {
        const note = await book.create({ title: text("title"), body: text("body"), pinned: flag("pinned"), forAgent: flag("forAgent") });
        if (waker?.background && wantsWakeNote(note)) {
          waker.background(wake(note, false));
          return json({ ok: true, note });
        }
        return json({ ok: true, note: await wake(note, false) });
      }
      case "update":
        return json({ ok: true, note: await book.update(id, { title: text("title"), body: text("body"), pinned: flag("pinned"), forAgent: flag("forAgent"), archived: flag("archived") }) });
      case "ask-again":
        return json({ ok: true, note: await wake(await book.update(id, { forAgent: true, askAgain: true }), true) });
      case "wake": {
        const note = await book.get(id);
        if (!note) throw new NotebookError(`No note "${id}".`);
        // Once per message (a failed wake can be tried again): asking again clears the wake, so a new
        // question wakes again.
        return json({ ok: true, note: note.wake?.ok ? note : await wake(note, false) });
      }
      case "delete":
        return json({ ok: await book.remove(id) });
      case "share-private": {
        if (!scratchpad?.text.trim()) throw new NotebookError("There is no private note.");
        const note = await book.importScratchpad(scratchpad.text, scratchpad.updatedAt);
        await scratchpad.clear();
        return json({ ok: true, note });
      }
      case "delete-private":
        if (scratchpad) await scratchpad.clear();
        return json({ ok: true });
      default:
        return json({ ok: false, error: "Unknown action." }, 400);
    }
  } catch (error) {
    if (error instanceof NotebookError) return json({ ok: false, error: error.message }, 400);
    throw error;
  }
}

/** Only an open message with words in it wakes anyone. */
export function wantsWakeNote(note: Note): boolean {
  return note.forAgent && !note.reply && !note.archivedAt && Boolean(note.title.trim() || note.body.trim());
}
