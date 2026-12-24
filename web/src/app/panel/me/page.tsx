"use client";

import React, { useEffect, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Pencil, Undo2 } from "lucide-react";
import { AskChip } from "@/components/AskChip";
import { ClientBadge } from "@/components/ClientLogo";
import { MeBlocks } from "@/components/me/MeBlocks";
import { PageFrame } from "@/components/Shell";
import { relativeTime } from "@/lib/date";
import { InlineMarkdown } from "@/lib/markdown";
import { StatusGlyph } from "@/lib/plan-tasks";
import { useCachedJson } from "@/lib/query-cache";
import { useNow } from "@/lib/use-now";
import { usePanelActions, usePanelSelector } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, text, leading } from "@/styles/tokens.stylex";
import type { MeChange, MeSection, TaskStatus } from "@/types";

const NARROW = "@media (max-width: 1060px)";

const s = stylex.create({
  layout: {
    display: "grid",
    gridTemplateColumns: { default: "minmax(0, 1fr) 264px", [NARROW]: "minmax(0, 1fr)" },
    columnGap: 48,
    rowGap: 36,
    alignItems: "start",
  },
  sections: { display: "flex", flexDirection: "column", gap: 28, maxWidth: 720 },
  section: { scrollMarginTop: 72 },
  body: { paddingTop: 12 },
  hint: { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 10, margin: 0, fontSize: text.small, lineHeight: leading.small, color: colors.muted },
  editor: { minHeight: 132, maxHeight: "60vh", fieldSizing: "content", fontSize: text.body, lineHeight: leading.prose },
  editorBar: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, marginTop: 10 },
  editorTip: { marginLeft: 6, fontSize: text.caption, lineHeight: leading.caption, color: colors.muted },
  error: { margin: 0, marginTop: 8, fontSize: text.small, lineHeight: leading.small, color: colors.dangerText },
  changes: { margin: 0, padding: 0, listStyle: "none" },
  change: { paddingTop: 12, paddingBottom: 12, borderTopWidth: { default: 1, ":first-child": 0 }, borderTopStyle: "solid", borderTopColor: colors.separator },
  who: { display: "flex", alignItems: "center", gap: 7, minHeight: 24, fontSize: text.small, lineHeight: leading.small, color: colors.muted },
  name: { fontWeight: 500, color: colors.fg },
  undo: { marginLeft: "auto" },
  line: { display: "flex", gap: 6, margin: 0, marginTop: 4, fontSize: text.small, lineHeight: leading.small, color: colors.fg2, overflowWrap: "anywhere" },
  lineGone: { color: colors.muted, textDecorationLine: "line-through", textDecorationColor: colors.faint },
});

/** What each section is for, shown while it is empty; `ask` is what an agent can do about it. */
const ABOUT: Record<string, { hint: string; ask?: string }> = {
  Preferences: { hint: "How you like to be helped: hints before answers, short replies, the language you think in." },
  Goals: { hint: "The marks you aim for, and what this semester is for." },
  Teammates: { hint: "Who you work with, and on what." },
  "This week": { hint: "This week’s tasks. Your Overview shows them as a board.", ask: "Plan my week." },
  Notes: { hint: "Anything else worth keeping." },
};

const slug = (name: string) => name.toLowerCase().replace(/\s+/g, "-");

export default function MePage() {
  const sections = usePanelSelector((st) => st.data?.me.sections);
  if (!sections) return null;
  const introduced = sections.some((section) => ["Preferences", "Goals", "Teammates"].includes(section.name) && section.text);
  return (
    <PageFrame title="Your page" subtitle="You and your agent both read this and write on it." actions={introduced ? null : <AskChip line="Get to know me." />}>
      <div {...stylex.props(s.layout)}>
        <div {...stylex.props(s.sections)}>
          {sections.map((section) => (
            <Section key={section.name} section={section} />
          ))}
        </div>
        <Changes />
      </div>
    </PageFrame>
  );
}

function Section({ section }: { section: MeSection }) {
  const [editing, setEditing] = useState(false);
  const about = ABOUT[section.name];
  return (
    <section id={slug(section.name)} aria-label={section.name} {...stylex.props(s.section)}>
      <div {...stylex.props(ui.cardHeadRow)}>
        <h2 {...stylex.props(ui.cardTitle)}>{section.name}</h2>
        {editing ? null : (
          <button type="button" onClick={() => setEditing(true)} aria-label={`Edit ${section.name}`} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
            <Pencil size={12.5} strokeWidth={1.7} aria-hidden="true" />
            Edit
          </button>
        )}
      </div>
      <div {...stylex.props(s.body)}>
        {editing ? (
          <Editor section={section} onClose={() => setEditing(false)} />
        ) : section.text ? (
          <MeBlocks blocks={section.blocks} />
        ) : (
          <div {...stylex.props(s.hint)}>
            {about?.hint ?? "Nothing here yet."}
            {about?.ask ? <AskChip line={about.ask} /> : null}
          </div>
        )}
      </div>
    </section>
  );
}

function Editor({ section, onClose }: { section: MeSection; onClose: () => void }) {
  const { writeMe } = usePanelActions();
  const [draft, setDraft] = useState(section.text);
  // What the section said when the student began; the server refuses to write over anything newer.
  const [was, setWas] = useState(section.text);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const latest = useRef(section.text);
  latest.current = section.text;

  useEffect(() => {
    const el = field.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const save = async () => {
    if (saving) return;
    if (draft === was) return onClose();
    setSaving(true);
    const result = await writeMe("section", { section: section.name, was, text: draft });
    if (result.ok) return onClose();
    setSaving(false);
    const moved = latest.current !== was;
    setError(moved ? `${section.name} changed while you were writing. Save again to keep yours, or cancel to see the new one.` : result.error);
    if (moved) setWas(latest.current);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <textarea
        ref={field}
        aria-label={section.name}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing) onClose();
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void save();
          }
        }}
        {...stylex.props(ui.textarea, s.editor)}
      />
      {error ? (
        <p role="alert" {...stylex.props(s.error)}>
          {error}
        </p>
      ) : null}
      <div {...stylex.props(s.editorBar)}>
        <button type="submit" disabled={saving} {...stylex.props(ui.btn, ui.btnSm)}>
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" onClick={onClose} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
          Cancel
        </button>
        <span {...stylex.props(s.editorTip)}>Start a line with - [ ] to make a task.</span>
      </div>
    </form>
  );
}

const SHOWN = 6;

function Changes() {
  const { data } = useCachedJson<{ changes: MeChange[] }>("/panel/api/me");
  const [all, setAll] = useState(false);
  const changes = data?.changes ?? [];
  if (!changes.length) return null;
  return (
    <aside aria-label="Changes">
      <div {...stylex.props(ui.cardHeadRow)}>
        <h2 {...stylex.props(ui.cardTitle)}>Changes</h2>
      </div>
      <ol {...stylex.props(s.changes)}>
        {(all ? changes : changes.slice(0, SHOWN)).map((change, newer) => (
          <Change key={change.id} change={change} newer={newer} />
        ))}
      </ol>
      {!all && changes.length > SHOWN ? (
        <button type="button" onClick={() => setAll(true)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
          Show {changes.length - SHOWN} more
        </button>
      ) : null}
    </aside>
  );
}

const LINES = 3;
const MARK: Record<string, TaskStatus> = { " ": "todo", "/": "doing", x: "done", X: "done" };

/** One line of the page without its Markdown: a task keeps its state, a section's own heading is left out. */
function plain(line: string): { text: string; status: TaskStatus | null } | null {
  if (/^##\s/.test(line)) return null;
  const task = /^[-*]\s+\[([ xX/])\]\s+(.*)$/.exec(line);
  return task ? { text: task[2]!, status: MARK[task[1]!]! } : { text: line.replace(/^([-*]|#+)\s+/, ""), status: null };
}

/** One change and the way back: the newest can be undone, an older one takes the later ones with it. */
function Change({ change, newer }: { change: MeChange; newer: number }) {
  const { writeMe, pushToast } = usePanelActions();
  const version = usePanelSelector((st) => st.data?.me.id ?? 0);
  const now = useNow();
  const [asking, setAsking] = useState(false);
  const lines = [...change.added.map((line) => ({ line, gone: false })), ...(change.tick ? [] : change.removed.map((line) => ({ line, gone: true })))].flatMap(({ line, gone }) => {
    const shown = plain(line);
    return shown ? [{ ...shown, gone }] : [];
  });

  const undo = async () => {
    if (newer && !asking) return setAsking(true);
    setAsking(false);
    const result = await writeMe("restore", { base: String(version), id: String(change.before) });
    if (!result.ok) pushToast(result.error, { tone: "error" });
  };

  return (
    <li {...stylex.props(s.change)}>
      <div {...stylex.props(s.who)}>
        {change.by ? <ClientBadge actorId={change.by.id} name={change.by.name} size="sm" /> : null}
        <span>
          <span {...stylex.props(s.name)}>{change.by?.name ?? "You"}</span> {relativeTime(change.at, now.getTime())}
        </span>
        <button
          type="button"
          onClick={() => void undo()}
          onBlur={() => setAsking(false)}
          title={newer ? "Go back to the page before this change" : "Undo this change"}
          aria-label={newer ? "Go back to the page before this change" : "Undo this change"}
          {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm, !asking && ui.btnIcon, s.undo)}
        >
          {asking ? `Undo this and ${newer} newer?` : <Undo2 size={13} strokeWidth={1.7} aria-hidden="true" />}
        </button>
      </div>
      {lines.slice(0, LINES).map((line, index) => (
        <p key={index} {...stylex.props(s.line, line.gone && s.lineGone)}>
          {line.status && !line.gone ? <StatusGlyph status={line.status} /> : null}
          <span>
            <InlineMarkdown text={line.text} />
          </span>
        </p>
      ))}
      {lines.length > LINES ? <p {...stylex.props(s.line, ui.muted)}>{lines.length - LINES} more {lines.length - LINES === 1 ? "line" : "lines"}</p> : null}
    </li>
  );
}
