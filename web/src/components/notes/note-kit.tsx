"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { Pin } from "lucide-react";
import { ClientBadge } from "@/components/BrandMark";
import { relativeTime } from "@/lib/date";
import { colors, radii } from "@/styles/tokens.stylex";
import type { Note } from "@/types";

export const NOTE_TITLE_LIMIT = 120;
export const NOTE_BODY_LIMIT = 20_000;

/** A note's title, or its first line when it has none. */
export function noteHeading(note: Pick<Note, "title" | "body">): string {
  if (note.title.trim()) return note.title.trim();
  const line = note.body.split("\n").find((entry) => entry.trim()) ?? "";
  return line.trim().slice(0, 80) || "Untitled";
}

/** The text after the heading, on one line, for a list row. */
export function notePreview(note: Pick<Note, "title" | "body">): string {
  const lines = note.body.split("\n").map((line) => line.trim()).filter(Boolean);
  const rest = note.title.trim() ? lines : lines.slice(1);
  return rest.join(" ").replace(/\s+/g, " ").slice(0, 140);
}

/** Who wrote it, in the student's words. */
export function authorLabel(note: Note): string | null {
  return note.author === "you" ? null : `From ${note.author}`;
}

export type NoteState = "open" | "answered" | null;

export function noteState(note: Note): NoteState {
  if (!note.forAgent) return null;
  return note.reply ? "answered" : "open";
}

const s = stylex.create({
  meta: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    fontSize: 12,
    lineHeight: "16px",
    color: colors.muted,
  },
  sep: { color: colors.faint },
  waiting: { color: colors.fg, fontWeight: 500 },
  pin: { flexShrink: 0, color: colors.fg2 },
  truncate: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 },
  dot: {
    width: 6,
    height: 6,
    flexShrink: 0,
    borderRadius: radii.pill,
    backgroundColor: colors.warningText,
  },
});

/** One quiet line under a note's heading: pinned, who wrote it, whether the agent answered, when. */
export function NoteMeta({ note, nowMs, preview = true }: { note: Note; nowMs: number; preview?: boolean }) {
  const state = noteState(note);
  const parts: React.ReactNode[] = [];
  if (state === "open") {
    parts.push(
      <span key="state" {...stylex.props(s.waiting)}>
        Waiting for your agent
      </span>,
    );
  } else if (state === "answered") {
    parts.push(
      <span key="state" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
        <ClientBadge actorId={note.repliedById ?? "other"} name={note.repliedBy} size="sm" />
        {note.repliedBy ?? "Your agent"} replied
      </span>,
    );
  } else if (note.author !== "you") {
    parts.push(
      <span key="author" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
        <ClientBadge actorId={note.authorId} name={note.author} size="sm" />
        {note.author}
      </span>,
    );
  }
  const text = preview ? notePreview(note) : "";
  if (text && state === null) parts.push(<span key="preview" {...stylex.props(s.truncate)}>{text}</span>);
  parts.push(
    <span key="time" style={{ whiteSpace: "nowrap" }}>
      {relativeTime(note.updatedAt, nowMs)}
    </span>,
  );
  return (
    <span {...stylex.props(s.meta)}>
      {note.pinned ? <Pin size={11} strokeWidth={1.8} aria-label="Pinned" {...stylex.props(s.pin)} /> : null}
      {parts.map((part, i) => (
        <React.Fragment key={i}>
          {i > 0 ? <span aria-hidden="true" {...stylex.props(s.sep)}>·</span> : null}
          {part}
        </React.Fragment>
      ))}
    </span>
  );
}

export function WaitingDot() {
  return <span aria-label="Waiting for your agent" {...stylex.props(s.dot)} />;
}
