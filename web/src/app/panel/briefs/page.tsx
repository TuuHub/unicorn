"use client";

import React, { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { Check, Copy, FileText } from "lucide-react";
import { PageFrame } from "@/components/Shell";
import { SegmentedControl } from "@/components/SegmentedControl";
import { formatIn, relativeTime } from "@/lib/date";
import { MarkdownText } from "@/lib/markdown";
import { usePanelActions, usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii, text, leading, tracking } from "@/styles/tokens.stylex";
import type { SerializedBrief } from "@/types";

type Mode = "formatted" | "plain";

const SPLIT = "@media (max-width: 900px)";

const s = stylex.create({
  layout: {
    display: "grid",
    gridTemplateColumns: { default: "300px minmax(0, 1fr)", [SPLIT]: "minmax(0, 1fr)" },
    gap: 16,
    alignItems: "start",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: 1,
    position: { default: "sticky", [SPLIT]: "static" },
    top: 16,
  },
  listHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingLeft: 10,
    paddingRight: 4,
    paddingBottom: 6,
    fontSize: text.caption,
    color: colors.muted,
  },
  textBtn: {
    height: 24,
    paddingLeft: 6,
    paddingRight: 6,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.control },
    color: { default: colors.muted, ":hover": colors.fg },
    fontSize: text.caption,
    cursor: "pointer",
  },
  item: {
    display: "grid",
    gridTemplateColumns: "8px minmax(0, 1fr) auto",
    alignItems: "baseline",
    columnGap: 8,
    width: "100%",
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
  itemActive: {
    backgroundColor: { default: colors.control, ":hover": colors.control },
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.brand,
    alignSelf: "center",
  },
  dotRead: { backgroundColor: "transparent" },
  itemTitle: { fontSize: text.small, fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  itemTitleRead: { fontWeight: 400, color: colors.fg2 },
  itemTime: { fontSize: text.caption, color: colors.muted, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" },
  itemKind: { gridColumn: "2 / 4", fontSize: text.caption, color: colors.muted, marginTop: 1 },
  reader: { minWidth: 0 },
  readerHead: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 12,
    paddingTop: { default: 4, [SPLIT]: 16 },
    paddingBottom: 14,
    paddingLeft: { default: 24, [SPLIT]: 4 },
    paddingRight: { default: 8, [SPLIT]: 4 },
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  readerTitle: { margin: 0, fontSize: text.heading, lineHeight: leading.heading, fontWeight: 600, letterSpacing: tracking.title, color: colors.fg, textWrap: "balance" },
  readerMeta: { marginTop: 3, marginBottom: 0, fontSize: text.small, color: colors.muted },
  readerTools: { display: "flex", alignItems: "center", gap: 6, flexShrink: 0 },
  // Reading measure: a brief is prose, so it gets a line length made for reading.
  readerBody: {
    maxWidth: "66ch",
    paddingTop: 18,
    paddingBottom: 24,
    paddingLeft: { default: 24, [SPLIT]: 4 },
    paddingRight: { default: 24, [SPLIT]: 4 },
    fontSize: text.body,
    lineHeight: leading.prose,
    color: colors.fg,
  },
  plain: {
    margin: 0,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    fontFamily: fonts.sans,
  },
  readerFoot: {
    display: "flex",
    gap: 8,
    paddingTop: 0,
    paddingBottom: 18,
    paddingLeft: 24,
    paddingRight: 24,
  },
});

const KIND_LABELS: Record<string, string> = {
  digest: "Daily digest",
  "forum-brief": "Forum catch-up",
  "exam-prep": "Exam prep",
  memory: "Memory upkeep",
  "term-brief": "Term overview",
};

function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind.replace(/[-_]/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/** Bookkeeping lines a playbook leaves for itself ("cursor: 1830") are not for the reader. */
function readable(body: string): string {
  return body
    .split("\n")
    .filter((line) => !/^\s*(cursor|since|state|run_id)\s*:\s*\S+\s*$/i.test(line))
    .join("\n")
    .trim();
}

function toPlainText(markdown: string): string {
  return markdown
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/\n{3,}/g, "\n\n");
}

function BriefsContent() {
  const params = useSearchParams();
  const { data } = usePanelData();
  const { markBriefRead, markBriefUnread, markAllBriefsRead, pushToast } = usePanelActions();
  const [selectedId, setSelectedId] = useState<string | null>(params.get("id"));
  const [mode, setMode] = useState<Mode>("formatted");
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  useEffect(() => () => { if (copyTimer.current !== null) window.clearTimeout(copyTimer.current); }, []);

  useEffect(() => {
    if (window.localStorage.getItem("unicorn.briefs.mode") === "plain") setMode("plain");
  }, []);

  const briefs = useMemo(() => data?.briefs ?? [], [data]);
  const selected: SerializedBrief | null = briefs.find((b) => b.id === selectedId) ?? briefs.find((b) => !b.readAt) ?? briefs[0] ?? null;

  // Reading a brief is what marks it read; no separate button to remember. Once per brief, so
  // "Mark unread" sticks while it stays open.
  const autoRead = useRef(new Set<string>());
  useEffect(() => {
    if (!selected || selected.readAt || autoRead.current.has(selected.id)) return;
    autoRead.current.add(selected.id);
    markBriefRead(selected.id, { silent: true });
  }, [selected, markBriefRead]);

  if (!data) return null;
  const nowMs = Date.parse(data.meta.now);
  const zone = data.meta.timezone;
  const unreadCount = briefs.filter((b) => !b.readAt).length;

  const chooseMode = (next: Mode) => {
    setMode(next);
    window.localStorage.setItem("unicorn.briefs.mode", next);
  };

  const copy = async () => {
    if (!selected) return;
    const text = `${selected.title}\n\n${toPlainText(readable(selected.body))}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1400);
    } catch {
      pushToast("Couldn't copy. Select the text instead.", { tone: "error" });
    }
  };

  if (briefs.length === 0) {
    return (
      <PageFrame title="Briefs" wide={false}>
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.empty)}>
            <FileText size={22} strokeWidth={1.6} style={{ opacity: 0.5 }} />
            <span>No briefs yet. The daily digest and scheduled playbooks file them here.</span>
          </div>
        </section>
      </PageFrame>
    );
  }

  const body = selected ? readable(selected.body) : "";

  return (
    <PageFrame title="Briefs" subtitle={unreadCount ? `${unreadCount} unread` : "All read"} wide>
      <div {...stylex.props(s.layout)}>
        <nav aria-label="Briefs" {...stylex.props(s.list)}>
          <div {...stylex.props(s.listHead)}>
            <span>Newest first</span>
            {unreadCount > 0 ? (
              <button type="button" onClick={markAllBriefsRead} {...stylex.props(s.textBtn)}>
                Mark all read
              </button>
            ) : null}
          </div>
          {briefs.map((b) => {
            const active = selected?.id === b.id;
            return (
              <button
                key={b.id}
                type="button"
                aria-current={active ? "true" : undefined}
                onClick={() => {
                  setSelectedId(b.id);
                  window.history.replaceState(null, "", `/panel/briefs/?id=${encodeURIComponent(b.id)}`);
                }}
                {...stylex.props(s.item, active && s.itemActive)}
              >
                <span aria-label={b.readAt ? undefined : "Unread"} {...stylex.props(s.dot, Boolean(b.readAt) && s.dotRead)} />
                <span {...stylex.props(s.itemTitle, Boolean(b.readAt) && s.itemTitleRead)}>{b.title}</span>
                <span {...stylex.props(s.itemTime)}>{relativeTime(b.createdAt, nowMs)}</span>
                <span {...stylex.props(s.itemKind)}>{kindLabel(b.kind)}</span>
              </button>
            );
          })}
        </nav>

        {selected ? (
          <article {...stylex.props(ui.card, s.reader)} aria-labelledby="brief-title">
            <header {...stylex.props(s.readerHead)}>
              <div>
                <h2 id="brief-title" {...stylex.props(s.readerTitle)}>
                  {selected.title}
                </h2>
                <p {...stylex.props(s.readerMeta)}>
                  {kindLabel(selected.kind)} · {formatIn(selected.createdAt, zone, { weekday: "long", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}
                </p>
              </div>
              <div {...stylex.props(s.readerTools)}>
                <SegmentedControl<Mode>
                  layoutKey="brief-mode"
                  ariaLabel="Show brief as"
                  value={mode}
                  onChange={chooseMode}
                  options={[
                    { value: "formatted", label: "Formatted" },
                    { value: "plain", label: "Plain text" },
                  ]}
                />
                <button type="button" onClick={() => void copy()} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copied ? "Copied" : "Copy"}</span>
                </button>
              </div>
            </header>
            <div {...stylex.props(s.readerBody)}>
              {mode === "plain" ? <p {...stylex.props(s.plain)}>{toPlainText(body)}</p> : <MarkdownText markdown={body} />}
            </div>
            <div {...stylex.props(s.readerFoot)}>
              {selected.readAt ? (
                <button type="button" onClick={() => markBriefUnread(selected.id)} {...stylex.props(s.textBtn)}>
                  Mark unread
                </button>
              ) : null}
            </div>
          </article>
        ) : null}
      </div>
    </PageFrame>
  );
}

export default function BriefsPage() {
  return (
    <Suspense fallback={null}>
      <BriefsContent />
    </Suspense>
  );
}
