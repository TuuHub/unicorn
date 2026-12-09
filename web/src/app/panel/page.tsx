"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  CheckCircle2,
  EyeOff,
  GripVertical,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import { ActivityChart } from "@/components/ActivityChart";
import { AskChip } from "@/components/AskChip";
import { ClientBadge, SourceDot } from "@/components/BrandMark";
import { PlanCheckbox } from "@/components/PlanCheckbox";
import { dayKey, formatIn, internalHref, relativeTime, shortAgo } from "@/lib/date";
import { EASE_OUT, SPRING_GENTLE } from "@/lib/motion";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii } from "@/styles/tokens.stylex";
import type { BoardSlot, WidgetId, WidgetSize } from "@/types";

const TABLET = "@media (max-width: 1040px)";
const MOBILE = "@media (max-width: 680px)";

const s = stylex.create({
  page: {
    width: "100%",
    maxWidth: 1120,
    marginLeft: "auto",
    marginRight: "auto",
    paddingTop: {
      default: 28,
      [MOBILE]: 18,
    },
    paddingBottom: {
      default: 72,
      [MOBILE]: 48,
    },
    paddingLeft: {
      default: 40,
      [MOBILE]: 16,
    },
    paddingRight: {
      default: 40,
      [MOBILE]: 16,
    },
  },

  // Tier 1: Quiet Hero & Signal Strip
  heroBar: {
    display: "flex",
    flexDirection: {
      default: "row",
      [MOBILE]: "column",
    },
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: {
      default: 20,
      [MOBILE]: 10,
    },
    flexWrap: "wrap",
  },
  heroLeft: {
    minWidth: 0,
    flex: 1,
  },
  eyebrow: {
    display: "inline-flex",
    alignItems: "center",
    gap: 7,
    fontSize: 12,
    fontWeight: 500,
    color: colors.muted,
    marginBottom: 6,
  },
  headline: {
    margin: 0,
    fontSize: {
      default: 22,
      [MOBILE]: 20,
    },
    lineHeight: "30px",
    fontWeight: 600,
    letterSpacing: "-0.026em",
    color: colors.fg,
  },
  heroActions: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
    paddingTop: 2,
  },

  // Inline hairline ledger — replaces loud KPI boxes
  ledger: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 14,
  },
  ledgerLink: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    height: 26,
    paddingLeft: 7,
    paddingRight: 7,
    marginLeft: -7,
    borderRadius: radii.xs,
    fontSize: 12.5,
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    backgroundColor: {
      default: "transparent",
      ":hover": colors.surface2,
    },
    transitionProperty: "background-color, color",
    transitionDuration: "110ms",
  },
  ledgerNum: {
    fontWeight: 600,
    color: colors.fg,
    fontVariantNumeric: "tabular-nums",
  },
  ledgerNumDanger: {
    color: colors.dangerText,
  },
  ledgerPipe: {
    display: {
      default: "inline-block",
      [MOBILE]: "none",
    },
    width: 1,
    height: 11,
    backgroundColor: colors.border,
    marginLeft: 2,
    marginRight: 8,
    flexShrink: 0,
  },
  miniTrack: {
    width: 34,
    height: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.control,
    overflow: "hidden",
    flexShrink: 0,
  },

  // Quiet prompt bar (max 2 prompts)
  asksRow: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 14,
    paddingBottom: 24,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  asksMore: {
    fontSize: 12,
    color: {
      default: colors.faint,
      ":hover": colors.fg,
    },
    marginLeft: 4,
    transitionProperty: "color",
    transitionDuration: "110ms",
  },

  // Tier 2: Editorial Asymmetric Grid (frameless modules separated by whitespace & hairlines)
  board: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(3, minmax(0, 1fr))",
      [TABLET]: "repeat(2, minmax(0, 1fr))",
      [MOBILE]: "minmax(0, 1fr)",
    },
    columnGap: {
      default: 40,
      [TABLET]: 28,
      [MOBILE]: 0,
    },
    rowGap: {
      default: 36,
      [MOBILE]: 28,
    },
    marginTop: 28,
    alignItems: "start",
  },
  module: {
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
  },
  moduleEditing: {
    padding: 14,
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.border,
    backgroundColor: colors.surface2,
  },
  spanS: { gridColumn: "span 1" },
  spanM: {
    gridColumn: {
      default: "span 2",
      [MOBILE]: "span 1",
    },
  },
  spanL: {
    gridColumn: {
      default: "span 3",
      [TABLET]: "span 2",
      [MOBILE]: "span 1",
    },
  },

  // Section header: crisp hairline rule, quiet title + tabular count + hover link
  secHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
  },
  secTitleWrap: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
  },
  secTitle: {
    margin: 0,
    fontSize: 13,
    lineHeight: "18px",
    fontWeight: 560,
    letterSpacing: "-0.008em",
    color: colors.fg,
  },
  secCount: {
    fontSize: 12,
    fontWeight: 500,
    color: colors.faint,
    fontVariantNumeric: "tabular-nums",
  },
  secBody: {
    paddingTop: 4,
  },
  secBodyDim: {
    opacity: 0.45,
    pointerEvents: "none",
  },

  // Precision Linear rows (38px optical rhythm, negative bleed hover, aligned columns)
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minHeight: 38,
    paddingTop: 7,
    paddingBottom: 7,
    paddingLeft: 8,
    paddingRight: 8,
    marginLeft: -8,
    marginRight: -8,
    borderRadius: radii.sm,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.surface2,
    },
    transitionProperty: "background-color",
    transitionDuration: "90ms",
  },
  rowLast: {
    borderBottomColor: "transparent",
  },
  rowLink: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minWidth: 0,
    flex: 1,
  },
  courseCol: {
    width: 60,
    flexShrink: 0,
    fontFamily: fonts.mono,
    fontSize: 11.5,
    fontWeight: 500,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    letterSpacing: "0.01em",
  },
  rowTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 13.5,
    lineHeight: "19px",
    fontWeight: 460,
    color: colors.fg,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  rowTitleSm: {
    fontSize: 13,
  },
  rowTitleDone: {
    color: colors.muted,
    textDecoration: "line-through",
  },
  rowMeta: {
    flexShrink: 0,
    fontSize: 12,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  rowMetaLate: {
    color: colors.dangerText,
    fontWeight: 520,
  },
  rowMetaFaint: {
    color: colors.faint,
  },

  // Subtle Now hairline divider between overdue & upcoming
  nowLine: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    paddingTop: 6,
    paddingBottom: 6,
    fontSize: 11,
    fontWeight: 500,
    color: colors.dangerText,
    fontVariantNumeric: "tabular-nums",
  },
  nowRule: {
    flex: 1,
    height: 1,
    backgroundColor: colors.dangerSoft,
  },

  // Plan row inside Overview
  planTask: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minHeight: 36,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 8,
    paddingRight: 8,
    marginLeft: -8,
    marginRight: -8,
    borderRadius: radii.sm,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
    cursor: "pointer",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.surface2,
    },
    transitionProperty: "background-color",
    transitionDuration: "90ms",
  },
  planInlineProgress: {
    width: 64,
    flexShrink: 0,
  },

  // Customize edit controls
  editStrip: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    marginBottom: 10,
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
  },
  sizeGroup: {
    display: "inline-flex",
    gap: 1,
    padding: 2,
    borderRadius: radii.xs,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
  },
  sizeBtn: {
    height: 20,
    minWidth: 22,
    paddingLeft: 5,
    paddingRight: 5,
    borderWidth: 0,
    borderRadius: 3,
    backgroundColor: "transparent",
    color: colors.muted,
    fontSize: 11,
    fontWeight: 500,
    cursor: "pointer",
  },
  sizeBtnActive: {
    backgroundColor: colors.accent,
    color: colors.accentFg,
  },
  tray: {
    marginTop: 24,
    padding: 14,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  floatBar: {
    position: "fixed",
    left: "50%",
    bottom: 20,
    zIndex: 60,
    display: "flex",
    alignItems: "center",
    gap: 8,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 12,
    paddingRight: 8,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    boxShadow: colors.shadowFloat,
  },
  spin: {
    animationName: "spin",
    animationDuration: "800ms",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
});

const ALL_WIDGET_IDS: WidgetId[] = ["due", "changes", "plan", "briefs", "units", "grades", "agents", "profile", "calls"];
const SIZES: WidgetSize[] = ["s", "m", "l"];

function formatCompactDue(iso: string, zone: string, nowMs: number, todayKey: string): string {
  const dk = dayKey(iso, zone);
  if (dk === todayKey) {
    return `Today · ${formatIn(iso, zone, { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  }
  const tomorrowKey = dayKey(new Date(nowMs + 86_400_000).toISOString(), zone);
  if (dk === tomorrowKey) {
    return `Tomorrow · ${formatIn(iso, zone, { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  }
  return formatIn(iso, zone, { weekday: "short", day: "numeric", month: "short" });
}

export default function OverviewPage() {
  const { data, syncing, syncNow, togglePlanTask, saveBoardLayout, resetBoardLayout } = usePanel();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<BoardSlot[] | null>(null);
  const [savingBoard, setSavingBoard] = useState(false);

  const slots = editing && draft ? draft : data?.overview.boardLayout ?? [];

  const hiddenIds = useMemo(() => {
    const shown = new Set(slots.map((x) => x.id));
    return ALL_WIDGET_IDS.filter((id) => !shown.has(id));
  }, [slots]);

  if (!data) return null;

  const nowMs = Date.parse(data.meta.now);
  const zone = data.meta.timezone;
  const todayKey = dayKey(data.meta.now, zone);
  const { overdue, ahead } = data.overview;
  const thisWeekPlan = data.plans.items.find((p) => p.kind === "weekly" && p.subject === data.plans.currentWeek) ?? null;
  const unreadBriefs = data.briefs.filter((b) => !b.readAt);

  // Calm, pure-ink focus headline (zero red underline clutter)
  let eyebrowText: string | null = null;
  let eyebrowDot: string | null = null;
  let headlineText = "Nothing pressing right now";

  if (overdue.length > 0) {
    const first = overdue[0];
    const lateAgo = first.dueAt ? relativeTime(first.dueAt, nowMs).replace(/ ago$/, "") : "";
    eyebrowDot = "#dc3e42";
    eyebrowText = `${first.course ? `${first.course} · ` : ""}Overdue`;
    headlineText = lateAgo ? `${first.title} is ${lateAgo} overdue` : `${first.title} is overdue`;
  } else if (ahead.length > 0) {
    const first = ahead[0];
    const inWhen = first.dueAt ? relativeTime(first.dueAt, nowMs) : "soon";
    eyebrowDot = first.dueAt && Date.parse(first.dueAt) - nowMs <= 48 * 3_600_000 ? "#d4881c" : "#2e9a5e";
    eyebrowText = `${first.course ? `${first.course} · ` : ""}Up next`;
    headlineText = `${first.title} is due ${inWhen}`;
  } else if (data.meta.configuredSources === 0) {
    headlineText = "Connect a source to begin";
  }

  const startEdit = () => {
    setDraft(data.overview.boardLayout.map((x) => ({ ...x })));
    setEditing(true);
  };

  const cancelEdit = () => {
    setEditing(false);
    setDraft(null);
  };

  const commitEdit = async () => {
    if (!draft) return;
    setSavingBoard(true);
    try {
      await saveBoardLayout(draft);
      setEditing(false);
      setDraft(null);
    } finally {
      setSavingBoard(false);
    }
  };

  const resetEdit = async () => {
    setSavingBoard(true);
    try {
      await resetBoardLayout();
      setEditing(false);
      setDraft(null);
    } finally {
      setSavingBoard(false);
    }
  };

  const widgetLinks: Record<WidgetId, { href: string; label: string } | null> = {
    due: { href: "/panel/due/", label: "All" },
    changes: { href: "/panel/changes/", label: "All" },
    units: { href: "/panel/units/", label: "All" },
    briefs: { href: "/panel/briefs/", label: "All" },
    plan: { href: "/panel/plans/", label: "Open" },
    grades: { href: "/panel/grades/", label: "All" },
    agents: { href: "/panel/activity/", label: "Activity" },
    profile: { href: "/panel/memory/", label: "Memory" },
    calls: { href: "/panel/activity/", label: "Log" },
  };

  const widgetCount = (id: WidgetId): string | undefined => {
    switch (id) {
      case "due":
        return overdue.length + ahead.length > 0 ? String(overdue.length + ahead.length) : undefined;
      case "briefs":
        return unreadBriefs.length > 0 ? String(unreadBriefs.length) : undefined;
      case "plan":
        return thisWeekPlan && thisWeekPlan.total > 0 ? `${thisWeekPlan.done}/${thisWeekPlan.total}` : undefined;
      case "units":
        return data.units.length > 0 ? String(data.units.length) : undefined;
      default:
        return undefined;
    }
  };

  const renderWidgetBody = (id: WidgetId) => {
    switch (id) {
      case "due": {
        const upcomingShown = ahead.slice(0, Math.max(4, 6 - overdue.length));
        if (overdue.length === 0 && upcomingShown.length === 0) {
          return <div {...stylex.props(ui.empty)}>Nothing due in the next 14 days.</div>;
        }
        return (
          <div>
            {overdue.length > 0 ? (
              <>
                <ul {...stylex.props(s.list)}>
                  {overdue.map((item, idx) => {
                    const href = internalHref(item.href);
                    const content = (
                      <>
                        <SourceDot hue="#dc3e42" size={6} />
                        <span {...stylex.props(s.courseCol)}>{item.course ?? "—"}</span>
                        <span {...stylex.props(s.rowTitle)}>{item.title}</span>
                        <span {...stylex.props(s.rowMeta, s.rowMetaLate)}>
                          {item.dueAt ? relativeTime(item.dueAt, nowMs) : "Late"}
                        </span>
                      </>
                    );
                    return (
                      <li key={`${item.source}:${item.itemId}`} {...stylex.props(s.row, idx === overdue.length - 1 && s.rowLast)}>
                        {href && item.external ? (
                          <a href={href} target="_blank" rel="noopener noreferrer" {...stylex.props(s.rowLink)}>
                            {content}
                          </a>
                        ) : href ? (
                          <Link href={href} {...stylex.props(s.rowLink)}>
                            {content}
                          </Link>
                        ) : (
                          <div {...stylex.props(s.rowLink)}>{content}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {upcomingShown.length > 0 ? (
                  <div {...stylex.props(s.nowLine)}>
                    <span>Now · {formatIn(data.meta.now, zone, { hour: "2-digit", minute: "2-digit", hour12: false })}</span>
                    <span {...stylex.props(s.nowRule)} />
                  </div>
                ) : null}
              </>
            ) : null}

            <ul {...stylex.props(s.list)}>
              {upcomingShown.map((item, idx) => {
                const hoursAway = item.dueAt ? (Date.parse(item.dueAt) - nowMs) / 3_600_000 : 999;
                const dotHue = item.handedIn ? "#2e9a5e" : hoursAway <= 48 ? "#d4881c" : "#a0a0ac";
                const href = internalHref(item.href);
                const content = (
                  <>
                    <SourceDot hue={dotHue} size={6} />
                    <span {...stylex.props(s.courseCol)}>{item.course ?? "—"}</span>
                    <span {...stylex.props(s.rowTitle, item.handedIn && s.rowTitleDone)}>{item.title}</span>
                    <span {...stylex.props(s.rowMeta)}>
                      {item.dueAt ? formatCompactDue(item.dueAt, zone, nowMs, todayKey) : ""}
                    </span>
                  </>
                );
                return (
                  <li key={`${item.source}:${item.itemId}`} {...stylex.props(s.row, idx === upcomingShown.length - 1 && s.rowLast)}>
                    {href && item.external ? (
                      <a href={href} target="_blank" rel="noopener noreferrer" {...stylex.props(s.rowLink)}>
                        {content}
                      </a>
                    ) : href ? (
                      <Link href={href} {...stylex.props(s.rowLink)}>
                        {content}
                      </Link>
                    ) : (
                      <div {...stylex.props(s.rowLink)}>{content}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      }

      case "changes": {
        const list = data.overview.recentChanges.slice(0, 6);
        if (list.length === 0) return <div {...stylex.props(ui.empty)}>No recent changes.</div>;
        return (
          <ul {...stylex.props(s.list)}>
            {list.map((ch, idx) => {
              const target = internalHref(ch.href);
              const dotHue =
                ch.type === "deadline.changed"
                  ? "#d4881c"
                  : ch.type === "grade.changed"
                    ? "#2e9a5e"
                    : ch.type === "notice.posted"
                      ? "#0e9398"
                      : "#a0a0ac";
              const inner = (
                <>
                  <SourceDot hue={dotHue} size={5.5} />
                  {ch.course ? <span {...stylex.props(s.courseCol)} style={{ width: 54 }}>{ch.course}</span> : null}
                  <span {...stylex.props(s.rowTitle, s.rowTitleSm)}>{ch.title}</span>
                  <span {...stylex.props(s.rowMeta, s.rowMetaFaint)}>{shortAgo(ch.createdAt, nowMs)}</span>
                </>
              );
              return (
                <li key={ch.seq} {...stylex.props(s.row, idx === list.length - 1 && s.rowLast)}>
                  {target && ch.external ? (
                    <a href={target} target="_blank" rel="noopener noreferrer" {...stylex.props(s.rowLink)}>
                      {inner}
                    </a>
                  ) : target ? (
                    <Link href={target} {...stylex.props(s.rowLink)}>
                      {inner}
                    </Link>
                  ) : (
                    <div {...stylex.props(s.rowLink)}>{inner}</div>
                  )}
                </li>
              );
            })}
          </ul>
        );
      }

      case "plan": {
        if (!thisWeekPlan) {
          return (
            <div {...stylex.props(ui.empty)}>
              <p style={{ margin: 0 }}>No plan for this week yet.</p>
              <AskChip align="center" line="Plan my week." />
            </div>
          );
        }
        const tasks = thisWeekPlan.blocks.flatMap((b) => (b.type === "tasks" ? b.items : []));
        const visibleTasks = tasks.filter((t) => !t.checked).slice(0, 5);
        const shownTasks = visibleTasks.length > 0 ? visibleTasks : tasks.slice(0, 5);
        return (
          <div data-overview-plan>
            <ul {...stylex.props(s.list)}>
              {shownTasks.map((t, idx) => (
                <li
                  key={t.line}
                  onClick={() => togglePlanTask(thisWeekPlan.key, t.line, t.text)}
                  {...stylex.props(s.planTask, idx === shownTasks.length - 1 && s.rowLast)}
                >
                  <PlanCheckbox
                    size="sm"
                    checked={t.checked}
                    label={t.text}
                    onToggle={() => togglePlanTask(thisWeekPlan.key, t.line, t.text)}
                  />
                  <span {...stylex.props(s.rowTitle, t.checked && s.rowTitleDone)}>
                    {t.text.replace(/[*_`]/g, "")}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        );
      }

      case "briefs": {
        const list = unreadBriefs.slice(0, 4);
        if (list.length === 0) {
          return (
            <div {...stylex.props(ui.empty)}>
              <CheckCircle2 size={18} strokeWidth={1.6} style={{ opacity: 0.45 }} />
              <span>All caught up.</span>
            </div>
          );
        }
        return (
          <ul {...stylex.props(s.list)}>
            {list.map((b, idx) => (
              <li key={b.id} {...stylex.props(s.row, idx === list.length - 1 && s.rowLast)}>
                <Link href="/panel/briefs/" {...stylex.props(s.rowLink)}>
                  <SourceDot hue="#0e9398" size={5.5} />
                  <span {...stylex.props(s.rowTitle, s.rowTitleSm)}>{b.title}</span>
                  <span {...stylex.props(s.rowMeta, s.rowMetaFaint)}>{shortAgo(b.createdAt, nowMs)}</span>
                </Link>
              </li>
            ))}
          </ul>
        );
      }

      case "units": {
        if (data.units.length === 0) return <div {...stylex.props(ui.empty)}>Units appear after the first sync.</div>;
        return (
          <ul {...stylex.props(s.list)}>
            {data.units.map((u, idx) => (
              <li key={u.code} {...stylex.props(s.row, idx === data.units.length - 1 && s.rowLast)}>
                <Link href={`/panel/units/?code=${encodeURIComponent(u.code)}`} {...stylex.props(s.rowLink)}>
                  <span {...stylex.props(s.courseCol)}>{u.code}</span>
                  <span {...stylex.props(s.rowTitle)}>{u.shortName || u.title || u.code}</span>
                  <span {...stylex.props(s.rowMeta, s.rowMetaFaint)}>{u.due30d} due</span>
                </Link>
              </li>
            ))}
          </ul>
        );
      }

      case "grades": {
        const marked = data.grades
          .filter((g) => g.grade)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.order - a.order)
          .slice(0, 5);
        if (marked.length === 0) return <div {...stylex.props(ui.empty)}>No grades yet.</div>;
        return (
          <ul {...stylex.props(s.list)}>
            {marked.map((g, idx) => (
              <li key={`${g.course}-${g.itemId}`} {...stylex.props(s.row, idx === marked.length - 1 && s.rowLast)}>
                <span {...stylex.props(s.courseCol)} style={{ width: 54 }}>{g.course ?? "—"}</span>
                <span {...stylex.props(s.rowTitle, s.rowTitleSm)}>{g.title}</span>
                <span {...stylex.props(s.rowMeta, ui.fgText)} style={{ fontWeight: 560 }}>
                  {g.percent !== null ? `${g.percent}%` : g.grade}
                </span>
              </li>
            ))}
          </ul>
        );
      }

      case "agents": {
        const weekCalls = data.activity.stats.daily7d.reduce((sum, d) => sum + d.calls, 0);
        return (
          <div style={{ paddingTop: 8 }}>
            <p {...stylex.props(ui.muted)} style={{ margin: "0 0 10px", fontSize: 12.5 }}>
              <strong {...stylex.props(ui.tabular, ui.fgText)} style={{ fontSize: 17, fontWeight: 600, marginRight: 5 }}>
                {weekCalls}
              </strong>
              calls in 7 days
            </p>
            <ActivityChart days={data.activity.stats.daily7d} compact />
          </div>
        );
      }

      case "profile": {
        const user = data.memory.stores.find((st) => st.target === "user");
        if (!user || user.items.length === 0) {
          return (
            <div {...stylex.props(ui.empty)}>
              <p style={{ margin: 0 }}>Nothing saved about you yet.</p>
              <AskChip align="center" line="Remember my degree, goals and how I like plans formatted." />
            </div>
          );
        }
        return (
          <ul {...stylex.props(s.list)}>
            {user.items.slice(0, 4).map((it, idx) => (
              <li key={it.id} {...stylex.props(s.row, idx === Math.min(user.items.length, 4) - 1 && s.rowLast)}>
                <span {...stylex.props(s.rowTitle, s.rowTitleSm)}>{it.text}</span>
              </li>
            ))}
          </ul>
        );
      }

      case "calls": {
        const list = data.overview.recentActivity.slice(0, 5);
        if (list.length === 0) return <div {...stylex.props(ui.empty)}>No agent calls yet.</div>;
        return (
          <ul {...stylex.props(s.list)}>
            {list.map((act, idx) => (
              <li key={act.id} {...stylex.props(s.row, idx === list.length - 1 && s.rowLast)}>
                <ClientBadge actorId={act.actorId} size="sm" />
                <span {...stylex.props(s.rowTitle, s.rowTitleSm, ui.mono)} style={{ fontSize: 12 }}>
                  {act.name}
                </span>
                <span {...stylex.props(s.rowMeta, s.rowMetaFaint)}>{shortAgo(act.at, nowMs)}</span>
              </li>
            ))}
          </ul>
        );
      }
    }
  };

  const planPct = thisWeekPlan && thisWeekPlan.total > 0 ? (thisWeekPlan.done / thisWeekPlan.total) * 100 : 0;

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.11 }} {...stylex.props(s.page)}>
      <header>
        <div {...stylex.props(s.heroBar)}>
          <div {...stylex.props(s.heroLeft)}>
            {eyebrowText ? (
              <div {...stylex.props(s.eyebrow)}>
                {eyebrowDot ? <SourceDot hue={eyebrowDot} size={6} /> : null}
                <span>{eyebrowText}</span>
              </div>
            ) : null}
            <h1 {...stylex.props(s.headline)}>{headlineText}</h1>
          </div>
          <div {...stylex.props(s.heroActions)}>
            <button
              type="button"
              data-board-edit
              onClick={editing ? cancelEdit : startEdit}
              {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
            >
              <SlidersHorizontal size={12.5} strokeWidth={1.7} />
              <span>{editing ? "Done" : "Customize"}</span>
            </button>
            <button type="button" onClick={syncNow} disabled={syncing} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
              <RefreshCw size={12.5} strokeWidth={1.7} {...stylex.props(syncing && s.spin)} />
              <span>{syncing ? "Syncing…" : "Sync"}</span>
            </button>
          </div>
        </div>

        {/* Quiet hairline metric ledger — replaces stacked KPI cards */}
        <div {...stylex.props(s.ledger)}>
          {overdue.length > 0 ? (
            <>
              <Link href="/panel/due/" {...stylex.props(s.ledgerLink)}>
                <SourceDot hue="#dc3e42" size={5.5} />
                <span {...stylex.props(s.ledgerNum, s.ledgerNumDanger)}>{overdue.length}</span>
                <span>overdue</span>
              </Link>
              <span {...stylex.props(s.ledgerPipe)} aria-hidden="true" />
            </>
          ) : null}
          <Link href="/panel/due/" {...stylex.props(s.ledgerLink)}>
            <span {...stylex.props(s.ledgerNum)}>{ahead.length}</span>
            <span>due in 14 days</span>
          </Link>
          {thisWeekPlan ? (
            <>
              <span {...stylex.props(s.ledgerPipe)} aria-hidden="true" />
              <Link href="/panel/plans/" {...stylex.props(s.ledgerLink)}>
                <span {...stylex.props(s.ledgerNum)}>
                  {thisWeekPlan.done}/{thisWeekPlan.total}
                </span>
                <span>this week</span>
                <span {...stylex.props(s.miniTrack)} aria-hidden="true">
                  <motion.span
                    animate={{ width: `${planPct}%` }}
                    transition={{ duration: 0.25, ease: EASE_OUT }}
                    {...stylex.props(ui.progressFill, thisWeekPlan.total > 0 && thisWeekPlan.done === thisWeekPlan.total && ui.progressFillDone)}
                  />
                </span>
              </Link>
            </>
          ) : null}
          {unreadBriefs.length > 0 ? (
            <>
              <span {...stylex.props(s.ledgerPipe)} aria-hidden="true" />
              <Link href="/panel/briefs/" {...stylex.props(s.ledgerLink)}>
                <span {...stylex.props(s.ledgerNum)}>{unreadBriefs.length}</span>
                <span>unread brief{unreadBriefs.length === 1 ? "" : "s"}</span>
              </Link>
            </>
          ) : null}
        </div>

        {/* Max 2 restrained prompt triggers */}
        {data.overview.asks.length > 0 ? (
          <div {...stylex.props(s.asksRow)}>
            {data.overview.asks.slice(0, 2).map((line) => (
              <AskChip key={line} line={line} />
            ))}
            <Link href="/panel/playbooks/" {...stylex.props(s.asksMore)}>
              All playbooks
            </Link>
          </div>
        ) : null}
      </header>

      <div {...stylex.props(s.board)} data-board data-editing={editing ? "1" : undefined}>
        {slots.map((slot, index) => {
          const title = data.overview.widgetsMeta[slot.id] ?? slot.id;
          const more = widgetLinks[slot.id];
          const count = widgetCount(slot.id);
          const spanStyle = slot.size === "l" ? s.spanL : slot.size === "m" ? s.spanM : s.spanS;
          return (
            <motion.section
              key={slot.id}
              layout
              transition={SPRING_GENTLE}
              data-widget={slot.id}
              data-size={slot.size}
              {...stylex.props(s.module, spanStyle, editing && s.moduleEditing)}
            >
              {editing ? (
                <div {...stylex.props(s.editStrip)}>
                  <GripVertical size={13} style={{ opacity: 0.4 }} />
                  <div {...stylex.props(s.sizeGroup)} role="group" aria-label="Module width">
                    {SIZES.map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        data-size={sz}
                        aria-pressed={slot.size === sz}
                        onClick={() =>
                          setDraft((cur) => (cur ? cur.map((x) => (x.id === slot.id ? { ...x, size: sz } : x)) : cur))
                        }
                        {...stylex.props(s.sizeBtn, slot.size === sz && s.sizeBtnActive)}
                      >
                        {sz.toUpperCase()}
                      </button>
                    ))}
                  </div>
                  <div style={{ marginLeft: "auto", display: "inline-flex", gap: 3 }}>
                    <button
                      type="button"
                      disabled={index === 0}
                      aria-label="Move earlier"
                      onClick={() =>
                        setDraft((cur) => {
                          if (!cur || index === 0) return cur;
                          const copy = [...cur];
                          [copy[index - 1], copy[index]] = [copy[index], copy[index - 1]];
                          return copy;
                        })
                      }
                      {...stylex.props(ui.btn, ui.btnSecondary, ui.btnIcon)}
                    >
                      <ArrowUp size={12} />
                    </button>
                    <button
                      type="button"
                      disabled={index === slots.length - 1}
                      aria-label="Move later"
                      onClick={() =>
                        setDraft((cur) => {
                          if (!cur || index >= cur.length - 1) return cur;
                          const copy = [...cur];
                          [copy[index], copy[index + 1]] = [copy[index + 1], copy[index]];
                          return copy;
                        })
                      }
                      {...stylex.props(ui.btn, ui.btnSecondary, ui.btnIcon)}
                    >
                      <ArrowDown size={12} />
                    </button>
                    <button
                      type="button"
                      aria-label={`Hide ${title}`}
                      onClick={() => setDraft((cur) => (cur ? cur.filter((x) => x.id !== slot.id) : cur))}
                      {...stylex.props(ui.btn, ui.btnSecondary, ui.btnIcon)}
                    >
                      <EyeOff size={12} />
                    </button>
                  </div>
                </div>
              ) : null}

              <div {...stylex.props(s.secHead)}>
                <div {...stylex.props(s.secTitleWrap)}>
                  <h2 {...stylex.props(s.secTitle)}>{title}</h2>
                  {count !== undefined ? <span {...stylex.props(s.secCount)}>{count}</span> : null}
                  {slot.id === "plan" && thisWeekPlan && thisWeekPlan.total > 0 ? (
                    <div {...stylex.props(ui.progressTrack, s.planInlineProgress)}>
                      <motion.span
                        animate={{ width: `${planPct}%` }}
                        transition={{ duration: 0.25, ease: EASE_OUT }}
                        {...stylex.props(ui.progressFill, thisWeekPlan.done === thisWeekPlan.total && ui.progressFillDone)}
                      />
                    </div>
                  ) : null}
                </div>
                {more ? (
                  <Link href={more.href} {...stylex.props(ui.moreLink)}>
                    <span>{more.label}</span>
                    <ArrowUpRight size={12} strokeWidth={1.7} />
                  </Link>
                ) : null}
              </div>

              <div {...stylex.props(s.secBody, editing && s.secBodyDim)}>
                {renderWidgetBody(slot.id)}
              </div>
            </motion.section>
          );
        })}
      </div>

      {editing && hiddenIds.length > 0 ? (
        <div {...stylex.props(s.tray)}>
          <span {...stylex.props(ui.muted, ui.small)} style={{ marginRight: 4 }}>
            Pin to overview
          </span>
          {hiddenIds.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => setDraft((cur) => [...(cur ?? []), { id, size: id === "units" || id === "due" || id === "plan" ? "m" : "s" }])}
              {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
            >
              <Plus size={12} />
              <span>{data.overview.widgetsMeta[id] ?? id}</span>
            </button>
          ))}
        </div>
      ) : null}

      <AnimatePresence>
        {editing ? (
          <motion.div
            initial={{ opacity: 0, y: 14, x: "-50%" }}
            animate={{ opacity: 1, y: 0, x: "-50%" }}
            exit={{ opacity: 0, y: 14, x: "-50%" }}
            transition={{ duration: 0.16, ease: EASE_OUT }}
            {...stylex.props(s.floatBar)}
          >
            <span {...stylex.props(ui.small, ui.muted)} style={{ paddingRight: 4 }}>
              Customize layout
            </span>
            <button type="button" onClick={resetEdit} disabled={savingBoard} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
              <RotateCcw size={12} />
              <span>Reset</span>
            </button>
            <button type="button" data-board-cancel onClick={cancelEdit} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
              Cancel
            </button>
            <button type="button" onClick={commitEdit} disabled={savingBoard} {...stylex.props(ui.btn, ui.btnSm)}>
              <Check size={12} />
              <span>{savingBoard ? "Saving…" : "Save"}</span>
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.div>
  );
}
