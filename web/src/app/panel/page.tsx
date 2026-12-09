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
import { ClientBadge } from "@/components/BrandMark";
import { PlanCheckbox } from "@/components/PlanCheckbox";
import { SegmentedControl } from "@/components/SegmentedControl";
import { PageFrame } from "@/components/Shell";
import { EventGlyph, StatusRing, type TaskStatusKind } from "@/components/StatusIcon";
import { dayKey, formatIn, internalHref, relativeTime, shortAgo } from "@/lib/date";
import { EASE_OUT, SPRING_GENTLE } from "@/lib/motion";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii } from "@/styles/tokens.stylex";
import type { BoardSlot, WidgetId, WidgetSize } from "@/types";

const TABLET = "@media (max-width: 1060px)";
const MOBILE = "@media (max-width: 680px)";

const s = stylex.create({
  board: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(12, minmax(0, 1fr))",
      [TABLET]: "minmax(0, 1fr)",
    },
    gap: 16,
    alignItems: "stretch",
  },
  widget: {
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    boxShadow: "0 1px 2px rgba(17,19,24,0.03)",
    overflow: "hidden",
  },
  widgetEditing: {
    borderStyle: "dashed",
    borderColor: colors.brand,
  },
  spanS: {
    gridColumn: {
      default: "span 5",
      [TABLET]: "span 1",
    },
  },
  spanM: {
    gridColumn: {
      default: "span 7",
      [TABLET]: "span 1",
    },
  },
  spanL: {
    gridColumn: {
      default: "span 12",
      [TABLET]: "span 1",
    },
  },

  wHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    minHeight: 44,
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 16,
    paddingRight: 14,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  wTitleRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
  },
  wTitle: {
    margin: 0,
    fontSize: 13.5,
    lineHeight: "18px",
    fontWeight: 600,
    letterSpacing: "-0.01em",
    color: colors.fg,
  },
  wMeta: {
    fontSize: 12,
    fontWeight: 500,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  wBody: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  wBodyDim: {
    opacity: 0.45,
    pointerEvents: "none",
  },
  wFoot: {
    marginTop: "auto",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 16,
    paddingRight: 14,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    backgroundColor: colors.bg,
  },
  wFootLink: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    fontSize: 12,
    fontWeight: 500,
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    transitionProperty: "color",
    transitionDuration: "110ms",
  },

  // Widget 1: Interactive 7-day calendar strip
  calStrip: {
    display: "grid",
    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
    gap: 4,
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 12,
    paddingRight: 12,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
    backgroundColor: colors.bg,
  },
  calDay: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 2,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 2,
    paddingRight: 2,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: radii.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.control,
    },
    cursor: "pointer",
    transitionProperty: "background-color, border-color",
    transitionDuration: "110ms",
  },
  calDayToday: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
  },
  calDayActive: {
    backgroundColor: colors.brandSoft,
    borderColor: colors.brand,
  },
  calDow: {
    fontSize: 10.5,
    fontWeight: 500,
    color: colors.muted,
    lineHeight: 1,
  },
  calNum: {
    fontSize: 13,
    fontWeight: 600,
    color: colors.fg,
    fontVariantNumeric: "tabular-nums",
    lineHeight: "18px",
  },
  calNumActive: {
    color: colors.brand,
  },
  calDots: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    height: 6,
  },
  calDot: {
    width: 4.5,
    height: 4.5,
    borderRadius: 999,
    backgroundColor: colors.faint,
  },
  calDotDanger: {
    backgroundColor: colors.danger,
  },
  calDotBrand: {
    backgroundColor: colors.brand,
  },

  // Linear issue list rows
  listPad: {
    paddingTop: 4,
    paddingBottom: 6,
    paddingLeft: 8,
    paddingRight: 8,
    listStyle: "none",
    margin: 0,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minHeight: 38,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 8,
    paddingRight: 8,
    borderRadius: radii.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.surface2,
    },
    transitionProperty: "background-color",
    transitionDuration: "90ms",
  },
  rowLink: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minWidth: 0,
    flex: 1,
  },
  rowTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    lineHeight: "18px",
    fontWeight: 500,
    color: colors.fg,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  rowTitleDone: {
    color: colors.muted,
    textDecoration: "line-through",
  },
  rowDue: {
    flexShrink: 0,
    fontSize: 12,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  rowDueLate: {
    color: colors.dangerText,
    fontWeight: 540,
  },
  rowDueFaint: {
    color: colors.faint,
  },

  // Widget 2: Linear Active Cycle progress visualizer
  cycleHead: {
    paddingTop: 12,
    paddingBottom: 12,
    paddingLeft: 16,
    paddingRight: 16,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
    backgroundColor: colors.bg,
  },
  cycleMetaRow: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 8,
  },
  cyclePct: {
    fontSize: 18,
    fontWeight: 600,
    letterSpacing: "-0.02em",
    color: colors.fg,
    fontVariantNumeric: "tabular-nums",
  },
  segBar: {
    display: "grid",
    gap: 3,
    height: 6,
  },
  segCell: {
    borderRadius: 2,
    backgroundColor: colors.control,
    overflow: "hidden",
    transitionProperty: "background-color",
    transitionDuration: "180ms",
  },
  segCellDone: {
    backgroundColor: colors.brand,
  },
  segCellAllDone: {
    backgroundColor: colors.success,
  },
  planTask: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minHeight: 36,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 8,
    paddingRight: 8,
    borderRadius: radii.sm,
    cursor: "pointer",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.surface2,
    },
    transitionProperty: "background-color",
    transitionDuration: "90ms",
  },

  // Widget 3: Linear Projects 2x2 Course Matrix
  courseGrid: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [MOBILE]: "minmax(0, 1fr)",
    },
    gap: 10,
    padding: 12,
  },
  courseCard: {
    display: "flex",
    flexDirection: "column",
    padding: 12,
    borderRadius: radii.md,
    backgroundColor: {
      default: colors.bg,
      ":hover": colors.surface2,
    },
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":hover": colors.faint,
    },
    transitionProperty: "background-color, border-color",
    transitionDuration: "110ms",
    minWidth: 0,
  },
  courseTop: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  courseCode: {
    fontSize: 12,
    fontWeight: 600,
    color: colors.fg,
    fontVariantNumeric: "tabular-nums",
  },
  courseStats: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    fontSize: 11.5,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  courseName: {
    marginTop: 4,
    fontSize: 13,
    fontWeight: 500,
    color: colors.fg2,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  courseFoot: {
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    display: "flex",
    alignItems: "center",
    gap: 7,
    fontSize: 12,
    color: colors.muted,
    minWidth: 0,
  },

  // Customize edit controls
  editStrip: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    paddingTop: 7,
    paddingBottom: 7,
    paddingLeft: 12,
    paddingRight: 10,
    backgroundColor: colors.surface2,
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
    marginTop: 16,
    padding: 12,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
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
  kbdGroup: {
    display: "inline-flex",
    alignItems: "center",
    gap: 3,
  },
});

const ALL_WIDGET_IDS: WidgetId[] = ["due", "plan", "units", "changes", "briefs", "grades", "agents", "profile", "calls"];
const SIZES: WidgetSize[] = ["s", "m", "l"];

function dueStatus(dueAt: string | null, handedIn: boolean, nowMs: number): TaskStatusKind {
  if (handedIn) return "done";
  if (!dueAt) return "upcoming";
  const diffMs = Date.parse(dueAt) - nowMs;
  if (diffMs < 0) return "overdue";
  if (diffMs <= 48 * 3_600_000) return "soon";
  return "upcoming";
}

function compactDueLabel(dueAt: string | null, zone: string, nowMs: number, todayKey: string, tomorrowKey: string): string {
  if (!dueAt) return "";
  const ms = Date.parse(dueAt);
  if (ms < nowMs) return `${relativeTime(dueAt, nowMs).replace(/ ago$/, "")} late`;
  const dk = dayKey(dueAt, zone);
  if (dk === todayKey) return `Today ${formatIn(dueAt, zone, { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  if (dk === tomorrowKey) return "Tomorrow";
  return formatIn(dueAt, zone, { weekday: "short", day: "numeric" });
}

export default function OverviewPage() {
  const { data, syncing, syncNow, togglePlanTask, markBriefRead, saveBoardLayout, resetBoardLayout } = usePanel();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<BoardSlot[] | null>(null);
  const [savingBoard, setSavingBoard] = useState(false);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [inboxTab, setInboxTab] = useState<"updates" | "briefs">("updates");

  const slots = editing && draft ? draft : data?.overview.boardLayout ?? [];

  const hiddenIds = useMemo(() => {
    const shown = new Set(slots.map((x) => x.id));
    return ALL_WIDGET_IDS.filter((id) => !shown.has(id));
  }, [slots]);

  const gradeAvgByCourse = useMemo(() => {
    const sums = new Map<string, { total: number; count: number }>();
    if (!data) return new Map<string, number>();
    for (const g of data.grades) {
      if (!g.course || g.percent === null) continue;
      const entry = sums.get(g.course) ?? { total: 0, count: 0 };
      entry.total += g.percent;
      entry.count += 1;
      sums.set(g.course, entry);
    }
    const out = new Map<string, number>();
    for (const [k, v] of sums) out.set(k, Math.round(v.total / v.count));
    return out;
  }, [data]);

  if (!data) return null;

  const nowMs = Date.parse(data.meta.now);
  const zone = data.meta.timezone;
  const todayKey = dayKey(data.meta.now, zone);
  const tomorrowKey = dayKey(new Date(nowMs + 86_400_000).toISOString(), zone);
  const { overdue, ahead } = data.overview;
  const allDue = [...overdue, ...ahead];
  const thisWeekPlan = data.plans.items.find((p) => p.kind === "weekly" && p.subject === data.plans.currentWeek) ?? null;
  const unreadBriefs = data.briefs.filter((b) => !b.readAt);

  // Build 7-day interactive calendar strip starting today
  const sevenDays = Array.from({ length: 7 }, (_, i) => {
    const iso = new Date(nowMs + i * 86_400_000).toISOString();
    const key = dayKey(iso, zone);
    const itemsOnDay = allDue.filter((it) => it.dueAt && dayKey(it.dueAt, zone) === key);
    const hasOverdueHere = i === 0 && overdue.length > 0;
    return {
      key,
      dow: formatIn(iso, zone, { weekday: "short" }).slice(0, 3),
      dom: formatIn(iso, zone, { day: "numeric" }),
      isToday: i === 0,
      count: itemsOnDay.length,
      hasOverdueHere,
    };
  });

  const subtitleSummary =
    overdue.length > 0
      ? `${overdue.length} overdue · ${ahead.length} due in 14 days`
      : ahead.length > 0
        ? `${ahead.length} due in 14 days`
        : "All clear";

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

  const renderWidget = (slot: BoardSlot) => {
    switch (slot.id) {
      case "due": {
        const visibleItems = selectedDay
          ? allDue.filter((it) => {
              if (!it.dueAt) return false;
              const dk = dayKey(it.dueAt, zone);
              return dk === selectedDay || (selectedDay === todayKey && Date.parse(it.dueAt) < nowMs && !it.handedIn);
            })
          : allDue.slice(0, 6);

        return (
          <>
            <div {...stylex.props(s.wHead)}>
              <div {...stylex.props(s.wTitleRow)}>
                <h2 {...stylex.props(s.wTitle)}>Schedule</h2>
                <span {...stylex.props(s.wMeta)}>{allDue.length}</span>
              </div>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                {selectedDay ? (
                  <button type="button" onClick={() => setSelectedDay(null)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                    Show all
                  </button>
                ) : null}
                <Link href="/panel/due/" {...stylex.props(ui.moreLink)}>
                  <span>Deadlines</span>
                  <ArrowUpRight size={12} strokeWidth={1.7} />
                </Link>
              </div>
            </div>

            <div {...stylex.props(s.wBody, editing && s.wBodyDim)}>
              <div {...stylex.props(s.calStrip)} role="group" aria-label="Next 7 days">
                {sevenDays.map((d) => {
                  const active = selectedDay === d.key;
                  return (
                    <button
                      key={d.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSelectedDay(active ? null : d.key)}
                      {...stylex.props(s.calDay, d.isToday && !active && s.calDayToday, active && s.calDayActive)}
                    >
                      <span {...stylex.props(s.calDow)}>{d.dow}</span>
                      <span {...stylex.props(s.calNum, active && s.calNumActive)}>{d.dom}</span>
                      <span {...stylex.props(s.calDots)}>
                        {d.hasOverdueHere ? <span {...stylex.props(s.calDot, s.calDotDanger)} /> : null}
                        {d.count > 0 ? <span {...stylex.props(s.calDot, active && s.calDotBrand)} /> : null}
                        {d.count > 1 ? <span {...stylex.props(s.calDot, active && s.calDotBrand)} /> : null}
                      </span>
                    </button>
                  );
                })}
              </div>

              {visibleItems.length === 0 ? (
                <div {...stylex.props(ui.empty)}>
                  {selectedDay ? "Nothing due on this day." : "Nothing due in the next 14 days."}
                </div>
              ) : (
                <ul {...stylex.props(s.listPad)}>
                  {visibleItems.map((item) => {
                    const st = dueStatus(item.dueAt, item.handedIn, nowMs);
                    const href = internalHref(item.href);
                    const dueText = compactDueLabel(item.dueAt, zone, nowMs, todayKey, tomorrowKey);
                    const rowInner = (
                      <>
                        <StatusRing status={st} size={14} />
                        <span {...stylex.props(s.rowTitle, item.handedIn && s.rowTitleDone)}>{item.title}</span>
                        {item.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{item.course}</span> : null}
                        <span {...stylex.props(s.rowDue, st === "overdue" && s.rowDueLate)}>{dueText}</span>
                      </>
                    );
                    return (
                      <li key={`${item.source}:${item.itemId}`} {...stylex.props(s.row)}>
                        {href && item.external ? (
                          <a href={href} target="_blank" rel="noopener noreferrer" {...stylex.props(s.rowLink)}>
                            {rowInner}
                          </a>
                        ) : href ? (
                          <Link href={href} {...stylex.props(s.rowLink)}>
                            {rowInner}
                          </Link>
                        ) : (
                          <div {...stylex.props(s.rowLink)}>{rowInner}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </>
        );
      }

      case "plan": {
        const tasks = thisWeekPlan ? thisWeekPlan.blocks.flatMap((b) => (b.type === "tasks" ? b.items : [])) : [];
        const unchecked = tasks.filter((t) => !t.checked).slice(0, 5);
        const shownTasks = unchecked.length > 0 ? unchecked : tasks.slice(0, 5);
        const total = thisWeekPlan?.total ?? 0;
        const done = thisWeekPlan?.done ?? 0;
        const pct = total > 0 ? Math.round((done / total) * 100) : 0;
        const allDone = total > 0 && done === total;

        return (
          <>
            <div {...stylex.props(s.wHead)}>
              <div {...stylex.props(s.wTitleRow)}>
                <h2 {...stylex.props(s.wTitle)}>This week</h2>
                {thisWeekPlan ? <span {...stylex.props(s.wMeta)}>{thisWeekPlan.subject}</span> : null}
              </div>
              <Link href="/panel/plans/" {...stylex.props(ui.moreLink)}>
                <span>Plans</span>
                <ArrowUpRight size={12} strokeWidth={1.7} />
              </Link>
            </div>

            <div {...stylex.props(s.wBody, editing && s.wBodyDim)} data-overview-plan>
              {!thisWeekPlan ? (
                <div {...stylex.props(ui.empty)}>
                  <p style={{ margin: 0 }}>No plan for this week.</p>
                  <AskChip align="center" line="Plan my week." />
                </div>
              ) : (
                <>
                  <div {...stylex.props(s.cycleHead)}>
                    <div {...stylex.props(s.cycleMetaRow)}>
                      <span {...stylex.props(s.cyclePct)}>{pct}%</span>
                      <span {...stylex.props(s.wMeta)}>
                        {done} of {total} done
                      </span>
                    </div>
                    {total > 0 && total <= 16 ? (
                      <div {...stylex.props(s.segBar)} style={{ gridTemplateColumns: `repeat(${total}, minmax(0, 1fr))` }}>
                        {Array.from({ length: total }, (_, idx) => (
                          <span
                            key={idx}
                            {...stylex.props(s.segCell, idx < done && (allDone ? s.segCellAllDone : s.segCellDone))}
                          />
                        ))}
                      </div>
                    ) : (
                      <div {...stylex.props(ui.progressTrack)}>
                        <motion.span
                          animate={{ width: `${pct}%` }}
                          transition={{ duration: 0.25, ease: EASE_OUT }}
                          {...stylex.props(ui.progressFill, allDone && ui.progressFillDone)}
                        />
                      </div>
                    )}
                  </div>

                  <ul {...stylex.props(s.listPad)}>
                    {shownTasks.map((t) => (
                      <li
                        key={t.line}
                        onClick={() => togglePlanTask(thisWeekPlan.key, t.line, t.text)}
                        {...stylex.props(s.planTask)}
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
                </>
              )}

              <div {...stylex.props(s.wFoot)}>
                <Link href="/panel/plans/" {...stylex.props(s.wFootLink)}>
                  <span>Open full plan</span>
                  <ArrowUpRight size={12} />
                </Link>
                <span {...stylex.props(s.kbdGroup)}>
                  <kbd {...stylex.props(ui.kbd)}>G</kbd>
                  <kbd {...stylex.props(ui.kbd)}>P</kbd>
                </span>
              </div>
            </div>
          </>
        );
      }

      case "units": {
        return (
          <>
            <div {...stylex.props(s.wHead)}>
              <div {...stylex.props(s.wTitleRow)}>
                <h2 {...stylex.props(s.wTitle)}>Courses</h2>
                <span {...stylex.props(s.wMeta)}>{data.units.length}</span>
              </div>
              <Link href="/panel/units/" {...stylex.props(ui.moreLink)}>
                <span>All units</span>
                <ArrowUpRight size={12} strokeWidth={1.7} />
              </Link>
            </div>

            <div {...stylex.props(s.wBody, editing && s.wBodyDim)}>
              {data.units.length === 0 ? (
                <div {...stylex.props(ui.empty)}>Courses appear after the first sync.</div>
              ) : (
                <div {...stylex.props(s.courseGrid)}>
                  {data.units.map((u) => {
                    const avg = gradeAvgByCourse.get(u.code);
                    const nextSt = u.nextDue ? dueStatus(u.nextDue.dueAt, u.nextDue.handedIn, nowMs) : null;
                    return (
                      <Link key={u.code} href={`/panel/units/?code=${encodeURIComponent(u.code)}`} {...stylex.props(s.courseCard)}>
                        <div {...stylex.props(s.courseTop)}>
                          <span {...stylex.props(s.courseCode)}>{u.code}</span>
                          <span {...stylex.props(s.courseStats)}>
                            {avg !== undefined ? <strong {...stylex.props(ui.fgText)}>{avg}%</strong> : null}
                            <span>{u.due30d} due</span>
                          </span>
                        </div>
                        <div {...stylex.props(s.courseName)}>{u.shortName || u.title || u.code}</div>
                        <div {...stylex.props(s.courseFoot)}>
                          {u.nextDue && nextSt ? (
                            <>
                              <StatusRing status={nextSt} size={12} />
                              <span {...stylex.props(ui.truncate)} style={{ flex: 1 }}>
                                {u.nextDue.title}
                              </span>
                              <span {...stylex.props(s.rowDue, nextSt === "overdue" && s.rowDueLate)}>
                                {compactDueLabel(u.nextDue.dueAt, zone, nowMs, todayKey, tomorrowKey)}
                              </span>
                            </>
                          ) : (
                            <>
                              <StatusRing status="done" size={12} />
                              <span>Nothing due soon</span>
                            </>
                          )}
                        </div>
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        );
      }

      case "changes": {
        const list = data.overview.recentChanges.slice(0, 6);
        return (
          <>
            <div {...stylex.props(s.wHead)}>
              <h2 {...stylex.props(s.wTitle)}>Inbox</h2>
              <SegmentedControl
                layoutKey="ov-inbox"
                value={inboxTab}
                onChange={setInboxTab}
                ariaLabel="Inbox feed"
                options={[
                  { value: "updates", label: "Updates" },
                  { value: "briefs", label: "Briefs", count: unreadBriefs.length || undefined },
                ]}
              />
            </div>

            <div {...stylex.props(s.wBody, editing && s.wBodyDim)}>
              {inboxTab === "updates" ? (
                list.length === 0 ? (
                  <div {...stylex.props(ui.empty)}>No recent updates.</div>
                ) : (
                  <ul {...stylex.props(s.listPad)}>
                    {list.map((ch) => {
                      const target = internalHref(ch.href);
                      const inner = (
                        <>
                          <EventGlyph type={ch.type} size={14} />
                          <span {...stylex.props(s.rowTitle)}>{ch.title}</span>
                          {ch.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{ch.course}</span> : null}
                          <span {...stylex.props(s.rowDue, s.rowDueFaint)}>{shortAgo(ch.createdAt, nowMs)}</span>
                        </>
                      );
                      return (
                        <li key={ch.seq} {...stylex.props(s.row)}>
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
                )
              ) : unreadBriefs.length === 0 ? (
                <div {...stylex.props(ui.empty)}>
                  <CheckCircle2 size={18} strokeWidth={1.6} style={{ opacity: 0.45 }} />
                  <span>All briefs read.</span>
                </div>
              ) : (
                <ul {...stylex.props(s.listPad)}>
                  {unreadBriefs.slice(0, 5).map((b) => (
                    <li key={b.id} {...stylex.props(s.row)}>
                      <Link href="/panel/briefs/" {...stylex.props(s.rowLink)}>
                        <EventGlyph type="brief" size={14} />
                        <span {...stylex.props(s.rowTitle)}>{b.title}</span>
                        <span {...stylex.props(s.rowDue, s.rowDueFaint)}>{shortAgo(b.createdAt, nowMs)}</span>
                      </Link>
                      <button
                        type="button"
                        onClick={() => markBriefRead(b.id)}
                        title="Mark read"
                        aria-label={`Mark ${b.title} read`}
                        {...stylex.props(ui.btn, ui.btnGhost, ui.btnIcon)}
                      >
                        <Check size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <div {...stylex.props(s.wFoot)}>
                <Link href={inboxTab === "updates" ? "/panel/changes/" : "/panel/briefs/"} {...stylex.props(s.wFootLink)}>
                  <span>{inboxTab === "updates" ? "All changes" : "All briefs"}</span>
                  <ArrowUpRight size={12} />
                </Link>
                <span {...stylex.props(s.kbdGroup)}>
                  <kbd {...stylex.props(ui.kbd)}>G</kbd>
                  <kbd {...stylex.props(ui.kbd)}>{inboxTab === "updates" ? "C" : "B"}</kbd>
                </span>
              </div>
            </div>
          </>
        );
      }

      case "briefs": {
        return (
          <>
            <div {...stylex.props(s.wHead)}>
              <div {...stylex.props(s.wTitleRow)}>
                <h2 {...stylex.props(s.wTitle)}>Briefs</h2>
                {unreadBriefs.length > 0 ? <span {...stylex.props(s.wMeta)}>{unreadBriefs.length}</span> : null}
              </div>
              <Link href="/panel/briefs/" {...stylex.props(ui.moreLink)}>
                <span>All</span>
                <ArrowUpRight size={12} />
              </Link>
            </div>
            <div {...stylex.props(s.wBody, editing && s.wBodyDim)}>
              {unreadBriefs.length === 0 ? (
                <div {...stylex.props(ui.empty)}>All caught up.</div>
              ) : (
                <ul {...stylex.props(s.listPad)}>
                  {unreadBriefs.slice(0, 5).map((b) => (
                    <li key={b.id} {...stylex.props(s.row)}>
                      <Link href="/panel/briefs/" {...stylex.props(s.rowLink)}>
                        <EventGlyph type="brief" size={14} />
                        <span {...stylex.props(s.rowTitle)}>{b.title}</span>
                        <span {...stylex.props(s.rowDue, s.rowDueFaint)}>{shortAgo(b.createdAt, nowMs)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        );
      }

      case "grades": {
        const marked = data.grades
          .filter((g) => g.grade)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.order - a.order)
          .slice(0, 5);
        return (
          <>
            <div {...stylex.props(s.wHead)}>
              <h2 {...stylex.props(s.wTitle)}>Recent grades</h2>
              <Link href="/panel/grades/" {...stylex.props(ui.moreLink)}>
                <span>All</span>
                <ArrowUpRight size={12} />
              </Link>
            </div>
            <div {...stylex.props(s.wBody, editing && s.wBodyDim)}>
              {marked.length === 0 ? (
                <div {...stylex.props(ui.empty)}>No grades yet.</div>
              ) : (
                <ul {...stylex.props(s.listPad)}>
                  {marked.map((g) => (
                    <li key={`${g.course}-${g.itemId}`} {...stylex.props(s.row)}>
                      <EventGlyph type="grade.changed" size={14} />
                      <span {...stylex.props(s.rowTitle)}>{g.title}</span>
                      {g.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{g.course}</span> : null}
                      <strong {...stylex.props(s.rowDue, ui.fgText)}>{g.percent !== null ? `${g.percent}%` : g.grade}</strong>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        );
      }

      case "agents": {
        const weekCalls = data.activity.stats.daily7d.reduce((sum, d) => sum + d.calls, 0);
        return (
          <>
            <div {...stylex.props(s.wHead)}>
              <div {...stylex.props(s.wTitleRow)}>
                <h2 {...stylex.props(s.wTitle)}>Agent activity</h2>
                <span {...stylex.props(s.wMeta)}>{weekCalls} in 7d</span>
              </div>
              <Link href="/panel/activity/" {...stylex.props(ui.moreLink)}>
                <span>Log</span>
                <ArrowUpRight size={12} />
              </Link>
            </div>
            <div {...stylex.props(s.wBody, editing && s.wBodyDim)} style={{ padding: 14 }}>
              <ActivityChart days={data.activity.stats.daily7d} compact />
            </div>
          </>
        );
      }

      case "profile": {
        const user = data.memory.stores.find((st) => st.target === "user");
        return (
          <>
            <div {...stylex.props(s.wHead)}>
              <h2 {...stylex.props(s.wTitle)}>Memory profile</h2>
              <Link href="/panel/memory/" {...stylex.props(ui.moreLink)}>
                <span>Edit</span>
                <ArrowUpRight size={12} />
              </Link>
            </div>
            <div {...stylex.props(s.wBody, editing && s.wBodyDim)}>
              {!user || user.items.length === 0 ? (
                <div {...stylex.props(ui.empty)}>Nothing saved yet.</div>
              ) : (
                <ul {...stylex.props(s.listPad)}>
                  {user.items.slice(0, 4).map((it) => (
                    <li key={it.id} {...stylex.props(s.row)}>
                      <span {...stylex.props(s.rowTitle)}>{it.text}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        );
      }

      case "calls": {
        const list = data.overview.recentActivity.slice(0, 5);
        return (
          <>
            <div {...stylex.props(s.wHead)}>
              <h2 {...stylex.props(s.wTitle)}>Recent calls</h2>
              <Link href="/panel/activity/" {...stylex.props(ui.moreLink)}>
                <span>All</span>
                <ArrowUpRight size={12} />
              </Link>
            </div>
            <div {...stylex.props(s.wBody, editing && s.wBodyDim)}>
              {list.length === 0 ? (
                <div {...stylex.props(ui.empty)}>No agent calls yet.</div>
              ) : (
                <ul {...stylex.props(s.listPad)}>
                  {list.map((act) => (
                    <li key={act.id} {...stylex.props(s.row)}>
                      <ClientBadge actorId={act.actorId} size="sm" />
                      <span {...stylex.props(s.rowTitle)}>{act.name}</span>
                      <span {...stylex.props(s.rowDue, s.rowDueFaint)}>{shortAgo(act.at, nowMs)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        );
      }
    }
  };

  const topAsk = data.overview.asks[0];

  return (
    <PageFrame
      title="Overview"
      subtitle={subtitleSummary}
      wide
      actions={
        <>
          {topAsk ? <AskChip line={topAsk} /> : null}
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
        </>
      }
    >
      <div {...stylex.props(s.board)} data-board data-editing={editing ? "1" : undefined}>
        {slots.map((slot, index) => {
          const title = data.overview.widgetsMeta[slot.id] ?? slot.id;
          const spanStyle = slot.size === "l" ? s.spanL : slot.size === "m" ? s.spanM : s.spanS;
          return (
            <motion.section
              key={slot.id}
              layout
              transition={SPRING_GENTLE}
              data-widget={slot.id}
              data-size={slot.size}
              {...stylex.props(s.widget, spanStyle, editing && s.widgetEditing)}
            >
              {editing ? (
                <div {...stylex.props(s.editStrip)}>
                  <GripVertical size={13} style={{ opacity: 0.4 }} />
                  <div {...stylex.props(s.sizeGroup)} role="group" aria-label="Widget width">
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

              {renderWidget(slot)}
            </motion.section>
          );
        })}
      </div>

      {editing && hiddenIds.length > 0 ? (
        <div {...stylex.props(s.tray)}>
          <span {...stylex.props(ui.muted, ui.small)} style={{ marginRight: 4 }}>
            Add widget
          </span>
          {hiddenIds.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => setDraft((cur) => [...(cur ?? []), { id, size: id === "units" || id === "due" ? "m" : "s" }])}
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
    </PageFrame>
  );
}
