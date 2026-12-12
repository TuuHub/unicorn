"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { Pin } from "lucide-react";
import { ClientBadge } from "@/components/ClientLogo";
import { shortAgo } from "@/lib/date";
import { colors, text, leading } from "@/styles/tokens.stylex";
import type { Note } from "@/types";

export const NOTE_TITLE_LIMIT = 120;
export const NOTE_BODY_LIMIT = 20_000;

/** A note's title, or its first line when it has none. */
export function noteHeading(note: Pick<Note, "title" | "body">): string {
  if (note.title.trim()) return note.title.trim();
  const line = note.body.split("\n").find((entry) => entry.trim()) ?? "";
  return line.trim().slice(0, 80) || "Untitled";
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
    fontSize: text.caption,
    lineHeight: leading.caption,
    color: colors.muted,
  },
  waiting: { color: colors.fg, fontWeight: 500 },
  pin: { flexShrink: 0, color: colors.fg2 },
});

/**
 * One short line under a note's heading, readable at a glance: pinned, whether the agent owes or
 * gave an answer (or wrote it), and how long ago. Never the note's text.
 */
export function NoteMeta({ note, nowMs }: { note: Note; nowMs: number }) {
  const state = noteState(note);
  const ago = shortAgo(note.updatedAt, nowMs);
  return (
    <span {...stylex.props(s.meta)}>
      {note.pinned ? <Pin size={11} strokeWidth={1.8} aria-label="Pinned" {...stylex.props(s.pin)} /> : null}
      {state === "open" ? <span {...stylex.props(s.waiting)}>Waiting</span> : null}
      {state === "answered" ? (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
          <ClientBadge actorId={note.repliedById ?? "other"} name={note.repliedBy} size="sm" />
          Replied
        </span>
      ) : null}
      {state === null && note.author !== "you" ? <ClientBadge actorId={note.authorId} name={note.author} size="sm" /> : null}
      <span style={{ whiteSpace: "nowrap" }}>{ago === "now" ? "just now" : `${ago} ago`}</span>
    </span>
  );
}
