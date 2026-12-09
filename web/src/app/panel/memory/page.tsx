"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { AlertTriangle, Clock, Pencil, Search, X } from "lucide-react";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { AskChip } from "@/components/AskChip";
import { ClientBadge } from "@/components/BrandMark";
import { PageFrame } from "@/components/Shell";
import { dayMonth, shortAgo } from "@/lib/date";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii } from "@/styles/tokens.stylex";
import type { MemoryItemView, MemoryStoreView } from "@/types";

const SPLIT_BREAK = "@media (max-width: 1080px)";

const s = stylex.create({
  searchBar: {
    display: "flex",
    alignItems: "center",
    gap: 9,
    height: 36,
    paddingLeft: 11,
    paddingRight: 11,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    marginBottom: 20,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.fg,
    fontSize: 13.5,
    outline: "none",
  },
  layout: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) minmax(300px, 360px)",
      [SPLIT_BREAK]: "minmax(0, 1fr)",
    },
    gap: 20,
    alignItems: "start",
  },
  stores: {
    display: "flex",
    flexDirection: "column",
    gap: 18,
    minWidth: 0,
  },
  side: {
    position: {
      default: "sticky",
      [SPLIT_BREAK]: "static",
    },
    top: 20,
    maxHeight: {
      default: "calc(100dvh - 48px)",
      [SPLIT_BREAK]: "none",
    },
    display: "flex",
    flexDirection: "column",
  },
  sideBody: {
    overflowY: "auto",
    minHeight: 0,
  },
  entryRow: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  entryRowFirst: {
    borderTopWidth: 0,
  },
  entryBtn: {
    display: "flex",
    alignItems: "flex-start",
    gap: 10,
    width: "100%",
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 10,
    paddingRight: 10,
    marginLeft: -10,
    marginRight: -10,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.surface2,
    },
    textAlign: "left",
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: "120ms",
  },
  entryStale: {
    boxShadow: `inset 3px 0 0 ${colors.warning}`,
  },
  entryText: {
    fontSize: 13.5,
    lineHeight: "20px",
    color: colors.fg,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  chips: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
    marginTop: 5,
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    height: 18,
    paddingLeft: 6,
    paddingRight: 6,
    borderRadius: radii.xs,
    backgroundColor: colors.surface2,
    color: colors.muted,
    fontSize: 11,
  },
  staleNote: {
    display: "flex",
    alignItems: "flex-start",
    gap: 5,
    marginTop: 5,
    fontSize: 12,
    color: colors.warningText,
  },
  editBox: {
    paddingTop: 8,
    paddingBottom: 10,
  },
  // One framed surface: the text and its controls read as a single object being edited.
  editor: {
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    boxShadow: {
      default: `0 0 0 1px ${colors.border}`,
      ":focus-within": `0 0 0 1px ${colors.faint}, 0 0 0 4px ${colors.control}`,
    },
    transitionProperty: "box-shadow",
    transitionDuration: "150ms",
  },
  editText: {
    display: "block",
    width: "100%",
    minHeight: 60,
    margin: 0,
    paddingTop: 10,
    paddingBottom: 6,
    paddingLeft: 12,
    paddingRight: 12,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.fg,
    fontSize: 13.5,
    lineHeight: "20px",
    outline: "none",
    resize: "none",
    fieldSizing: "content",
  },
  editBar: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 8,
    paddingRight: 6,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  importance: {
    display: "inline-flex",
    alignItems: "center",
    gap: 8,
    fontSize: 12,
    color: colors.muted,
  },
  dots: {
    display: "inline-flex",
    alignItems: "center",
  },
  dot: {
    display: "grid",
    placeItems: "center",
    width: 18,
    height: 22,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    cursor: "pointer",
    outline: "none",
    "::after": {
      content: "''",
      width: 7,
      height: 7,
      borderRadius: radii.pill,
      backgroundColor: colors.surface3,
      transitionProperty: "background-color, transform",
      transitionDuration: "120ms",
    },
  },
  dotOn: {
    "::after": {
      content: "''",
      width: 7,
      height: 7,
      borderRadius: radii.pill,
      backgroundColor: colors.fg2,
    },
  },
  dotFocus: {
    "::after": {
      content: "''",
      width: 7,
      height: 7,
      borderRadius: radii.pill,
      transform: "scale(1.35)",
    },
  },
  importanceWord: {
    minWidth: 76,
    color: colors.fg2,
  },
  deleteBtn: {
    color: { default: colors.muted, ":hover": colors.dangerText },
    backgroundColor: { default: "transparent", ":hover": colors.dangerSoft },
    borderColor: "transparent",
  },
  deleteArmed: {
    color: colors.accentFg,
    backgroundColor: { default: colors.danger, ":hover": colors.danger },
  },
  saveHint: {
    marginLeft: 6,
    fontSize: 11,
    opacity: 0.6,
  },
  addRow: {
    display: "flex",
    gap: 8,
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  changeItem: {
    paddingTop: 12,
    paddingBottom: 12,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  changeFirst: {
    borderTopWidth: 0,
    paddingTop: 0,
  },
  changeHead: {
    display: "flex",
    alignItems: "center",
    gap: 9,
    fontSize: 13,
  },
  diffList: {
    listStyle: "none",
    margin: 0,
    paddingLeft: 31,
    display: "flex",
    flexDirection: "column",
    gap: 3,
    fontSize: 13,
  },
  diffDel: {
    color: colors.muted,
    textDecoration: "line-through",
    textDecorationColor: colors.faint,
  },
  resultRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingTop: 9,
    paddingBottom: 9,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  resultFirst: {
    borderTopWidth: 0,
    paddingTop: 2,
  },
  scoreBar: {
    width: 36,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.surface2,
    overflow: "hidden",
  },
});

const IMPORTANCE_LABELS: Record<number, string> = {
  1: "Trivia",
  2: "Low",
  3: "Normal",
  4: "High",
  5: "Never forget",
};

/** Five dots, read left to right: how hard your agent should hold on to this. */
function ImportancePicker({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [hover, setHover] = useState<number | null>(null);
  const shown = hover ?? value;
  return (
    <div {...stylex.props(s.importance)}>
      <span id="importance-label">Importance</span>
      <RadioGroup
        aria-labelledby="importance-label"
        value={String(value)}
        onValueChange={(v) => onChange(Number(v))}
        {...stylex.props(s.dots)}
        onMouseLeave={() => setHover(null)}
      >
        {[1, 2, 3, 4, 5].map((v) => (
          <Radio.Root
            key={v}
            value={String(v)}
            aria-label={IMPORTANCE_LABELS[v]}
            onMouseEnter={() => setHover(v)}
            className={(state) => stylex.props(s.dot, v <= shown && s.dotOn, state.checked && hover === null && s.dotFocus).className ?? ""}
          />
        ))}
      </RadioGroup>
      <span {...stylex.props(s.importanceWord)} aria-hidden="true">
        {IMPORTANCE_LABELS[shown]}
      </span>
    </div>
  );
}

const EMPTY_ASKS: Record<string, [string, string]> = {
  user: ["Nothing yet. Your agent writes this as it gets to know you.", "Get to know me."],
  notes: ["No follow-ups or decisions yet.", "What should you keep track of for me this week?"],
  corrections: ["No rules yet. Tell your agent when it gets something wrong.", "Remember that I never want reminders on Sundays."],
};

function MemoryStoreCard({
  store,
  nowMs,
  editingId,
  setEditingId,
}: {
  store: MemoryStoreView;
  nowMs: number;
  editingId: string | null;
  setEditingId: (id: string | null) => void;
}) {
  const { mutateMemory } = usePanel();
  const [newText, setNewText] = useState("");
  const [savingAdd, setSavingAdd] = useState(false);

  const onAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const content = newText.trim();
    if (!content || !store.writable || store.target === "term") return;
    setSavingAdd(true);
    const ok = await mutateMemory(store.target, { op: "add", content });
    setSavingAdd(false);
    if (ok) setNewText("");
  };

  return (
    <section {...stylex.props(ui.card)}>
      <div {...stylex.props(ui.cardHeadRow)}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <h2 {...stylex.props(ui.cardTitle)}>{store.title}</h2>
            <span {...stylex.props(ui.badge, ui.tabular)}>
              {store.items.length}
            </span>
          </div>
          <p {...stylex.props(ui.cardSub)}>{store.purpose}</p>
        </div>
        {store.updatedAt ? (
          <span {...stylex.props(ui.muted, ui.small, ui.tabular)}>
            {shortAgo(store.updatedAt, nowMs)}
          </span>
        ) : null}
      </div>

      <div {...stylex.props(ui.cardBody)}>
        {store.items.length === 0 ? (
          store.writable && EMPTY_ASKS[store.target] ? (
            <div {...stylex.props(ui.empty)}>
              <p style={{ margin: 0 }}>{EMPTY_ASKS[store.target][0]}</p>
              <AskChip align="center" line={EMPTY_ASKS[store.target][1]} />
            </div>
          ) : (
            <p {...stylex.props(ui.muted, ui.small)} style={{ margin: 0 }}>
              Filled after the first sync.
            </p>
          )
        ) : (
          <div>
            {store.items.map((item, idx) => (
              <MemoryEntryRow
                key={item.id}
                target={store.target}
                writable={store.writable}
                item={item}
                first={idx === 0}
                nowMs={nowMs}
                isEditing={editingId === item.id}
                onOpen={() => setEditingId(item.id)}
                onClose={() => setEditingId(null)}
              />
            ))}
          </div>
        )}

        {store.writable && store.target !== "term" ? (
          <form onSubmit={(e) => void onAdd(e)} {...stylex.props(s.addRow)}>
            <input
              type="text"
              value={newText}
              onChange={(e) => setNewText(e.target.value)}
              maxLength={1000}
              placeholder={store.target === "corrections" ? "Add a rule…" : "Add an entry…"}
              aria-label={`New ${store.title} entry`}
              {...stylex.props(ui.input, ui.inputInset)}
              style={{ flex: 1 }}
            />
            <button type="submit" disabled={savingAdd || !newText.trim()} {...stylex.props(ui.btn, ui.btnSecondary)}>
              {savingAdd ? "Adding…" : "Add"}
            </button>
          </form>
        ) : null}
      </div>
    </section>
  );
}

function MemoryEntryRow({
  target,
  writable,
  item,
  first,
  nowMs,
  isEditing,
  onOpen,
  onClose,
}: {
  target: MemoryStoreView["target"];
  writable: boolean;
  item: MemoryItemView;
  first: boolean;
  nowMs: number;
  isEditing: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  const { mutateMemory } = usePanel();
  const [draft, setDraft] = useState(item.text);
  const [importance, setImportance] = useState(item.importance);
  const [busy, setBusy] = useState(false);
  // Deleting takes a second click on the same button, so a stray click never loses a memory.
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    setDraft(item.text);
    setImportance(item.importance);
    setArmed(false);
  }, [item.text, item.importance, isEditing]);

  const submitOp = async (op: "edit" | "remove" | "confirm") => {
    if (target === "term") return;
    setBusy(true);
    const ok = await mutateMemory(target, {
      op,
      id: item.id,
      old: item.content,
      content: draft.trim(),
      importance: String(importance),
    });
    setBusy(false);
    if (ok) onClose();
  };

  if (isEditing && writable && target !== "term") {
    return (
      <div id={item.id} {...stylex.props(s.entryRow, first && s.entryRowFirst, s.editBox)}>
        <div {...stylex.props(s.editor)}>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={2}
            autoFocus
            aria-label="Memory text"
            onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void submitOp("edit");
              }
            }}
            {...stylex.props(s.editText)}
          />
          <div {...stylex.props(s.editBar)}>
            <ImportancePicker value={importance} onChange={setImportance} />
            <span style={{ flex: 1 }} />
            <button
              type="button"
              disabled={busy}
              onClick={() => (armed ? void submitOp("remove") : setArmed(true))}
              onBlur={() => setArmed(false)}
              {...stylex.props(ui.btn, ui.btnSm, s.deleteBtn, armed && s.deleteArmed)}
            >
              {armed ? "Click again to delete" : "Delete"}
            </button>
            {item.stale ? (
              <button type="button" disabled={busy} onClick={() => void submitOp("confirm")} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                Still true
              </button>
            ) : null}
            <button type="button" onClick={onClose} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || !draft.trim() || (draft.trim() === item.text.trim() && importance === item.importance)}
              onClick={() => void submitOp("edit")}
              title="Save (⌘ Enter)"
              {...stylex.props(ui.btn, ui.btnSm)}
            >
              {busy ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div id={item.id} {...stylex.props(s.entryRow, first && s.entryRowFirst)}>
      <button
        type="button"
        disabled={!writable}
        onClick={writable ? onOpen : undefined}
        {...stylex.props(s.entryBtn, item.stale && s.entryStale)}
        style={!writable ? { cursor: "default" } : undefined}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div {...stylex.props(s.entryText)}>{item.text}</div>
          <div {...stylex.props(s.chips)}>
            {item.course ? (
              <Link
                href={`/panel/units/?code=${encodeURIComponent(item.course)}`}
                onClick={(e) => e.stopPropagation()}
                {...stylex.props(ui.badge, ui.badgeCourse)}
              >
                {item.course}
              </Link>
            ) : null}
            {item.importance !== 3 ? (
              <span {...stylex.props(s.chip)} title={`Importance ${item.importance} of 5`}>
                {"●".repeat(item.importance)}
                <span style={{ opacity: 0.25 }}>{"●".repeat(5 - item.importance)}</span>
              </span>
            ) : null}
            {item.expiresAt ? (
              <span {...stylex.props(s.chip)}>
                <Clock size={10} />
                Until {dayMonth(item.expiresAt)}
              </span>
            ) : null}
            {item.useCount > 0 ? <span {...stylex.props(s.chip)}>Used {item.useCount}×</span> : null}
            {item.actor ? <span {...stylex.props(s.chip)}>{item.actor}</span> : item.author === "user" ? <span {...stylex.props(s.chip)}>You</span> : null}
          </div>
          {item.stale ? (
            <div {...stylex.props(s.staleNote)}>
              <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>
                Source changed {shortAgo(item.stale.at, nowMs)}: {item.stale.title} ({item.stale.type.replace(".", " ")}). Still true?
              </span>
            </div>
          ) : null}
        </div>
        {writable ? <Pencil size={13} style={{ opacity: 0.35, flexShrink: 0, marginTop: 3 }} /> : null}
      </button>
    </div>
  );
}

interface SearchHit {
  score: number;
  item: { id: string; storeTitle: string; text: string; course: string | null };
}

export default function MemoryPage() {
  const { data, undoMemoryChange } = usePanel();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [searchQ, setSearchQ] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);
  const [undoingId, setUndoingId] = useState<number | null>(null);

  useEffect(() => {
    const q = searchQ.trim();
    if (!q) {
      setSearchHits(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      fetch(`/panel/api/memory-search?q=${encodeURIComponent(q)}`, { credentials: "same-origin" })
        .then((r) => r.json())
        .then((json: { ok?: boolean; results?: SearchHit[] }) => {
          if (!cancelled && json.ok) setSearchHits(json.results ?? []);
        })
        .catch(() => {});
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQ]);

  if (!data) return null;
  const nowMs = Date.parse(data.meta.now);
  const { memory } = data;

  return (
    <PageFrame
      title="Memory"
      subtitle="What your agents know about you"
      wide
    >
      <div {...stylex.props(s.searchBar)}>
        <Search size={15} style={{ opacity: 0.55 }} />
        <input
          type="search"
          value={searchQ}
          onChange={(e) => setSearchQ(e.target.value)}
          placeholder="Search memory the way agents do…"
          aria-label="Search memory"
          data-mem-search-input
          {...stylex.props(s.searchInput)}
        />
        {searchQ ? (
          <button type="button" onClick={() => setSearchQ("")} aria-label="Clear search" {...stylex.props(ui.btn, ui.btnGhost, ui.btnIcon)}>
            <X size={14} />
          </button>
        ) : null}
        <span {...stylex.props(ui.muted, ui.small, ui.tabular)} style={{ whiteSpace: "nowrap" }}>
          {memory.total} entr{memory.total === 1 ? "y" : "ies"}
          {memory.stale ? ` · ${memory.stale} may be stale` : ""}
        </span>
      </div>

      {searchHits !== null ? (
        <section {...stylex.props(ui.card)} style={{ marginBottom: 18 }} data-mem-results>
          <div {...stylex.props(ui.cardHeadRow)}>
            <h2 {...stylex.props(ui.cardTitle)}>
              {searchHits.length} ranked match{searchHits.length === 1 ? "" : "es"} for “{searchQ.trim()}”
            </h2>
          </div>
          <div {...stylex.props(ui.cardBody)}>
            {searchHits.length === 0 ? (
              <div {...stylex.props(ui.empty)}>No memory entries match.</div>
            ) : (
              searchHits.map((hit, idx) => {
                const pct = Math.max(4, Math.min(100, Math.round(hit.score * 100)));
                return (
                  <div key={hit.item.id} {...stylex.props(s.resultRow, idx === 0 && s.resultFirst)} data-mem-result>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <a href={`#${hit.item.id}`} onClick={() => setEditingId(hit.item.id)} style={{ fontWeight: 500 }}>
                        {hit.item.text}
                      </a>
                      <div {...stylex.props(s.chips)}>
                        <span {...stylex.props(s.chip)}>{hit.item.storeTitle}</span>
                        {hit.item.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{hit.item.course}</span> : null}
                      </div>
                    </div>
                    <div {...stylex.props(ui.tabular)} style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                      <span {...stylex.props(s.scoreBar)}>
                        <span style={{ display: "block", height: "100%", width: `${pct}%`, backgroundColor: "currentColor", borderRadius: 3 }} />
                      </span>
                      <strong style={{ fontSize: 12.5, minWidth: 32, textAlign: "right" }}>{pct}%</strong>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      ) : null}

      <div {...stylex.props(s.layout)}>
        <div {...stylex.props(s.stores)}>
          {memory.stores.map((store) => (
            <MemoryStoreCard
              key={store.target}
              store={store}
              nowMs={nowMs}
              editingId={editingId}
              setEditingId={setEditingId}
            />
          ))}
        </div>

        <aside {...stylex.props(ui.card, s.side)}>
          <div {...stylex.props(ui.cardHead)}>
            <h2 {...stylex.props(ui.cardTitle)}>Changes</h2>
            <p {...stylex.props(ui.cardSub)}>Who changed what. Undo puts it back, and agents won’t redo it.</p>
          </div>
          <div {...stylex.props(ui.cardBody, s.sideBody)}>
            {memory.changes.length === 0 ? (
              <p {...stylex.props(ui.muted, ui.small)} style={{ margin: 0 }}>
                When an agent adds, edits or removes an entry, it shows up here.
              </p>
            ) : (
              memory.changes.map((ch, idx) => (
                <div key={ch.id} {...stylex.props(s.changeItem, idx === 0 && s.changeFirst)}>
                  <div {...stylex.props(s.changeHead)}>
                    <ClientBadge actorId={ch.actorId} size="sm" />
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <strong>{ch.actorName}</strong> <span {...stylex.props(ui.muted)}>{ch.verb}</span>
                    </span>
                    <span {...stylex.props(ui.muted, ui.small, ui.tabular)}>
                      {shortAgo(ch.at, nowMs)}
                    </span>
                  </div>
                  <ul {...stylex.props(s.diffList)}>
                    {ch.removed.map((line, i) => (
                      <li key={`d-${i}`} {...stylex.props(s.diffDel)}>
                        − {line}
                      </li>
                    ))}
                    {ch.added.map((line, i) => (
                      <li key={`a-${i}`}>+ {line}</li>
                    ))}
                  </ul>
                  {ch.reason ? (
                    <span {...stylex.props(ui.muted, ui.small)} style={{ paddingLeft: 31 }}>
                      {ch.reason}
                    </span>
                  ) : null}
                  {ch.canUndo ? (
                    <div style={{ paddingLeft: 21 }}>
                      <button
                        type="button"
                        disabled={undoingId === ch.id}
                        onClick={async () => {
                          setUndoingId(ch.id);
                          await undoMemoryChange(ch.id);
                          setUndoingId(null);
                        }}
                        {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
                      >
                        {undoingId === ch.id ? "Undoing…" : "Undo"}
                      </button>
                    </div>
                  ) : ch.undone ? (
                    <span {...stylex.props(ui.muted, ui.small)} style={{ paddingLeft: 31 }}>
                      Undone
                    </span>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </aside>
      </div>
    </PageFrame>
  );
}
