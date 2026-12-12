"use client";

import React, { useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Repeat2 } from "lucide-react";
import { dissolve } from "@/lib/dissolve";
import { usePanelActions } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, text } from "@/styles/tokens.stylex";
import type { SerializedSuggestion } from "@/types";

// Habits learnt from what the student does (ADR-0058). Each one is a sentence they can keep or
// turn down; nothing reaches memory, and no deadline is hidden, until they say yes.

const WHERE: Record<SerializedSuggestion["target"], string> = {
  user: "your profile",
  notes: "notes",
  corrections: "rules",
};

function effect(s: SerializedSuggestion): string | null {
  if (s.kind === "deadline.hide") return "If you keep it, future ones like these are hidden from Deadlines, your agent and reminders. They stay listed under Hidden.";
  if (s.kind === "deadline.done") return "If you keep it, future ones like these count as done once their date passes.";
  return null;
}

function source(s: SerializedSuggestion): string {
  const n = `${s.count} time${s.count === 1 ? "" : "s"}`;
  if (s.kind === "deadline.hide") return `You hid ${s.count} of these`;
  if (s.kind === "deadline.done") return `You marked ${s.count} of these done`;
  if (s.proposedBy === "unicorn") return s.kind === "plan.rhythm" ? "Seen in when you tick tasks off" : `Seen ${n}`;
  return `${s.proposedBy} noticed this`;
}

function Row({ suggestion }: { suggestion: SerializedSuggestion }) {
  const { decideSuggestion } = usePanelActions();
  const ref = useRef<HTMLLIElement>(null);
  const [busy, setBusy] = useState(false);
  const decide = async (decision: "accept" | "reject") => {
    if (busy) return;
    setBusy(true);
    await dissolve(ref.current, 8);
    const ok = await decideSuggestion(suggestion.id, decision);
    if (!ok) {
      for (const a of ref.current?.getAnimations() ?? []) a.cancel();
      setBusy(false);
    }
  };
  const note = effect(suggestion);
  return (
    <li ref={ref} {...stylex.props(s.row)}>
      <Repeat2 size={14} strokeWidth={1.75} aria-hidden {...stylex.props(s.glyph)} />
      <div {...stylex.props(s.body)}>
        <p {...stylex.props(s.text)}>{suggestion.content}</p>
        {/* What keeping it does to the deadline list is the decision, so it reads as text, not small print. */}
        {note ? <p {...stylex.props(s.note)}>{note}</p> : null}
        <p {...stylex.props(s.meta)}>
          {source(suggestion)} · goes to {WHERE[suggestion.target]}
        </p>
      </div>
      <div {...stylex.props(s.actions)}>
        <button type="button" disabled={busy} onClick={() => void decide("accept")} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
          Keep it
        </button>
        <button type="button" disabled={busy} onClick={() => void decide("reject")} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
          Not true
        </button>
      </div>
    </li>
  );
}

export function Suggestions({
  items,
  title = "Noticed from what you do",
  hint = "Keep the ones that are true. Your agent reads them; the ones you turn down are not suggested again.",
}: {
  items: SerializedSuggestion[];
  title?: string;
  hint?: string | null;
}) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title} {...stylex.props(s.wrap)}>
      <header {...stylex.props(s.head)}>
        <h2 {...stylex.props(s.title)}>{title}</h2>
        <span {...stylex.props(s.count)}>{items.length}</span>
      </header>
      {hint ? <p {...stylex.props(s.hint)}>{hint}</p> : null}
      <ul {...stylex.props(s.list)}>
        {items.map((item) => (
          <Row key={item.id} suggestion={item} />
        ))}
      </ul>
    </section>
  );
}

const s = stylex.create({
  wrap: {
    marginBottom: 28,
  },
  head: {
    display: "flex",
    alignItems: "baseline",
    gap: 8,
    marginBottom: 2,
  },
  title: {
    margin: 0,
    fontSize: text.small,
    fontWeight: 500,
    color: colors.fg,
  },
  count: {
    fontSize: text.caption,
    color: colors.faint,
    fontVariantNumeric: "tabular-nums",
  },
  hint: {
    margin: 0,
    marginBottom: 8,
    fontSize: text.caption,
    lineHeight: 1.5,
    color: colors.muted,
  },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
  },
  row: {
    display: "grid",
    gridTemplateColumns: "16px minmax(0, 1fr) auto",
    alignItems: "start",
    columnGap: 10,
    rowGap: 8,
    paddingBlock: 10,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    "@media (max-width: 560px)": {
      gridTemplateColumns: "16px minmax(0, 1fr)",
    },
  },
  glyph: {
    marginTop: 2,
    color: colors.faint,
  },
  body: {
    minWidth: 0,
  },
  text: {
    margin: 0,
    fontSize: text.small,
    lineHeight: 1.5,
    color: colors.fg,
    textWrap: "pretty",
  },
  meta: {
    margin: 0,
    marginTop: 2,
    fontSize: text.caption,
    lineHeight: 1.5,
    color: colors.muted,
  },
  note: {
    margin: 0,
    marginTop: 2,
    fontSize: text.small,
    lineHeight: 1.5,
    color: colors.fg2,
  },
  actions: {
    display: "flex",
    gap: 4,
    alignSelf: "center",
    "@media (max-width: 560px)": {
      gridColumn: "2",
    },
  },
});
