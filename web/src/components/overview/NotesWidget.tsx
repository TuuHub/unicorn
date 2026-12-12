"use client";

import React, { useRef, useState } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { ArrowRight, ArrowUp, Bot, Lock } from "lucide-react";
import { NoteMeta, noteHeading } from "@/components/notes/note-kit";
import { useNow } from "@/lib/use-now";
import { useFit, type Fit } from "@/lib/widget-fit";
import { usePanelActions, usePanelSelector } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii, text, leading } from "@/styles/tokens.stylex";
import { widget as w } from "@/styles/widget";
import type { Note } from "@/types";

// How many of the latest notes fit at each width (widget-fit tiers).
const SHOWN: Record<Fit, number> = { xs: 3, s: 4, m: 6, l: 8 };

const s = stylex.create({
  body: { paddingTop: 10, paddingBottom: 8, gap: 6 },
  capture: {
    display: "flex",
    flexDirection: "column",
    borderRadius: radii.md,
    backgroundColor: { default: colors.surface2, ":focus-within": colors.surface },
    boxShadow: { default: "none", ":focus-within": `0 0 0 1px ${colors.border}` },
    transitionProperty: "background-color, box-shadow",
    transitionDuration: "140ms",
  },
  input: {
    width: "100%",
    minHeight: 38,
    maxHeight: 160,
    resize: "none",
    margin: 0,
    paddingTop: 9,
    paddingBottom: 9,
    paddingLeft: 11,
    paddingRight: 11,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.fg,
    fontFamily: "inherit",
    fontSize: text.small,
    lineHeight: leading.small,
    outline: "none",
    fieldSizing: "content",
  },
  bar: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    paddingLeft: 6,
    paddingRight: 6,
    paddingBottom: 6,
  },
  toggle: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    height: 26,
    paddingLeft: 8,
    paddingRight: 9,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.control },
    color: { default: colors.muted, ":hover": colors.fg },
    fontSize: text.caption,
    fontWeight: 500,
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
  },
  toggleOn: {
    backgroundColor: { default: colors.control, ":hover": colors.controlHover },
    color: { default: colors.fg, ":hover": colors.fg },
  },
  send: {
    display: "grid",
    placeItems: "center",
    width: 26,
    height: 26,
    marginLeft: "auto",
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: colors.control, ":hover": colors.controlHover, ":disabled": "transparent" },
    color: { default: colors.fg, ":disabled": colors.faint },
    cursor: { default: "pointer", ":disabled": "default" },
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
  },
  hint: { fontSize: text.caption, color: colors.muted },
  list: { display: "flex", flexDirection: "column", marginLeft: -8, marginRight: -8 },
  row: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    minWidth: 0,
    paddingTop: 7,
    paddingBottom: 7,
    paddingLeft: 8,
    paddingRight: 8,
    borderRadius: radii.md,
    color: colors.fg,
    textDecoration: "none",
    backgroundColor: { default: "transparent", ":hover": colors.surface2 },
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
    outlineOffset: -2,
  },
  rowTitle: { fontSize: text.small, fontWeight: 500, lineHeight: leading.small, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  privateMeta: { display: "inline-flex", alignItems: "center", gap: 5, fontSize: text.caption, lineHeight: leading.caption, color: colors.muted },
  empty: { margin: 0, paddingTop: 6, paddingBottom: 6, fontSize: text.small, lineHeight: leading.small, color: colors.muted },
  error: { margin: 0, fontSize: text.caption, color: colors.dangerText },
});

/**
 * The notebook on the Overview: jot a note in one line, or leave one for your agent, and see the
 * latest few (more as the widget gets wider). The whole notebook is on the Notes page.
 */
export const NotesWidget = React.memo(function NotesWidget({ title }: { title: string }) {
  const notebook = usePanelSelector((s) => s.data?.overview.notebook);
  const { saveNote } = usePanelActions();
  const now = useNow();
  const [draft, setDraft] = useState("");
  const [forAgent, setForAgent] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const notes: Note[] = React.useMemo(() => (notebook?.notes ?? []).filter((note) => !note.archivedAt), [notebook]);
  // The old private scratchpad, until the student moves or deletes it on the Notes page.
  const hasPrivate = Boolean(notebook?.privateNote);
  const open = notebook?.openForAgent ?? 0;
  const fit = useFit();

  const submit = async () => {
    const body = draft.trim();
    if (!body || saving) return;
    setSaving(true);
    setError(null);
    const saved = await saveNote({ action: "create", body, forAgent: forAgent ? "1" : "0" });
    setSaving(false);
    if (!saved.ok) {
      setError(saved.error);
      return;
    }
    setDraft("");
    setForAgent(false);
    input.current?.focus();
  };

  const meta = open ? `${open} waiting` : null;

  return (
    <>
      <div {...stylex.props(w.head)}>
        <div {...stylex.props(w.titleRow)}>
          <h2 {...stylex.props(w.title)}>{title}</h2>
          {meta ? <span {...stylex.props(w.meta)}>{meta}</span> : null}
        </div>
        <Link href="/panel/notes/" {...stylex.props(ui.moreLink)}>
          <span>All notes</span>
          <ArrowRight size={12} strokeWidth={1.7} />
        </Link>
      </div>
      <div {...stylex.props(w.body, s.body)}>
        <form
          {...stylex.props(s.capture)}
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <textarea
            ref={input}
            aria-label={forAgent ? "Message for your agent" : "New note"}
            value={draft}
            rows={1}
            maxLength={20_000}
            placeholder={forAgent ? "Ask your agent…" : "Jot something…"}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
            {...stylex.props(s.input)}
          />
          <div {...stylex.props(s.bar)}>
            <button
              type="button"
              aria-pressed={forAgent}
              title="Your agent does it and replies under the note"
              onClick={() => setForAgent((v) => !v)}
              {...stylex.props(s.toggle, forAgent && s.toggleOn)}
            >
              <Bot size={13} strokeWidth={1.8} />
              For my agent
            </button>
            {draft.trim() ? <span {...stylex.props(s.hint)}>Enter to save</span> : null}
            <button type="submit" aria-label="Save note" title="Save note" disabled={!draft.trim() || saving} {...stylex.props(s.send)}>
              <ArrowUp size={14} strokeWidth={2} />
            </button>
          </div>
        </form>
        {error ? (
          <p role="alert" {...stylex.props(s.error)}>
            {error}
          </p>
        ) : null}
        {notes.length || hasPrivate ? (
          <div {...stylex.props(s.list)}>
            {hasPrivate ? (
              <Link href="/panel/notes/?id=private" {...stylex.props(s.row)}>
                <span {...stylex.props(s.rowTitle)}>Private note</span>
                <span {...stylex.props(s.privateMeta)}>
                  <Lock size={11} strokeWidth={1.8} aria-hidden="true" />
                  Only you
                </span>
              </Link>
            ) : null}
            {notes.slice(0, SHOWN[fit] - (hasPrivate ? 1 : 0)).map((note) => (
              <Link key={note.id} href={`/panel/notes/?id=${note.id}`} {...stylex.props(s.row)}>
                <span {...stylex.props(s.rowTitle)}>{noteHeading(note)}</span>
                <NoteMeta note={note} nowMs={now.getTime()} />
              </Link>
            ))}
          </div>
        ) : (
          <p {...stylex.props(s.empty)}>No notes yet.</p>
        )}
      </div>
    </>
  );
});
