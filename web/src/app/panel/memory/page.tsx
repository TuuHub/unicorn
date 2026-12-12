"use client";

import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { AlertTriangle, Check, ChevronDown, History, Pencil, Search, X } from "lucide-react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/Menu";
import { AskChip } from "@/components/AskChip";
import { ClientBadge } from "@/components/ClientLogo";
import { PageFrame } from "@/components/Shell";
import { Suggestions } from "@/components/Suggestions";
import { Collapse } from "@/components/Collapse";
import { MemoryImport } from "@/components/MemoryImport";
import { dayMonth, shortAgo } from "@/lib/date";
import { fetchCachedJson, invalidateQuery } from "@/lib/query-cache";
import { usePanelActions, usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii, text, leading, tracking } from "@/styles/tokens.stylex";
import type { InstructionsView, MemoryChangeView, MemoryItemView, MemoryStoreView } from "@/types";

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
    backgroundColor: colors.control,
    marginBottom: 28,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.fg,
    fontSize: text.body,
    outline: "none",
  },
  // The counts give way to the search field on a phone.
  searchMeta: {
    whiteSpace: "nowrap",
    display: { default: "inline", "@media (max-width: 560px)": "none" },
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
    overscrollBehavior: "contain",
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
  entryStale: {},
  entryText: {
    fontSize: text.body,
    lineHeight: leading.prose,
    color: colors.fg,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  topicsCard: {
    paddingTop: 6,
  },
  sectionLabel: {
    display: "flex",
    alignItems: "baseline",
    gap: 10,
    margin: 0,
    paddingTop: 22,
    paddingBottom: 8,
    fontSize: text.title,
    fontWeight: 600,
    letterSpacing: tracking.title,
    color: colors.fg,
  },
  sectionNote: {
    fontSize: text.caption,
    fontWeight: 400,
    letterSpacing: "normal",
    color: colors.muted,
  },
  topicRow: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  topicBtn: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(120px, 200px) minmax(0, 1fr) auto 16px",
      "@media (max-width: 640px)": "minmax(0, 1fr) auto 16px",
    },
    columnGap: 20,
    alignItems: "center",
    width: "calc(100% + 20px)",
    minHeight: 52,
    marginInline: -10,
    paddingInline: 10,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.surface2 },
    color: colors.fg,
    fontFamily: fonts.sans,
    textAlign: "left",
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: "120ms",
  },
  topicBtnOpen: {},
  topicName: {
    fontSize: text.body,
    fontWeight: 500,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  topicSummary: {
    display: { default: "block", "@media (max-width: 640px)": "none" },
    fontSize: text.body,
    color: colors.fg2,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  topicSummaryEmpty: {
    color: colors.muted,
  },
  topicMeta: {
    display: "inline-flex",
    alignItems: "center",
    gap: 10,
    fontSize: text.small,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  topicCheck: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    color: colors.warningText,
  },
  topicChevron: {
    color: colors.muted,
    transitionProperty: "transform",
    transitionDuration: "160ms",
  },
  topicChevronOpen: {
    transform: "rotate(180deg)",
  },
  topicBody: {
    paddingBottom: 14,
  },
  topicFoot: {
    display: "flex",
    alignItems: "flex-end",
    gap: 8,
  },
  addInTopic: {
    flex: 1,
    marginTop: 8,
    paddingTop: 10,
  },
  instrForm: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    paddingTop: 2,
  },
  instrHint: {
    margin: 0,
    fontSize: text.small,
    lineHeight: 1.5,
    color: colors.fg2,
  },
  instrBox: {
    fontSize: text.body,
    lineHeight: 1.55,
  },
  instrBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },
  unitEmpty: {
    margin: 0,
    paddingTop: 4,
    paddingBottom: 6,
    fontSize: text.small,
    color: colors.faint,
  },
  topicEmpty: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
    paddingTop: 8,
    paddingBottom: 10,
    fontSize: text.small,
    color: colors.muted,
  },
  meta: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 6,
    rowGap: 2,
    marginTop: 3,
    fontSize: text.caption,
    lineHeight: 1.5,
    color: colors.muted,
  },
  metaDot: {
    color: colors.faint,
  },
  metaStrong: {
    color: colors.fg,
  },
  metaLink: {
    color: { default: colors.muted, ":hover": colors.fg },
    textDecorationLine: "none",
    fontVariantNumeric: "tabular-nums",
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
    fontSize: text.caption,
  },
  staleActions: { display: "inline-flex", gap: 4, flexShrink: 0, marginTop: -3 },
  staleNote: {
    display: "flex",
    alignItems: "flex-start",
    gap: 6,
    marginTop: -4,
    paddingBottom: 10,
    paddingRight: 8,
    fontSize: text.caption,
    lineHeight: leading.caption,
    color: colors.muted,
  },
  staleIcon: { flexShrink: 0, marginTop: 1.5, color: colors.warning },
  staleJump: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    height: 24,
    paddingLeft: 8,
    paddingRight: 8,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: colors.warningSoft, ":hover": colors.control },
    color: colors.warningText,
    fontSize: text.caption,
    whiteSpace: "nowrap",
    cursor: "pointer",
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
    fontSize: text.body,
    lineHeight: leading.body,
    outline: "none",
    resize: "none",
    fieldSizing: "content",
  },
  field: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    fontSize: text.small,
  },
  fieldInput: {
    height: 26,
    paddingLeft: 6,
    paddingRight: 6,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: colors.control,
    color: colors.fg,
    fontSize: text.small,
    fontVariantNumeric: "tabular-nums",
  },
  pastList: {
    listStyle: "none",
    margin: 0,
    paddingTop: 6,
    paddingBottom: 8,
    paddingLeft: 8,
    paddingRight: 8,
    display: "flex",
    flexDirection: "column",
    gap: 6,
    fontSize: text.caption,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  pastWas: {
    display: "block",
    color: colors.fg2,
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
  importanceBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    height: 26,
    paddingLeft: 8,
    paddingRight: 6,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.control },
    color: colors.fg,
    fontSize: text.small,
    cursor: "pointer",
  },
  importanceCheck: { display: "inline-grid", placeItems: "center", width: 14, flexShrink: 0 },
  importanceOpt: { display: "flex", flexDirection: "column", gap: 1, lineHeight: "17px", paddingTop: 2, paddingBottom: 2 },
  importanceHint: { fontSize: text.caption, color: colors.muted },
  linked: {
    backgroundColor: colors.surface2,
  },
  historyLink: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    height: 18,
    paddingLeft: 0,
    paddingRight: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: { default: colors.muted, ":hover": colors.fg },
    fontSize: text.caption,
    cursor: "pointer",
    textDecorationLine: { default: "none", ":hover": "underline" },
    textUnderlineOffset: 3,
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
    fontSize: text.caption,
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
    marginLeft: -10,
    marginRight: -10,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: radii.md,
    transitionProperty: "background-color",
    transitionDuration: "150ms",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  changeLit: {
    backgroundColor: colors.surface2,
  },
  changeFirst: {
    borderTopWidth: 0,
    paddingTop: 0,
  },
  changeHead: {
    display: "flex",
    alignItems: "center",
    gap: 9,
    fontSize: text.small,
  },
  diffList: {
    listStyle: "none",
    margin: 0,
    paddingLeft: 31,
    display: "flex",
    flexDirection: "column",
    gap: 3,
    fontSize: text.small,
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

const IMPORTANCE_HINTS: Record<number, string> = {
  1: "First to go when memory is tidied",
  2: "Mostly found by search",
  3: "At session start when there is room",
  4: "Usually at session start",
  5: "First in line at session start",
};
// You and Rules are short and always sent whole, so importance only orders them.
const ALWAYS_HINT = "Always in your agent's context. Importance only decides the order.";

/** How hard your agent holds on to an entry, said in words with what each level does. */
function ImportancePicker({ value, onChange, always = false }: { value: number; onChange: (v: number) => void; always?: boolean }) {
  return (
    <Menu>
      <MenuTrigger {...stylex.props(s.importanceBtn)} aria-label={`Importance: ${IMPORTANCE_LABELS[value]}`} title={always ? ALWAYS_HINT : undefined}>
        <span {...stylex.props(ui.muted)}>Importance</span>
        <span>{IMPORTANCE_LABELS[value]}</span>
        <ChevronDown size={13} {...stylex.props(ui.muted)} />
      </MenuTrigger>
      <MenuPopup align="start" side="top">
        {[5, 4, 3, 2, 1].map((v) => (
          <MenuItem key={v} onClick={() => onChange(v)}>
            <span {...stylex.props(s.importanceCheck)}>{v === value ? <Check size={13} /> : null}</span>
            <span {...stylex.props(s.importanceOpt)}>
              <span>{IMPORTANCE_LABELS[v]}</span>
              {always ? null : <span {...stylex.props(s.importanceHint)}>{IMPORTANCE_HINTS[v]}</span>}
            </span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

/** Ties an entry to the change log by its text: added and removed lines carry the entry's words. */
function memKey(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function changeTouches(ch: MemoryChangeView, key: string, id?: string | null): boolean {
  // Newer changes carry the ids they touched; text matching is only for rows logged before that.
  if (id && ch.ids?.length) return ch.ids.includes(id);
  if (!key) return false;
  return [...ch.added, ...ch.removed].some((line) => {
    const k = memKey(line);
    return k === key || k.includes(key) || key.includes(k);
  });
}


/** Hovering an entry lights its changes on the right, and the other way round — via an external store so hovering never re-renders the whole page. */
interface LinkHoverSnapshot {
  key: string | null;
  ids: string[];
  from: "entry" | "change" | null;
}
interface LinkState {
  getHover: () => LinkHoverSnapshot;
  subscribeHover: (fn: () => void) => () => void;
  set: (key: string | null, from: "entry" | "change" | null, ids?: string[]) => void;
  historyCountOf: (itemId: string, key: string) => number;
  reveal: (key: string, id: string) => void;
}
const EMPTY_HOVER: LinkHoverSnapshot = { key: null, ids: [], from: null };
const LinkContext = React.createContext<LinkState>({
  getHover: () => EMPTY_HOVER,
  subscribeHover: () => () => undefined,
  set: () => undefined,
  historyCountOf: () => 0,
  reveal: () => undefined,
});

function useLinkLit(predicate: (hover: LinkHoverSnapshot) => boolean): boolean {
  const link = React.useContext(LinkContext);
  return useSyncExternalStore(
    link.subscribeHover,
    () => predicate(link.getHover()),
    () => false,
  );
}

// Memory is atomic: one fact per entry. The panel files entries by what a student would look
// for, the way Claude's memory page does: one line per subject with what it holds, opened in place
// to show its entries. You (instructions, profile, rules), each unit, the teaching staff, and the
// rest. The stores stay as they are underneath.
type Topic = MemoryStoreView["target"];
const TOPIC_LABEL: Record<Topic, string> = { user: "You", corrections: "Rules", notes: "Notes", term: "Units" };

interface UnitGroup {
  code: string;
  name: string | null;
  items: MemoryItemView[];
}

// TERM lines read "FIT2004 — Algorithms and data structures (Ed, Moodle)".
function parseTermLine(text: string): { code: string; name: string } | null {
  const m = text.match(/^([A-Z]{2,5}\d{3,5}[A-Z]?)\s+[—-]\s+(.+?)(?:\s+\([^)]*\))?$/);
  return m ? { code: m[1]!, name: m[2]! } : null;
}

const isStaff = (item: MemoryItemView) => (item.tags ?? []).some((t) => t.toLowerCase() === "teaching staff");

function shortDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function latest(items: MemoryItemView[]): string | null {
  return items.map((i) => i.updatedAt ?? null).filter((x): x is string => Boolean(x)).sort().at(-1) ?? null;
}

const INSTRUCTIONS_MAX = 3000;

/** The student's own instructions: one block, read word for word at the start of every chat. */
function InstructionsTopic({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { data } = usePanelData();
  const { pushToast } = usePanelActions();
  const [saved, setSaved] = useState<InstructionsView | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const load = React.useCallback((force = false) => {
    fetchCachedJson<{ instructions: InstructionsView }>("/panel/api/instructions", { force, staleMs: 30_000 })
      .then((json) => {
        if (!json?.instructions) return;
        setSaved(json.instructions);
        setDraft(json.instructions.text);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    load(false);
    const onReload = () => load(true);
    window.addEventListener("unicorn:instructions", onReload);
    return () => window.removeEventListener("unicorn:instructions", onReload);
  }, [load]);
  const text = saved?.text ?? "";
  const dirty = draft.trim() !== text;
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirty]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/panel/memory/instructions", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
        body: new URLSearchParams({ csrf: data?.meta.csrf ?? "", text: draft }).toString(),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; message?: string; instructions?: InstructionsView };
      if (!json.ok || !json.instructions) throw new Error(json.error ?? "Couldn't save your instructions.");
      invalidateQuery("/panel/api/instructions");
      setSaved(json.instructions);
      setDraft(json.instructions.text);
      pushToast(json.message ?? "Saved.");
    } catch (err) {
      pushToast(err instanceof Error && err.message !== "Failed to fetch" ? err.message : "Couldn't save your instructions.", { tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <TopicShell
      id="instructions"
      name="Instructions"
      summary={text ? text.split("\n")[0]! : null}
      empty="How every agent should work with you, in your words"
      meta={text ? `Updated ${shortDay(saved?.updatedAt) ?? ""}` : null}
      open={open}
      onToggle={onToggle}
    >
      <form onSubmit={(e) => void save(e)} {...stylex.props(s.instrForm)}>
        <p {...stylex.props(s.instrHint)}>Every agent reads these word for word at the start of every chat, before what it remembers about you. Write them like custom instructions in ChatGPT or Claude.</p>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={INSTRUCTIONS_MAX}
          rows={Math.min(14, Math.max(5, draft.split("\n").length + 1))}
          placeholder={"Reply in the language I write in.\nKeep answers short; give me a checklist when I plan.\nQuiz me before you explain a topic."}
          aria-label="Your instructions for every agent"
          {...stylex.props(ui.textarea, s.instrBox)}
        />
        <div {...stylex.props(s.instrBar)}>
          <span {...stylex.props(ui.muted, ui.small, ui.tabular)}>
            {draft.length.toLocaleString()} / {INSTRUCTIONS_MAX.toLocaleString()}
          </span>
          {dirty ? (
            <button type="button" onClick={() => setDraft(text)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
              Discard
            </button>
          ) : null}
          <button type="submit" disabled={busy || !dirty} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
            {busy ? "Saving…" : dirty ? "Save" : "Saved"}
          </button>
        </div>
      </form>
    </TopicShell>
  );
}

/** One subject: a line with what it holds, opened in place. */
function TopicShell({
  id,
  name,
  summary,
  empty,
  meta,
  toCheck = 0,
  open,
  onToggle,
  children,
}: {
  id: string;
  name: React.ReactNode;
  summary: string | null;
  empty: string;
  meta: string | null;
  toCheck?: number;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const panelId = `topic-${id.replace(/[^a-z0-9-]/gi, "-")}`;
  return (
    <div {...stylex.props(s.topicRow)} data-topic={id}>
      <button type="button" aria-expanded={open} aria-controls={panelId} onClick={onToggle} {...stylex.props(s.topicBtn, open && s.topicBtnOpen)}>
        <span {...stylex.props(s.topicName)}>{name}</span>
        <span {...stylex.props(s.topicSummary, !summary && s.topicSummaryEmpty)}>{summary ?? empty}</span>
        <span {...stylex.props(s.topicMeta)}>
          {toCheck ? (
            <span {...stylex.props(s.topicCheck)}>
              <AlertTriangle size={12} aria-hidden /> {toCheck} to check
            </span>
          ) : null}
          {meta}
        </span>
        <ChevronDown size={15} aria-hidden {...stylex.props(s.topicChevron, open && s.topicChevronOpen)} />
      </button>
      <Collapse open={open} id={panelId}>
        <div {...stylex.props(s.topicBody)}>{children}</div>
      </Collapse>
    </div>
  );
}

function AddEntry({ placeholder, onAdd, extra }: { placeholder: string; onAdd: (content: string) => Promise<boolean>; extra?: React.ReactNode }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const content = text.trim();
        if (!content) return;
        setBusy(true);
        if (await onAdd(content)) setText("");
        setBusy(false);
      }}
      {...stylex.props(s.addRow, s.addInTopic)}
    >
      <input type="text" value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} placeholder={placeholder} aria-label={placeholder} {...stylex.props(ui.input, ui.inputInset)} style={{ flex: 1 }} />
      <button type="submit" disabled={busy || !text.trim()} {...stylex.props(ui.btn, ui.btnSecondary)}>
        {busy ? "Adding…" : "Add"}
      </button>
      {extra}
    </form>
  );
}

const MemoryTopics = React.memo(function MemoryTopics({
  stores,
  nowMs,
  editingId,
  setEditingId,
}: {
  stores: MemoryStoreView[];
  nowMs: number;
  editingId: string | null;
  setEditingId: (id: string | null) => void;
}) {
  const { mutateMemory } = usePanelActions();
  const byTarget = new Map(stores.map((store) => [store.target, store]));
  const items = (t: Topic) => byTarget.get(t)?.items ?? [];
  const term = byTarget.get("term");
  const termLines = items("term").map((item) => parseTermLine(item.text)).filter((x): x is { code: string; name: string } => x !== null);
  const notes = items("notes");
  const staff = notes.filter(isStaff);
  const unitNotes = notes.filter((n) => !isStaff(n));
  const codes = [...new Set([...termLines.map((t) => t.code), ...unitNotes.map((n) => n.course?.toUpperCase()).filter((c): c is string => Boolean(c))])];
  const units: UnitGroup[] = codes.map((code) => ({
    code,
    name: termLines.find((t) => t.code === code)?.name ?? null,
    items: unitNotes.filter((n) => n.course?.toUpperCase() === code),
  }));
  const loose = unitNotes.filter((n) => !n.course);
  const termSummary = items("term").find((item) => !parseTermLine(item.text))?.text.replace(/^\(auto[^)]*\)\s*/, "") ?? null;

  // Which topic holds an entry, so a search hit or a "to check" jump opens it.
  const topicOf = (id: string): string | null => {
    if (items("user").some((i) => i.id === id)) return "you";
    if (items("corrections").some((i) => i.id === id)) return "rules";
    if (staff.some((i) => i.id === id)) return "staff";
    const unit = units.find((u) => u.items.some((i) => i.id === id));
    if (unit) return `unit:${unit.code}`;
    return loose.some((i) => i.id === id) ? "notes" : null;
  };
  const [open, setOpen] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    for (const store of stores) for (const item of store.items) if (item.stale) {
      const t = topicOf(item.id);
      if (t) init[t] = true;
    }
    return init;
  });
  const toggle = (key: string) => setOpen((m) => ({ ...m, [key]: !m[key] }));

  useEffect(() => {
    if (!editingId) return;
    const t = topicOf(editingId);
    const opening = Boolean(t && !open[t]);
    if (t) setOpen((m) => (m[t] ? m : { ...m, [t]: true }));
    // A topic that opens now grows by height (Collapse); scroll once it has its full size.
    const scroll = () => document.getElementById(editingId)?.scrollIntoView({ block: "center", behavior: "smooth" });
    if (opening) setTimeout(scroll, 220);
    else requestAnimationFrame(scroll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingId]);

  const rows = (list: MemoryItemView[], target: Topic, inUnit = false) =>
    list.map((item, idx) => (
      <MemoryEntryRow
        key={item.id}
        hideCourse={inUnit}
        target={target}
        writable={Boolean(byTarget.get(target)?.writable)}
        item={item}
        first={idx === 0}
        nowMs={nowMs}
        isEditing={editingId === item.id}
        onOpen={() => setEditingId(item.id)}
        onClose={() => setEditingId(null)}
      />
    ));
  const metaOf = (list: MemoryItemView[]) => {
    if (!list.length) return null;
    const day = shortDay(latest(list));
    return `${list.length} entr${list.length === 1 ? "y" : "ies"}${day ? ` · ${day}` : ""}`;
  };
  const stale = (list: MemoryItemView[]) => list.filter((i) => i.stale).length;
  const staffUnits = new Set(staff.map((i) => i.course).filter(Boolean)).size;

  return (
    <section aria-label="Memory" {...stylex.props(ui.card, s.topicsCard)}>
      <h2 {...stylex.props(s.sectionLabel)}>You</h2>
      <InstructionsTopic open={Boolean(open.instructions)} onToggle={() => toggle("instructions")} />
      <TopicShell id="you" name="Profile" summary={items("user")[0]?.text ?? null} empty="Who you are, your goals, how you like to work" meta={metaOf(items("user"))} toCheck={stale(items("user"))} open={Boolean(open.you)} onToggle={() => toggle("you")}>
        {items("user").length ? rows(items("user"), "user") : <div {...stylex.props(s.topicEmpty)}><span>Your agent writes this as it gets to know you.</span><AskChip line="Get to know me." /></div>}
        <AddEntry placeholder="Add something about you…" onAdd={(content) => mutateMemory("user", { op: "add", content })} />
      </TopicShell>
      <TopicShell id="rules" name="Rules" summary={items("corrections")[0]?.text ?? null} empty="What your agent must always or never do" meta={metaOf(items("corrections"))} toCheck={stale(items("corrections"))} open={Boolean(open.rules)} onToggle={() => toggle("rules")}>
        {items("corrections").length ? rows(items("corrections"), "corrections") : <div {...stylex.props(s.topicEmpty)}><span>Tell your agent when it gets something wrong.</span><AskChip line="Remember that I never want reminders on Sundays." /></div>}
        <AddEntry placeholder="Add a rule for your agent…" onAdd={(content) => mutateMemory("corrections", { op: "add", content })} />
      </TopicShell>

      <h2 {...stylex.props(s.sectionLabel)}>
        Units
        {termSummary ? (
          <span {...stylex.props(s.sectionNote)} title={term?.updatedAt ? `Synced ${shortAgo(term.updatedAt, nowMs)} ago` : undefined}>
            {termSummary}
          </span>
        ) : null}
      </h2>
      {units.length === 0 ? <p {...stylex.props(s.unitEmpty)}>Filled after the first sync.</p> : null}
      {units.map((unit) => (
        <TopicShell
          key={unit.code}
          id={`unit:${unit.code}`}
          name={unit.code}
          summary={unit.name ?? unit.items[0]?.text ?? null}
          empty="Nothing noted yet"
          meta={metaOf(unit.items) ?? "No entries"}
          toCheck={stale(unit.items)}
          open={Boolean(open[`unit:${unit.code}`])}
          onToggle={() => toggle(`unit:${unit.code}`)}
        >
          {unit.items.length ? rows(unit.items, "notes", true) : <p {...stylex.props(s.unitEmpty)}>Nothing noted yet.</p>}
          <AddEntry
            placeholder={`Add something about ${unit.code}…`}
            onAdd={(content) => mutateMemory("notes", { op: "add", content, course: unit.code })}
            extra={
              <Link href={`/panel/units/?code=${encodeURIComponent(unit.code)}`} {...stylex.props(ui.btn, ui.btnGhost)}>
                Open {unit.code}
              </Link>
            }
          />
        </TopicShell>
      ))}
      <TopicShell
        id="staff"
        name="Teaching staff"
        summary={staff.length ? `${staff.length} ${staff.length === 1 ? "person or address" : "people and addresses"}${staffUnits ? ` across ${staffUnits} unit${staffUnits === 1 ? "" : "s"}` : ""}` : null}
        empty="Who teaches each unit and how to reach them"
        meta={staff.length ? shortDay(latest(staff)) : null}
        toCheck={stale(staff)}
        open={Boolean(open.staff)}
        onToggle={() => toggle("staff")}
      >
        {staff.length ? rows(staff, "notes") : <div {...stylex.props(s.topicEmpty)}><span>Ask your agent, or import from another AI above.</span><AskChip line="Find out who teaches each of my units and how to contact them." /></div>}
      </TopicShell>

      <h2 {...stylex.props(s.sectionLabel)}>Other</h2>
      <TopicShell id="notes" name="Follow-ups" summary={loose[0]?.text ?? null} empty="Follow-ups and decisions not tied to one unit" meta={metaOf(loose)} toCheck={stale(loose)} open={Boolean(open.notes)} onToggle={() => toggle("notes")}>
        {loose.length ? rows(loose, "notes") : <div {...stylex.props(s.topicEmpty)}><span>No follow-ups or decisions yet.</span><AskChip line="What should you keep track of for me this week?" /></div>}
        <AddEntry placeholder="Add a follow-up or decision…" onAdd={(content) => mutateMemory("notes", { op: "add", content })} />
      </TopicShell>
    </section>
  );
});

function MemoryEntryRow({
  target,
  writable,
  item,
  first,
  nowMs,
  isEditing,
  onOpen,
  onClose,
  showTopic = false,
  hideCourse = false,
}: {
  showTopic?: boolean;
  hideCourse?: boolean;
  target: MemoryStoreView["target"];
  writable: boolean;
  item: MemoryItemView;
  first: boolean;
  nowMs: number;
  isEditing: boolean;
  onOpen: () => void;
  onClose: () => void;
}) {
  const { mutateMemory } = usePanelActions();
  const link = React.useContext(LinkContext);
  const [draft, setDraft] = useState(item.text);
  const [importance, setImportance] = useState(item.importance);
  const [unit, setUnit] = useState(item.course ?? "");
  const [ends, setEnds] = useState(item.expiresAt ?? "");
  const [busy, setBusy] = useState(false);
  const [past, setPast] = useState<HistoryRow[] | null>(null);
  // Deleting takes a second click on the same button, so a stray click never loses a memory.
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    setDraft(item.text);
    setImportance(item.importance);
    setUnit(item.course ?? "");
    setEnds(item.expiresAt ?? "");
    setArmed(false);
    setPast(null);
  }, [item.text, item.importance, item.course, item.expiresAt, isEditing]);

  const unitChanged = unit.trim().toUpperCase() !== (item.course ?? "").toUpperCase();
  const endsChanged = ends !== (item.expiresAt ?? "");
  const loadPast = () => {
    if (past) return setPast(null);
    fetch(`/panel/api/memory-history?entry=${encodeURIComponent(item.id)}`, { credentials: "same-origin" })
      .then((r) => r.json())
      .then((json: { ok?: boolean; history?: HistoryRow[] }) => setPast(json.ok ? (json.history ?? []) : []))
      .catch(() => setPast([]));
  };

  const submitOp = async (op: "edit" | "remove" | "confirm") => {
    if (target === "term") return;
    setBusy(true);
    const ok = await mutateMemory(target, {
      op,
      id: item.id,
      old: item.content,
      content: draft.trim(),
      importance: String(importance),
      // Only what the student changed is sent, so an untouched field is never rewritten.
      ...(op === "edit" && unitChanged ? { course: unit.trim().toUpperCase() } : {}),
      ...(op === "edit" && endsChanged ? { expires: ends } : {}),
    });
    setBusy(false);
    if (ok) onClose();
  };

  const k = memKey(item.text);
  const lit = useLinkLit(
    (h) => h.from === "change" && (h.ids.length ? h.ids.includes(item.id) : h.key !== null && h.key !== "" && (h.key === k || k.includes(h.key) || h.key.includes(k))),
  );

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
            <ImportancePicker value={importance} onChange={setImportance} always={target !== "notes"} />
            {target === "notes" ? (
              <label {...stylex.props(s.field)}>
                <span {...stylex.props(ui.muted)}>Unit</span>
                <input type="text" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="None" maxLength={10} size={8} aria-label="Unit code, empty for none" {...stylex.props(s.fieldInput)} />
              </label>
            ) : null}
            <label {...stylex.props(s.field)} title="After this day your agent stops seeing the entry. Leave empty to keep it.">
              <span {...stylex.props(ui.muted)}>Ends</span>
              <input type="date" value={ends} onChange={(e) => setEnds(e.target.value)} aria-label="Last day this holds, empty to keep it" {...stylex.props(s.fieldInput)} />
            </label>
            <button type="button" aria-expanded={past !== null} onClick={loadPast} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
              <History size={12} />
              History
            </button>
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
              disabled={busy || !draft.trim() || (draft.trim() === item.text.trim() && importance === item.importance && !unitChanged && !endsChanged)}
              onClick={() => void submitOp("edit")}
              title="Save (⌘ Enter)"
              {...stylex.props(ui.btn, ui.btnSm)}
            >
              {busy ? "Saving…" : "Save"}
            </button>
          </div>
          {past !== null ? (
            <ol {...stylex.props(s.pastList)}>
              {past.length === 0 ? <li>No earlier versions.</li> : null}
              {past.map((row) => (
                <li key={row.seq}>
                  <span {...stylex.props(ui.muted)}>
                    {shortAgo(row.at, nowMs)} ago · {row.actor ?? (row.author === "user" ? "You" : row.author)} {PAST_VERB[row.op] ?? row.op}
                  </span>
                  {row.before?.content && row.before.content !== row.after?.content ? <span {...stylex.props(s.pastWas)}>Was: {row.before.content}</span> : null}
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      </div>
    );
  }

  const history = link.historyCountOf(item.id, k);
  // One quiet line of facts. Who wrote it lives in Changes and the entry's history, not here.
  const parts: React.ReactNode[] = [];
  if (showTopic) parts.push(<span key="t">{TOPIC_LABEL[target]}</span>);
  if (item.course && !hideCourse) {
    parts.push(
      <Link key="c" href={`/panel/units/?code=${encodeURIComponent(item.course)}`} onClick={(e) => e.stopPropagation()} {...stylex.props(s.metaLink)}>
        {item.course}
      </Link>,
    );
  }
  if (item.importance !== 3) {
    parts.push(
      <span key="i" title={IMPORTANCE_HINTS[item.importance]} {...stylex.props(item.importance >= 4 && s.metaStrong)}>
        {IMPORTANCE_LABELS[item.importance]}
      </span>,
    );
  }
  if (item.expiresAt && item.expired) {
    parts.push(
      <span key="e" title="Its end date has passed. It stays here until you delete it or change the date." {...stylex.props(s.metaStrong)}>
        Ended {dayMonth(item.expiresAt)}, agents no longer see it
      </span>,
    );
  } else if (item.expiresAt) parts.push(<span key="e">Until {dayMonth(item.expiresAt)}</span>);
  if (item.evidences?.length) {
    parts.push(
      <span key="src" title={`If one of these changes, this entry is flagged to check:\n${item.evidences.join("\n")}`}>
        Based on {item.evidences.length} synced item{item.evidences.length === 1 ? "" : "s"}
      </span>,
    );
  }
  if (item.inSnapshot === false && !item.expired) {
    parts.push(
      <span key="s" title="Too many notes to show every agent at the start of a session. Agents find this one when they search memory.">
        Found by search
      </span>,
    );
  }
  if (item.useCount > 0) parts.push(<span key="u" title="Times an agent's search surfaced it">Used {item.useCount}×</span>);
  if (history > 1) {
    parts.push(
      <button
        key="h"
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          link.reveal(k, item.id);
        }}
        style={{ border: 0, background: "none", padding: 0 }}
        {...stylex.props(s.historyLink)}
      >
        <History size={11} aria-hidden="true" />
        {history} changes
      </button>,
    );
  }
  const meta = parts.flatMap((part, i) => (i === 0 ? [part] : [<span key={`d${i}`} aria-hidden="true" {...stylex.props(s.metaDot)}>·</span>, part]));
  const rowProps = stylex.props(s.entryRow, first && s.entryRowFirst);
  return (
    <div
      id={item.id}
      onMouseEnter={() => link.set(k, "entry", [item.id])}
      onMouseLeave={() => link.set(null, null)}
      onFocus={() => link.set(k, "entry", [item.id])}
      onBlur={() => link.set(null, null)}
      data-stale={item.stale ? "1" : undefined}
      {...rowProps}
      className={`${rowProps.className ?? ""} unicorn-cv-row`}
    >
      <div
        onClick={(e) => {
          if (!writable) return;
          if ((e.target as HTMLElement).closest("a, button")) return;
          onOpen();
        }}
        {...stylex.props(s.entryBtn, item.stale && s.entryStale, lit && s.linked)}
        style={!writable ? { cursor: "default" } : undefined}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          {writable ? (
            <button
              type="button"
              onClick={onOpen}
              style={{ display: "block", width: "100%", padding: 0, border: 0, background: "none", textAlign: "left", cursor: "pointer" }}
              {...stylex.props(s.entryText)}
            >
              {item.text}
            </button>
          ) : (
            <div {...stylex.props(s.entryText)}>{item.text}</div>
          )}
          {meta.length > 0 ? <div {...stylex.props(s.meta)}>{meta}</div> : null}
        </div>
        {writable ? (
          <button
            type="button"
            onClick={onOpen}
            aria-label={`Edit memory: ${item.text.slice(0, 60)}`}
            title="Edit"
            style={{ border: 0, background: "none", padding: 2, cursor: "pointer", opacity: 0.45, flexShrink: 0, marginTop: 1 }}
          >
            <Pencil size={13} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {item.stale ? (
        // The source moved under this fact. Say what moved and offer both answers right here,
        // so checking it is one click and not a trip into the editor.
        <div {...stylex.props(s.staleNote)}>
          <AlertTriangle size={12} {...stylex.props(s.staleIcon)} />
          <span style={{ flex: 1, minWidth: 0 }}>
            {STALE_WHAT[item.stale.type] ?? "Its source changed"} {shortAgo(item.stale.at, nowMs)} ago: {item.stale.title}. Is this still true?
          </span>
          {writable ? (
            <span {...stylex.props(s.staleActions)}>
              <button type="button" disabled={busy} onClick={() => void submitOp("confirm")} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
                Still true
              </button>
              <button type="button" onClick={onOpen} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                Update
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

interface HistoryRow {
  seq: number;
  op: string;
  at: string;
  author: string;
  actor: string | null;
  before: { content?: string } | null;
  after: { content?: string } | null;
}

const PAST_VERB: Record<string, string> = {
  add: "added it",
  edit: "edited it",
  delete: "deleted it",
  restore: "brought it back",
  supersede: "replaced it",
};

const STALE_WHAT: Record<string, string> = {
  "deadline.changed": "The deadline moved",
  "grade.changed": "A grade changed",
  "content.changed": "The page was edited",
  "state.changed": "Its status changed",
  "item.archived": "It was removed from the unit",
};

interface SearchHit {
  score: number;
  item: { id: string; storeTitle: string; text: string; course: string | null };
}

const ChangeRow = React.memo(function ChangeRow({
  ch,
  first,
  nowMs,
  undoing,
  onUndo,
}: {
  ch: MemoryChangeView;
  first: boolean;
  nowMs: number;
  undoing: boolean;
  onUndo: (id: number) => void;
}) {
  const link = React.useContext(LinkContext);
  const lit = useLinkLit((h) => h.from === "entry" && h.key !== null && changeTouches(ch, h.key, h.ids[0]));
  const changeProps = stylex.props(s.changeItem, first && s.changeFirst, lit && s.changeLit);
  return (
    <div
      id={`mem-change-${ch.id}`}
      onMouseEnter={() => link.set(memKey(ch.added[0] ?? ch.removed[0] ?? ch.meta?.[0]?.entry ?? ""), "change", ch.ids ?? [])}
      onMouseLeave={() => link.set(null, null)}
      {...changeProps}
      className={`${changeProps.className ?? ""} unicorn-cv-row`}
    >
      <div {...stylex.props(s.changeHead)}>
        <ClientBadge actorId={ch.actorId} name={ch.actorName} size="sm" />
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
        {(ch.meta ?? []).map((m, i) => (
          <li key={`m-${i}`}>
            {m.entry} <span {...stylex.props(ui.muted)}>({m.what})</span>
          </li>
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
            disabled={undoing}
            onClick={() => onUndo(ch.id)}
            {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
          >
            {undoing ? "Undoing…" : "Undo"}
          </button>
        </div>
      ) : ch.undone ? (
        <span {...stylex.props(ui.muted, ui.small)} style={{ paddingLeft: 31 }}>
          Undone
        </span>
      ) : null}
    </div>
  );
});

export default function MemoryPage() {
  const { data } = usePanelData();
  const { undoMemoryChange } = usePanelActions();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [searchQ, setSearchQ] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);
  const [undoingId, setUndoingId] = useState<number | null>(null);
  const [showAllChanges, setShowAllChanges] = useState(false);

  // External hover store: hovering an entry or change updates only the 1-2 matching rows!
  const hoverRef = useRef<LinkHoverSnapshot>(EMPTY_HOVER);
  const hoverListeners = useRef(new Set<() => void>());
  const getHover = React.useCallback(() => hoverRef.current, []);
  const subscribeHover = React.useCallback((fn: () => void) => {
    hoverListeners.current.add(fn);
    return () => hoverListeners.current.delete(fn);
  }, []);
  const setLink = React.useCallback((key: string | null, from: "entry" | "change" | null, ids: string[] = []) => {
    const prev = hoverRef.current;
    if (prev.key === key && prev.from === from && prev.ids.length === ids.length && prev.ids.every((v, i) => v === ids[i])) return;
    hoverRef.current = key === null && from === null ? EMPTY_HOVER : { key, from, ids };
    for (const fn of hoverListeners.current) fn();
  }, []);

  const reveal = React.useCallback(
    (key: string, id: string) => {
      const changes = data?.memory.changes ?? [];
      const hit = changes.find((ch) => changeTouches(ch, key, id));
      if (!hit) return;
      const folded = !showAllChanges && changes.indexOf(hit) >= 6;
      setShowAllChanges(true);
      const scroll = () => document.getElementById(`mem-change-${hit.id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      if (folded) setTimeout(scroll, 220);
      else requestAnimationFrame(scroll);
      setLink(key, "entry", [id]);
    },
    [data?.memory.changes, showAllChanges, setLink],
  );

  // Precompute change counts per entry once when changes/stores update (replaces O(E*C) filter per hover).
  const historyCounts = useMemo(() => {
    const map = new Map<string, number>();
    if (!data) return map;
    const changes = data.memory.changes;
    for (const store of data.memory.stores) {
      for (const item of store.items) {
        const k = memKey(item.text);
        let n = 0;
        for (const ch of changes) if (changeTouches(ch, k, item.id)) n += 1;
        if (n > 0) map.set(item.id, n);
      }
    }
    return map;
  }, [data]);

  const linkCtxValue = useMemo<LinkState>(
    () => ({
      getHover,
      subscribeHover,
      set: setLink,
      historyCountOf: (itemId) => historyCounts.get(itemId) ?? 0,
      reveal,
    }),
    [getHover, subscribeHover, setLink, historyCounts, reveal],
  );

  const handleUndo = React.useCallback(
    async (id: number) => {
      setUndoingId(id);
      await undoMemoryChange(id);
      setUndoingId(null);
    },
    [undoMemoryChange],
  );

  useEffect(() => {
    const q = searchQ.trim();
    if (!q) {
      setSearchHits(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/panel/api/memory-search?q=${encodeURIComponent(q)}`, {
        credentials: "same-origin",
        signal: controller.signal,
      })
        .then((r) => r.json())
        .then((json: { ok?: boolean; results?: SearchHit[] }) => {
          if (!controller.signal.aborted && json.ok) setSearchHits(json.results ?? []);
        })
        .catch(() => {});
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [searchQ]);

  if (!data) return null;
  const nowMs = Date.parse(data.meta.now);
  const { memory } = data;
  // Count what the topics below show. TERM lines are the unit headings, not entries.
  const entryCount = memory.stores.filter((st) => st.target !== "term").reduce((n, st) => n + st.items.length, 0);
  const atStartCount = memory.stores.filter((st) => st.target !== "term").reduce((n, st) => n + st.items.filter((i) => i.inSnapshot !== false).length, 0);
  const renderChange = (ch: (typeof memory.changes)[number], idx: number) => (
    <ChangeRow key={ch.id} ch={ch} first={idx === 0} nowMs={nowMs} undoing={undoingId === ch.id} onUndo={handleUndo} />
  );

  return (
    <PageFrame
      title="Memory"
      subtitle="What your agents know about you"
      wide
    >
      <div {...stylex.props(s.searchBar)}>
        <Search size={15} aria-hidden="true" style={{ opacity: 0.55 }} />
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
        <span {...stylex.props(ui.muted, ui.small, ui.tabular, s.searchMeta)}>
          {entryCount} entr{entryCount === 1 ? "y" : "ies"}
          {memory.atStart !== undefined && atStartCount < entryCount ? (
            <span title="Agents start every session with these. They find the rest by searching memory."> · {atStartCount} seen at session start</span>
          ) : null}
        </span>
        {memory.stale ? (
          <button
            type="button"
            onClick={() => {
              const el = document.querySelector<HTMLElement>("[data-stale]");
              el?.scrollIntoView({ block: "center", behavior: "smooth" });
              el?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
            }}
            title="Show the first entry whose source changed"
            {...stylex.props(s.staleJump)}
          >
            <AlertTriangle size={12} {...stylex.props(s.staleIcon)} />
            {memory.stale} to check
          </button>
        ) : null}
      </div>

      {searchHits === null ? <MemoryImport entryCount={entryCount} /> : null}
      {searchHits === null ? <Suggestions items={data.suggestions ?? []} /> : null}

      {searchHits !== null ? (
        <section {...stylex.props(ui.card)} style={{ marginBottom: 18 }} data-mem-results>
          <div {...stylex.props(ui.cardHeadRow)}>
            <h2 {...stylex.props(ui.cardTitle)} aria-live="polite">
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
                      <a
                        href={`#${hit.item.id}`}
                        onClick={(e) => {
                          e.preventDefault();
                          setSearchQ("");
                          setEditingId(hit.item.id);
                        }}
                        style={{ fontWeight: 500 }}
                      >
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
                      <strong style={{ fontSize: text.small, minWidth: 32, textAlign: "right" }}>{pct}%</strong>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      ) : null}

      <LinkContext.Provider value={linkCtxValue}>
        <div {...stylex.props(s.layout)}>
          <div {...stylex.props(s.stores)}>
            <MemoryTopics stores={memory.stores} nowMs={nowMs} editingId={editingId} setEditingId={setEditingId} />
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
                <>
                  {memory.changes.slice(0, 6).map((ch, idx) => renderChange(ch, idx))}
                  {/* Older changes open in place by height, so the list grows instead of jumping. */}
                  <Collapse open={showAllChanges && memory.changes.length > 6}>
                    <div>{memory.changes.slice(6).map((ch, idx) => renderChange(ch, idx + 6))}</div>
                  </Collapse>
                </>
              )}
              {memory.changes.length > 6 ? (
                <button type="button" onClick={() => setShowAllChanges((v) => !v)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)} style={{ marginTop: 8 }}>
                  {showAllChanges ? "Show fewer" : `Show ${memory.changes.length - 6} older`}
                </button>
              ) : null}
            </div>
          </aside>
        </div>
      </LinkContext.Provider>
    </PageFrame>
  );
}
