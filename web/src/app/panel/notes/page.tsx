"use client";

import React, { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { Archive, ArchiveRestore, ArrowLeft, ArrowUpRight, Bot, Lock, Pin, PinOff, Plus, RotateCcw, Search, StickyNote, Trash2 } from "lucide-react";
import Link from "next/link";
import { ClientBadge } from "@/components/ClientLogo";
import { NoteMeta, NOTE_BODY_LIMIT, NOTE_TITLE_LIMIT, noteHeading, noteState } from "@/components/notes/note-kit";
import { PageFrame } from "@/components/Shell";
import { SegmentedControl } from "@/components/SegmentedControl";
import { formatIn, relativeTime } from "@/lib/date";
import { MarkdownText } from "@/lib/markdown";
import { useNow } from "@/lib/use-now";
import { usePanelActions, usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii, text, leading, tracking } from "@/styles/tokens.stylex";
import type { Note } from "@/types";

type Filter = "all" | "agent" | "archived";

const SPLIT = "@media (max-width: 900px)";

const s = stylex.create({
  layout: {
    display: "grid",
    gridTemplateColumns: { default: "300px minmax(0, 1fr)", [SPLIT]: "minmax(0, 1fr)" },
    gap: 16,
    alignItems: "start",
  },
  side: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    position: { default: "sticky", [SPLIT]: "static" },
    top: 16,
    minWidth: 0,
  },
  // On a narrow screen the list and the open note don't fit side by side, and stacked the note
  // lands below the fold where a tap seems to do nothing. So it shows one or the other.
  sideHidden: { display: { default: "flex", [SPLIT]: "none" } },
  pane: { minWidth: 0, display: "flex", flexDirection: "column", gap: 8 },
  paneHidden: { display: { default: "flex", [SPLIT]: "none" } },
  back: { display: { default: "none", [SPLIT]: "inline-flex" }, alignSelf: "flex-start" },
  search: { position: "relative" },
  searchIcon: { position: "absolute", left: 10, top: 10, color: colors.muted, pointerEvents: "none" },
  searchInput: { paddingLeft: 30 },
  list: { display: "flex", flexDirection: "column", gap: 1 },
  item: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    width: "100%",
    minWidth: 0,
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 10,
    paddingRight: 10,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: { default: "transparent", ":hover": colors.surface2 },
    color: colors.fg,
    textAlign: "left",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
    outlineOffset: -2,
  },
  itemActive: { backgroundColor: { default: colors.control, ":hover": colors.control } },
  // The note shown by default on a wide screen; on a narrow one nothing is open yet.
  itemDefault: { backgroundColor: { default: colors.control, [SPLIT]: "transparent" } },
  itemTitle: { fontSize: text.small, fontWeight: 500, lineHeight: leading.small, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  listEmpty: { paddingTop: 10, paddingLeft: 10, fontSize: text.small, color: colors.muted },
  editor: { minWidth: 0, display: "flex", flexDirection: "column" },
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
    paddingTop: 12,
    paddingBottom: 10,
    paddingLeft: 24,
    paddingRight: 12,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  headMeta: { display: "flex", alignItems: "center", gap: 6, minWidth: 0, fontSize: text.caption, color: colors.muted },
  tools: { display: "flex", alignItems: "center", gap: 4, flexShrink: 0 },
  toggleOn: { backgroundColor: colors.control, color: colors.fg },
  title: {
    width: "100%",
    margin: 0,
    paddingTop: 18,
    paddingBottom: 4,
    paddingLeft: 24,
    paddingRight: 24,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.fg,
    fontFamily: "inherit",
    fontSize: text.heading,
    lineHeight: leading.heading,
    fontWeight: 600,
    letterSpacing: tracking.title,
    outline: "none",
    "::placeholder": { color: colors.faint },
  },
  body: {
    width: "100%",
    minHeight: 160,
    margin: 0,
    paddingTop: 6,
    paddingBottom: 18,
    paddingLeft: 24,
    paddingRight: 24,
    borderWidth: 0,
    resize: "none",
    backgroundColor: "transparent",
    color: colors.fg,
    fontFamily: "inherit",
    fontSize: text.body,
    lineHeight: leading.body,
    outline: "none",
    fieldSizing: "content",
    "::placeholder": { color: colors.faint },
  },
  agentLine: {
    marginTop: 0,
    marginBottom: 0,
    marginLeft: 24,
    marginRight: 24,
    paddingTop: 12,
    paddingBottom: 14,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    fontSize: text.small,
    lineHeight: leading.small,
    color: colors.muted,
  },
  reply: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    marginLeft: 24,
    marginRight: 24,
    paddingTop: 14,
    paddingBottom: 18,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  replyHead: { display: "flex", alignItems: "center", gap: 8, fontSize: text.small, color: colors.muted },
  replyWho: { color: colors.fg, fontWeight: 500 },
  replyBody: { maxWidth: "66ch", fontSize: text.body, lineHeight: leading.prose, color: colors.fg },
  foot: { display: "flex", alignItems: "center", gap: 8, paddingLeft: 24, paddingRight: 24, paddingBottom: 14, fontSize: text.caption, color: colors.muted },
  error: { color: colors.dangerText },
  push: { marginLeft: "auto" },
  privateMeta: { display: "inline-flex", alignItems: "center", gap: 5, fontSize: text.caption, lineHeight: leading.caption, color: colors.muted },
  privateBody: {
    paddingTop: 18,
    paddingBottom: 24,
    paddingLeft: 24,
    paddingRight: 24,
    fontSize: text.body,
    lineHeight: leading.prose,
    color: colors.fg,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  agentRow: { display: "flex", alignItems: "center", flexWrap: "wrap", columnGap: 8, rowGap: 6 },
  agentText: { flex: "1 1 260px", minWidth: 0 },
  inlineLink: { color: colors.fg, textDecoration: "underline", textUnderlineOffset: 2, textDecorationColor: colors.border },
});

type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";

function NotesContent() {
  const params = useSearchParams();
  const router = useRouter();
  const { data } = usePanelData();
  const { saveNote, pushToast } = usePanelActions();
  const now = useNow();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(params.get("id"));

  const all = useMemo(() => data?.overview.notebook?.notes ?? [], [data]);
  const shown = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((note) => {
      if (filter === "archived" ? !note.archivedAt : note.archivedAt) return false;
      if (filter === "agent" && !note.forAgent) return false;
      const text = `${note.title}\n${note.body}\n${note.reply ?? ""}`.toLowerCase();
      return terms.every((term) => text.includes(term));
    });
  }, [all, filter, query]);
  const privateNote = data?.overview.notebook?.privateNote ?? null;
  const privateShown = Boolean(privateNote) && filter === "all" && !query.trim();
  const showPrivate = privateShown && selectedId === PRIVATE_ID;
  const selected = showPrivate ? null : (all.find((note) => note.id === selectedId) ?? shown[0] ?? null);

  const narrow = () => window.matchMedia("(max-width: 900px)").matches;
  const select = (id: string) => {
    setSelectedId(id);
    router.replace(`/panel/notes/?id=${id}`, { scroll: false });
    if (narrow()) window.scrollTo({ top: 0 });
  };
  const backToList = () => {
    setSelectedId(null);
    router.replace("/panel/notes/", { scroll: false });
  };

  const create = async () => {
    const saved = await saveNote({ action: "create", title: "", body: "" });
    if (!saved.ok || !saved.note) {
      pushToast(saved.ok ? "Couldn't add a note." : saved.error, { tone: "error" });
      return;
    }
    setFilter("all");
    setQuery("");
    select(saved.note.id);
  };

  if (!data) return null;
  const live = all.filter((note) => !note.archivedAt);
  const open = live.filter((note) => noteState(note) === "open").length;
  const subtitle = live.length
    ? `${live.length} note${live.length === 1 ? "" : "s"}${open ? ` · ${open} waiting` : ""}`
    : undefined;

  return (
    <PageFrame
      title="Notes"
      subtitle={subtitle}
      actions={
        <button type="button" onClick={() => void create()} {...stylex.props(ui.btn)}>
          <Plus size={14} strokeWidth={1.8} />
          New note
        </button>
      }
      wide
    >
      <div {...stylex.props(s.layout)}>
        <nav aria-label="Notes" {...stylex.props(s.side, selectedId !== null && s.sideHidden)}>
          <div {...stylex.props(s.search)}>
            <Search size={14} strokeWidth={1.8} {...stylex.props(s.searchIcon)} />
            <input type="search" aria-label="Search notes" placeholder="Search notes" value={query} onChange={(e) => setQuery(e.target.value)} {...stylex.props(ui.input, s.searchInput)} />
          </div>
          <SegmentedControl<Filter>
            layoutKey="notes-filter"
            ariaLabel="Show"
            fill
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "All" },
              { value: "agent", label: "For agent", ...(open ? { count: open } : {}) },
              { value: "archived", label: "Archived" },
            ]}
          />
          <div {...stylex.props(s.list)}>
            {privateShown && privateNote ? (
              <button type="button" aria-current={showPrivate ? "true" : undefined} onClick={() => select(PRIVATE_ID)} {...stylex.props(s.item, showPrivate && s.itemActive)}>
                <span {...stylex.props(s.itemTitle)}>Private note</span>
                <span {...stylex.props(s.privateMeta)}>
                  <Lock size={11} strokeWidth={1.8} aria-hidden="true" />
                  Only you
                </span>
              </button>
            ) : null}
            {shown.map((note) => {
              const active = selected?.id === note.id;
              return (
                <button key={note.id} type="button" aria-current={active ? "true" : undefined} onClick={() => select(note.id)} {...stylex.props(s.item, active && (selectedId === null ? s.itemDefault : s.itemActive))}>
                  <span {...stylex.props(s.itemTitle)}>{noteHeading(note)}</span>
                  <NoteMeta note={note} nowMs={now.getTime()} />
                </button>
              );
            })}
            {shown.length === 0 && !privateShown ? (
              <span {...stylex.props(s.listEmpty)}>
                {query ? "No matches." : filter === "agent" ? "Nothing waiting." : filter === "archived" ? "Nothing archived." : "No notes yet."}
              </span>
            ) : null}
          </div>
        </nav>

        <div {...stylex.props(s.pane, selectedId === null && s.paneHidden)}>
          <button type="button" onClick={backToList} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm, s.back)}>
            <ArrowLeft size={14} strokeWidth={1.8} />
            All notes
          </button>
          {showPrivate && privateNote ? (
            <PrivateNote text={privateNote.text} onDone={() => setSelectedId(null)} />
          ) : selected ? (
            <NoteEditor
              key={selected.id}
              note={selected}
              zone={data.meta.timezone}
              nowMs={now.getTime()}
              wakeTargets={data.overview.notebook?.wakeTargets ?? []}
              onDeleted={() => setSelectedId(null)}
            />
          ) : (
            <section {...stylex.props(ui.card)}>
              <div {...stylex.props(ui.cardBody, ui.empty)}>
                <StickyNote size={22} strokeWidth={1.6} style={{ opacity: 0.5 }} />
                <span>No notes yet.</span>
              </div>
            </section>
          )}
        </div>
      </div>
    </PageFrame>
  );
}

const PRIVATE_ID = "private";

/**
 * The Notes widget's old scratchpad. It was promised to be private, so it stays out of the
 * notebook (which every connected agent reads) until the student moves it there.
 */
function PrivateNote({ text, onDone }: { text: string; onDone: () => void }) {
  const { saveNote, pushToast } = usePanelActions();
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const run = async (action: "share-private" | "delete-private", done: string) => {
    setBusy(true);
    const saved = await saveNote({ action });
    setBusy(false);
    if (!saved.ok) pushToast(saved.error, { tone: "error" });
    else {
      pushToast(done);
      onDone();
    }
  };
  return (
    <article {...stylex.props(ui.card, s.editor)} aria-label="Private note">
      <header {...stylex.props(s.head)}>
        <span {...stylex.props(s.headMeta)}>
          <Lock size={12} strokeWidth={1.8} aria-hidden="true" />
          <span>Only you see this. Your agent can&apos;t.</span>
        </span>
        <div {...stylex.props(s.tools)}>
          <button type="button" disabled={busy} onClick={() => void run("share-private", "Moved to your notes.")} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
            Move to shared notes
          </button>
          <button
            type="button"
            disabled={busy}
            aria-label={confirmDelete ? "Click again to delete" : "Delete"}
            title={confirmDelete ? "Click again to delete" : "Delete"}
            onBlur={() => setConfirmDelete(false)}
            onClick={() => (confirmDelete ? void run("delete-private", "Deleted.") : setConfirmDelete(true))}
            {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm, confirmDelete ? ui.btnDanger : ui.btnIcon)}
          >
            <Trash2 size={14} strokeWidth={1.8} />
            {confirmDelete ? "Click again to delete" : null}
          </button>
        </div>
      </header>
      <div {...stylex.props(s.privateBody)}>{text}</div>
    </article>
  );
}

/** An open message with words in it, that nothing has woken the agent for yet. */
function needsWake(note: Note, title: string, body: string): boolean {
  return note.forAgent && !note.reply && !note.archivedAt && !note.wake && Boolean(title.trim() || body.trim());
}

function NoteEditor({ note, zone, nowMs, wakeTargets, onDeleted }: { note: Note; zone: string; nowMs: number; wakeTargets: string[]; onDeleted: () => void }) {
  const { saveNote, pushToast } = usePanelActions();
  const [title, setTitle] = useState(note.title);
  const [body, setBody] = useState(note.body);
  const [state, setState] = useState<SaveState>("idle");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const pending = useRef<{ title?: string; body?: string }>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const woke = useRef(false);
  const focused = useRef(false);
  const fresh = useRef(!note.title && !note.body);
  const [waking, setWaking] = useState(false);
  // What leaving the note needs to know, kept current for the unmount and pagehide handlers.
  const latest = useRef({ note, title, body, canWake: wakeTargets.length > 0 });
  latest.current = { note, title, body, canWake: wakeTargets.length > 0 };

  // An agent or another device changed it: take the new text unless the student is typing here.
  useEffect(() => {
    if (focused.current || Object.keys(pending.current).length) return;
    setTitle(note.title);
    setBody(note.body);
  }, [note.title, note.body]);

  const flush = async (): Promise<boolean> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    while (inFlight.current) {
      const prevOk = await inFlight.current;
      if (!Object.keys(pending.current).length && !inFlight.current) return prevOk;
    }
    const fields = pending.current;
    if (!Object.keys(fields).length) return true;
    pending.current = {};
    setState("saving");
    let run: Promise<boolean> | null = null;
    run = (async () => {
      let currentFields: { title?: string; body?: string } = fields;
      while (true) {
        const saved = await saveNote({ action: "update", id: latest.current.note.id, ...(currentFields as Record<string, string>) });
        if (!saved.ok) {
          pending.current = { ...currentFields, ...pending.current };
          setState("error");
          return false;
        }
        if (!Object.keys(pending.current).length) {
          setState("saved");
          return true;
        }
        currentFields = pending.current;
        pending.current = {};
      }
    })();
    inFlight.current = run;
    try {
      return await run;
    } finally {
      if (inFlight.current === run) inFlight.current = null;
    }
  };

  const change = (field: "title" | "body", value: string) => {
    woke.current = false;
    if (field === "title") setTitle(value);
    else setBody(value);
    pending.current = { ...pending.current, [field]: value };
    setState("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 700);
  };

  // Leaving a message the student wrote here wakes their agent (ADR-0063), once it is all written:
  // never while they type, so the agent never gets half a sentence.
  const wakeOnLeave = () => {
    if (woke.current) return;
    const { note: current, title: t, body: b, canWake } = latest.current;
    if (canWake && needsWake(current, t, b)) {
      woke.current = true;
      void saveNote({ action: "wake", id: current.id });
    }
  };

  const flushAndWake = () => {
    if (Object.keys(pending.current).length || inFlight.current) {
      void flush().then((ok) => {
        if (ok && !Object.keys(pending.current).length && !inFlight.current) wakeOnLeave();
      });
    } else {
      wakeOnLeave();
    }
  };

  // Leaving a note saves it; leaving a new note that was never written in removes it.
  useEffect(
    () => () => {
      if (Object.keys(pending.current).length || inFlight.current) flushAndWake();
      else if (fresh.current) void saveNote({ action: "delete", id: note.id });
      else wakeOnLeave();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  // Closing the tab or switching away flushes any pending edit (keepalive: true) before waking.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flushAndWake();
    };
    const onPageHide = () => flushAndWake();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const wakeNow = async () => {
    setWaking(true);
    await flush();
    const saved = await saveNote({ action: "wake", id: note.id });
    setWaking(false);
    if (!saved.ok) pushToast(saved.error, { tone: "error" });
  };
  useEffect(() => {
    if (title || body) fresh.current = false;
  }, [title, body]);

  const set = async (fields: Record<string, string>, done?: string) => {
    await flush();
    const saved = await saveNote({ action: "update", id: note.id, ...fields });
    if (!saved.ok) pushToast(saved.error, { tone: "error" });
    else if (done) pushToast(done);
  };

  const askAgain = async () => {
    const saved = await saveNote({ action: "ask-again", id: note.id });
    if (!saved.ok) pushToast(saved.error, { tone: "error" });
  };

  const remove = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      setTimeout(() => setConfirmDelete(false), 3000);
      return;
    }
    fresh.current = false;
    pending.current = {};
    const saved = await saveNote({ action: "delete", id: note.id });
    if (!saved.ok) pushToast(saved.error, { tone: "error" });
    else onDeleted();
  };

  const status = noteState(note);
  const savedLine =
    state === "saving" || state === "dirty" ? "Saving…" : state === "saved" ? "Saved" : null;
  const archived = Boolean(note.archivedAt);

  return (
    <article {...stylex.props(ui.card, s.editor)} aria-label={noteHeading(note)}>
      <header {...stylex.props(s.head)}>
        <span {...stylex.props(s.headMeta)}>
          {note.author !== "you" ? (
            <>
              <ClientBadge actorId={note.authorId} name={note.author} size="sm" />
              <span>Written by {note.author}</span>
              <span aria-hidden="true">·</span>
            </>
          ) : null}
          <span>{formatIn(note.createdAt, zone, { day: "numeric", month: "short", year: "numeric" })}</span>
        </span>
        <div {...stylex.props(s.tools)}>
          <button
            type="button"
            aria-pressed={note.forAgent}
            disabled={archived}
            title="Your agent does it and replies under the note"
            onClick={() => void set({ forAgent: note.forAgent ? "0" : "1" })}
            {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm, note.forAgent && s.toggleOn)}
          >
            <Bot size={13} strokeWidth={1.8} />
            For my agent
          </button>
          <button
            type="button"
            aria-pressed={note.pinned}
            aria-label={note.pinned ? "Unpin" : "Pin to the top"}
            title={note.pinned ? "Unpin" : "Pin to the top"}
            onClick={() => void set({ pinned: note.pinned ? "0" : "1" })}
            {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm, ui.btnIcon)}
          >
            {note.pinned ? <PinOff size={14} strokeWidth={1.8} /> : <Pin size={14} strokeWidth={1.8} />}
          </button>
          <button
            type="button"
            aria-label={archived ? "Restore" : "Archive"}
            title={archived ? "Restore" : "Archive"}
            onClick={() => void set({ archived: archived ? "0" : "1" }, archived ? "Restored." : "Archived. It's under Archived.")}
            {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm, ui.btnIcon)}
          >
            {archived ? <ArchiveRestore size={14} strokeWidth={1.8} /> : <Archive size={14} strokeWidth={1.8} />}
          </button>
          <button
            type="button"
            aria-label={confirmDelete ? "Click again to delete" : "Delete"}
            title={confirmDelete ? "Click again to delete" : "Delete"}
            onClick={() => void remove()}
            {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm, confirmDelete ? ui.btnDanger : ui.btnIcon)}
          >
            <Trash2 size={14} strokeWidth={1.8} />
            {confirmDelete ? "Click again to delete" : null}
          </button>
        </div>
      </header>
      <input
        aria-label="Title"
        data-own-size
        value={title}
        maxLength={NOTE_TITLE_LIMIT}
        placeholder="Title"
        readOnly={archived}
        onFocus={() => (focused.current = true)}
        onBlur={() => {
          focused.current = false;
          void flush();
        }}
        onChange={(e) => change("title", e.target.value)}
        {...stylex.props(s.title)}
      />
      <textarea
        aria-label="Note"
        value={body}
        maxLength={NOTE_BODY_LIMIT}
        placeholder={note.forAgent ? "What should your agent do?" : "Write…"}
        readOnly={archived}
        autoFocus={!note.title && !note.body}
        spellCheck
        onFocus={() => (focused.current = true)}
        onBlur={() => {
          focused.current = false;
          void flush();
        }}
        onChange={(e) => change("body", e.target.value)}
        {...stylex.props(s.body)}
      />
      {status === "open" ? (
        <div {...stylex.props(s.agentLine, s.agentRow)}>
          <span title={note.wake && !note.wake.ok ? note.wake.text : undefined} {...stylex.props(s.agentText, note.wake && !note.wake.ok && s.error)}>
            {note.wake ? (note.wake.ok ? `Woke ${note.wake.text.replace(/^Woke |\.$/g, "")} · ${relativeTime(note.wake.at, nowMs)}` : "Couldn't wake your agent") : "Waiting for your agent"}
          </span>
          {note.wake?.ok && note.wake.link ? (
            <a href={note.wake.link} target="_blank" rel="noreferrer" {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
              Open run
              <ArrowUpRight size={13} strokeWidth={1.8} />
            </a>
          ) : null}
          {wakeTargets.length && !note.wake?.ok ? (
            <button
              type="button"
              title={note.wake?.text || `Starts ${wakeTargets.join(" and ")} now. Leaving this note does the same.`}
              disabled={waking || !(title.trim() || body.trim())}
              onClick={() => void wakeNow()}
              {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
            >
              {waking ? "Waking…" : note.wake ? "Try again" : "Wake now"}
            </button>
          ) : null}
          {!wakeTargets.length ? (
            <Link href="/panel/connect/#wake" title="Start your agent as soon as you leave a message" {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
              Set up wake-up
            </Link>
          ) : null}
        </div>
      ) : null}
      {status === "answered" ? (
        <section aria-label="Reply" {...stylex.props(s.reply)}>
          <div {...stylex.props(s.replyHead)}>
            <ClientBadge actorId={note.repliedById ?? "other"} name={note.repliedBy} size="sm" />
            <span {...stylex.props(s.replyWho)}>{note.repliedBy ?? "Your agent"}</span>
            <span>replied {note.repliedAt ? relativeTime(note.repliedAt, nowMs) : ""}</span>
            <button type="button" onClick={() => void askAgain()} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm, s.push)}>
              <RotateCcw size={13} strokeWidth={1.8} />
              Ask again
            </button>
          </div>
          <div {...stylex.props(s.replyBody)}>
            <MarkdownText markdown={note.reply ?? ""} />
          </div>
        </section>
      ) : null}
      <div {...stylex.props(s.foot)} role="status">
        {state === "error" ? (
          <span {...stylex.props(s.error)}>
            Not saved.{" "}
            <button type="button" onClick={() => void flush()} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
              Retry
            </button>
          </span>
        ) : (
          <span>{savedLine}</span>
        )}
        {body.length > NOTE_BODY_LIMIT - 1000 ? <span>{`${body.length.toLocaleString()} / ${NOTE_BODY_LIMIT.toLocaleString()}`}</span> : null}
      </div>
    </article>
  );
}

export default function NotesPage() {
  return (
    <Suspense fallback={null}>
      <NotesContent />
    </Suspense>
  );
}
