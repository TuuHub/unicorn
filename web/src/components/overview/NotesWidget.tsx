"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { ArrowUp, ArrowUpRight } from "lucide-react";
import { MeBlocks } from "@/components/me/MeBlocks";
import { usePanelActions, usePanelSelector } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii, text, leading } from "@/styles/tokens.stylex";
import { widget as w } from "@/styles/widget";

const s = stylex.create({
  body: { paddingTop: 10, paddingBottom: 10, gap: 8 },
  // Takes the height the row gives it and scrolls past that, newest line in view.
  notes: { flex: "1 1 0", minHeight: 120, overflowY: "auto", overscrollBehavior: "contain", scrollbarWidth: "thin" },
  empty: { margin: 0, fontSize: text.small, lineHeight: leading.small, color: colors.muted },
  capture: {
    display: "flex",
    alignItems: "flex-end",
    gap: 4,
    marginLeft: -4,
    marginRight: -4,
    paddingRight: 5,
    borderRadius: radii.md,
    backgroundColor: { default: colors.surface2, ":focus-within": colors.surface },
    boxShadow: { default: "none", ":focus-within": `0 0 0 1px ${colors.border}` },
    transitionProperty: "background-color, box-shadow",
    transitionDuration: "140ms",
  },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 36,
    maxHeight: 120,
    resize: "none",
    margin: 0,
    paddingTop: 9,
    paddingBottom: 9,
    paddingLeft: 11,
    paddingRight: 4,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.fg,
    fontFamily: "inherit",
    fontSize: text.small,
    lineHeight: leading.small,
    outline: "none",
    fieldSizing: "content",
  },
  send: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: 26,
    height: 26,
    marginBottom: 5,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: colors.control, ":hover": colors.controlHover, ":disabled": "transparent" },
    color: { default: colors.fg, ":disabled": colors.faint },
    cursor: { default: "pointer", ":disabled": "default" },
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
  },
  error: { margin: 0, fontSize: text.caption, lineHeight: leading.caption, color: colors.dangerText },
});

/** The Notes on the student's page, with a line to add one. */
export const NotesWidget = React.memo(function NotesWidget({ title }: { title: string }) {
  const section = usePanelSelector((st) => st.data?.me.sections.find((entry) => entry.name === "Notes"));
  const { writeMe } = usePanelActions();
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const notes = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (notes.current) notes.current.scrollTop = notes.current.scrollHeight;
  }, [section?.text]);

  const add = async () => {
    const note = draft.trim();
    if (!note || saving) return;
    setSaving(true);
    const result = await writeMe("add", { section: "Notes", text: `- ${note.replace(/\s*\n\s*/g, " ")}` });
    setSaving(false);
    setError(result.ok ? null : result.error);
    if (result.ok) setDraft("");
  };

  return (
    <>
      <div {...stylex.props(w.head)}>
        <h2 {...stylex.props(w.title)}>{title}</h2>
        <Link href="/panel/me/#notes" {...stylex.props(ui.moreLink)}>
          <span>Edit</span>
          <ArrowUpRight size={12} strokeWidth={1.7} aria-hidden="true" />
        </Link>
      </div>
      <div {...stylex.props(w.body, s.body)}>
        <div ref={notes} {...stylex.props(s.notes)}>
          {section?.text ? <MeBlocks blocks={section.blocks} /> : <p {...stylex.props(s.empty)}>Nothing noted yet. Your agent reads these too.</p>}
        </div>
        {error ? (
          <p role="alert" {...stylex.props(s.error)}>
            {error}
          </p>
        ) : null}
        <form
          {...stylex.props(s.capture)}
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <textarea
            aria-label="New note"
            value={draft}
            rows={1}
            placeholder="Add a note…"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void add();
              }
            }}
            {...stylex.props(s.input)}
          />
          <button type="submit" aria-label="Save note" title="Save note" disabled={!draft.trim() || saving} {...stylex.props(s.send)}>
            <ArrowUp size={14} strokeWidth={2} aria-hidden="true" />
          </button>
        </form>
      </div>
    </>
  );
});
