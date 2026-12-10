"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { motion } from "motion/react";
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
import { SegmentedControl } from "@/components/SegmentedControl";
import { PageFrame } from "@/components/Shell";
import { UnitsList } from "@/components/overview/UnitsList";
import { PlanBoard } from "@/components/overview/PlanBoard";
import { EventGlyph, StatusRing, dueStatus } from "@/components/StatusIcon";
import { dayKey, formatIn, internalHref, relativeTime, shortAgo } from "@/lib/date";
import { SPRING_GENTLE } from "@/lib/motion";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fx, radii } from "@/styles/tokens.stylex";
import { widget as w } from "@/styles/widget";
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
    gap: 14,
    alignItems: "stretch",
  },
  // Each widget is its own pane of glass, so its edge says where it starts and stops.
  widget: {
    position: "relative",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    paddingTop: 14,
    paddingBottom: 12,
    paddingLeft: {
      default: 20,
      [MOBILE]: 14,
    },
    paddingRight: {
      default: 20,
      [MOBILE]: 14,
    },
  },
  widgetEditing: {
    paddingTop: 0,
    paddingLeft: 0,
    paddingRight: 0,
    paddingBottom: 0,
    overflow: "hidden",
  },
  widgetEditingBody: {
    paddingTop: 12,
    paddingBottom: 12,
    paddingLeft: 20,
    paddingRight: 20,
    maxHeight: 190,
    overflow: "hidden",
    maskImage: "linear-gradient(to bottom, black 55%, transparent)",
  },
  // While another widget is dragged over this one, it lights up as the place the drop lands.
  widgetTarget: {
    outlineWidth: 2,
    outlineStyle: "solid",
    outlineColor: colors.brand,
    outlineOffset: 3,
  },
  widgetLifted: {
    opacity: 0.35,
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
  wBody: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  wBodyDim: {
    opacity: 0.5,
    pointerEvents: "none",
    userSelect: "none",
  },

  // Widget 1: Interactive 7-day calendar strip
  calStrip: {
    display: "grid",
    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
    gap: 4,
    paddingTop: 10,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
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
    color: colors.fg,
    fontWeight: 600,
  },
  calDayActive: {
    backgroundColor: colors.control,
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
  // Rows keep 8px of hover room; the list steps out by as much so text lines up with the heading.
  listPad: {
    paddingTop: 4,
    paddingBottom: 6,
    paddingLeft: 0,
    paddingRight: 0,
    marginLeft: -8,
    marginRight: -8,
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
      ":hover": colors.control,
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
    backgroundColor: colors.surface2,
  },
  cycleMetaRow: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 8,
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
    gap: 2,
    padding: 6,
  },
  courseCard: {
    display: "flex",
    flexDirection: "column",
    padding: 10,
    borderRadius: radii.md,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.surface2,
    },
    transitionProperty: "background-color",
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
    marginTop: 8,
    display: "flex",
    alignItems: "center",
    gap: 7,
    fontSize: 12,
    color: colors.muted,
    minWidth: 0,
  },

  // Customize: every pane grows a bar that is its handle, its width and its way out.
  editBar: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 8,
    paddingRight: 10,
    backgroundColor: colors.control,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  handle: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    height: 28,
    paddingLeft: 6,
    paddingRight: 10,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.controlHover,
    },
    color: colors.fg,
    fontSize: 13,
    fontWeight: 600,
    cursor: {
      default: "grab",
      ":active": "grabbing",
    },
    touchAction: "none",
    userSelect: "none",
  },
  handleGrip: {
    color: colors.muted,
  },
  editTools: {
    marginLeft: "auto",
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
  },
  sizeGroup: {
    display: "inline-flex",
    gap: 1,
    padding: 2,
    borderRadius: radii.sm,
    backgroundColor: colors.control,
  },
  sizeBtn: {
    height: 24,
    paddingLeft: 9,
    paddingRight: 9,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: "transparent",
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    fontSize: 12,
    fontWeight: 500,
    cursor: "pointer",
  },
  sizeBtnActive: {
    backgroundColor: colors.segActive,
    boxShadow: colors.shadowCard,
    color: colors.fg,
  },
  editHint: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
    marginBottom: 14,
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 16,
    paddingRight: 10,
    borderRadius: radii.lg,
    backgroundColor: colors.brandSoft,
    color: colors.fg,
    fontSize: 13,
  },
  editHintActions: {
    marginLeft: "auto",
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
  },
  tray: {
    marginTop: 14,
    paddingTop: 14,
    paddingBottom: 14,
    paddingLeft: 20,
    paddingRight: 20,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  trayLabel: {
    marginRight: 6,
    fontSize: 13,
    fontWeight: 600,
    color: colors.fg,
  },
  dragChip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 8,
    height: 40,
    paddingLeft: 12,
    paddingRight: 16,
    borderRadius: radii.lg,
    backgroundColor: colors.float,
    backdropFilter: fx.blurFloat,
    boxShadow: colors.shadowFloat,
    color: colors.fg,
    fontSize: 13.5,
    fontWeight: 600,
    cursor: "grabbing",
  },
  subLink: {
    color: "inherit",
    textDecorationLine: "underline",
    textDecorationColor: colors.border,
    textUnderlineOffset: 3,
    textDecorationThickness: 1,
    transitionProperty: "color, text-decoration-color",
    transitionDuration: "120ms",
    ":hover": {
      color: colors.fg,
      textDecorationColor: colors.fg,
    },
  },
  subLinkDanger: {
    color: colors.dangerText,
    fontWeight: 550,
    textDecorationColor: colors.dangerSoft,
  },
  spin: {
    animationName: "spin",
    animationDuration: "800ms",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
});

const ALL_WIDGET_IDS: WidgetId[] = ["due", "plan", "units", "changes", "briefs", "grades", "agents", "profile", "calls"];
const SIZES: WidgetSize[] = ["s", "m", "l"];
const SIZE_LABEL: Record<WidgetSize, string> = { s: "Narrow", m: "Wide", l: "Full" };

/** One pane on the board. In Customize it is both the thing you drag and a place to drop. */
function BoardWidget({
  slot,
  title,
  editing,
  dragging,
  bar,
  children,
}: {
  slot: BoardSlot;
  title: string;
  editing: boolean;
  dragging: boolean;
  bar: (handle: React.ReactNode) => React.ReactNode;
  children: React.ReactNode;
}) {
  const drag = useDraggable({ id: slot.id, disabled: !editing });
  const drop = useDroppable({ id: slot.id, disabled: !editing });
  const spanStyle = slot.size === "l" ? s.spanL : slot.size === "m" ? s.spanM : s.spanS;
  const setRef = (node: HTMLElement | null) => {
    drag.setNodeRef(node);
    drop.setNodeRef(node);
  };
  return (
    <motion.section
      ref={setRef}
      layout
      transition={SPRING_GENTLE}
      data-widget={slot.id}
      data-size={slot.size}
      aria-label={title}
      {...stylex.props(
        ui.pane,
        s.widget,
        spanStyle,
        editing && s.widgetEditing,
        editing && dragging && drop.isOver && !drag.isDragging && s.widgetTarget,
        drag.isDragging && s.widgetLifted,
      )}
    >
      {editing
        ? bar(
            <button
              type="button"
              data-drag-handle
              aria-label={`Drag to move ${title}`}
              title="Drag to move"
              {...drag.listeners}
              {...drag.attributes}
              {...stylex.props(s.handle)}
            >
              <GripVertical size={14} strokeWidth={1.8} {...stylex.props(s.handleGrip)} />
              <span>{title}</span>
            </button>,
          )
        : null}
      {editing ? (
        <div aria-hidden="true" inert {...stylex.props(s.widgetEditingBody, s.wBodyDim)}>
          {children}
        </div>
      ) : (
        children
      )}
    </motion.section>
  );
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
  const { data, syncing, syncNow, markBriefRead, saveBoardLayout, resetBoardLayout } = usePanel();
  const [editing, setEditing] = useState(false);
  const [dragId, setDragId] = useState<WidgetId | null>(null);
  // A short pull starts a drag, so a click on the handle is still a click; a touch waits a beat
  // so the page can still scroll under the finger.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 160, tolerance: 6 } }),
  );
  const [draft, setDraft] = useState<BoardSlot[] | null>(null);
  const [savingBoard, setSavingBoard] = useState(false);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [inboxTab, setInboxTab] = useState<"updates" | "briefs">("updates");

  const slots = editing && draft ? draft : data?.overview.boardLayout ?? [];

  const hiddenIds = useMemo(() => {
    const shown = new Set(slots.map((x) => x.id));
    return ALL_WIDGET_IDS.filter((id) => !shown.has(id));
  }, [slots]);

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

  // The page's one-line answer to "anything I should worry about?". The overdue count is the
  // way to the overdue items, so it is a link.
  const today = formatIn(data.meta.now, zone, { weekday: "long", day: "numeric", month: "long" });
  const subtitleSummary = (
    <>
      {today}
      {" · "}
      {overdue.length > 0 ? (
        <>
          <Link href="/panel/due/" {...stylex.props(s.subLink, s.subLinkDanger)}>
            {overdue.length} overdue
          </Link>
          {" · "}
        </>
      ) : null}
      {ahead.length > 0 ? (
        <Link href="/panel/due/" {...stylex.props(s.subLink)}>
          {ahead.length} due in the next 14 days
        </Link>
      ) : overdue.length === 0 ? (
        "nothing due in the next 14 days"
      ) : null}
    </>
  );

  const onDragStart = (e: DragStartEvent) => setDragId(e.active.id as WidgetId);
  const onDragEnd = (e: DragEndEvent) => {
    setDragId(null);
    const from = e.active.id;
    const to = e.over?.id;
    if (!to || from === to) return;
    setDraft((cur) => {
      if (!cur) return cur;
      const a = cur.findIndex((x) => x.id === from);
      const b = cur.findIndex((x) => x.id === to);
      if (a < 0 || b < 0) return cur;
      const copy = [...cur];
      const [moved] = copy.splice(a, 1);
      copy.splice(b, 0, moved);
      return copy;
    });
  };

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
            <div {...stylex.props(w.head)}>
              <div {...stylex.props(w.titleRow)}>
                <h2 {...stylex.props(w.title)}>{data.overview.widgetsMeta.due}</h2>
                <span {...stylex.props(w.meta)}>{selectedDay ? `${visibleItems.length} on this day` : `${allDue.length} in 14 days`}</span>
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

            <div {...stylex.props(s.wBody)}>
              <div {...stylex.props(s.calStrip)} role="group" aria-label="Next 7 days">
                {sevenDays.map((d) => {
                  const active = selectedDay === d.key;
                  return (
                    <button
                      key={d.key}
                      type="button"
                      aria-pressed={active}
                      title={`${d.count === 0 ? "Nothing due" : `${d.count} due`}${d.hasOverdueHere ? ", one overdue" : ""}. ${active ? "Show all days" : "Show only this day"}`}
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

      case "plan":
        return <PlanBoard plan={thisWeekPlan} editing={false} />;

      case "units":
        return <UnitsList data={data} editing={false} />;

      case "changes": {
        const list = data.overview.recentChanges.slice(0, 6);
        return (
          <>
            <div {...stylex.props(w.head)}>
              <h2 {...stylex.props(w.title)}>{data.overview.widgetsMeta.changes}</h2>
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

            <div {...stylex.props(s.wBody)}>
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
            </div>
          </>
        );
      }

      case "briefs": {
        return (
          <>
            <div {...stylex.props(w.head)}>
              <div {...stylex.props(w.titleRow)}>
                <h2 {...stylex.props(w.title)}>{data.overview.widgetsMeta.briefs}</h2>
                {unreadBriefs.length > 0 ? <span {...stylex.props(w.meta)}>{unreadBriefs.length}</span> : null}
              </div>
              <Link href="/panel/briefs/" {...stylex.props(ui.moreLink)}>
                <span>All</span>
                <ArrowUpRight size={12} />
              </Link>
            </div>
            <div {...stylex.props(s.wBody)}>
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
            <div {...stylex.props(w.head)}>
              <h2 {...stylex.props(w.title)}>{data.overview.widgetsMeta.grades}</h2>
              <Link href="/panel/grades/" {...stylex.props(ui.moreLink)}>
                <span>All</span>
                <ArrowUpRight size={12} />
              </Link>
            </div>
            <div {...stylex.props(s.wBody)}>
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
            <div {...stylex.props(w.head)}>
              <div {...stylex.props(w.titleRow)}>
                <h2 {...stylex.props(w.title)}>{data.overview.widgetsMeta.agents}</h2>
                <span {...stylex.props(w.meta)}>{weekCalls} in 7d</span>
              </div>
              <Link href="/panel/activity/" {...stylex.props(ui.moreLink)}>
                <span>Log</span>
                <ArrowUpRight size={12} />
              </Link>
            </div>
            <div {...stylex.props(s.wBody)} style={{ padding: 14 }}>
              <ActivityChart days={data.activity.stats.daily7d} compact />
            </div>
          </>
        );
      }

      case "profile": {
        const user = data.memory.stores.find((st) => st.target === "user");
        return (
          <>
            <div {...stylex.props(w.head)}>
              <h2 {...stylex.props(w.title)}>{data.overview.widgetsMeta.profile}</h2>
              <Link href="/panel/memory/" {...stylex.props(ui.moreLink)}>
                <span>Edit</span>
                <ArrowUpRight size={12} />
              </Link>
            </div>
            <div {...stylex.props(s.wBody)}>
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
            <div {...stylex.props(w.head)}>
              <h2 {...stylex.props(w.title)}>{data.overview.widgetsMeta.calls}</h2>
              <Link href="/panel/activity/" {...stylex.props(ui.moreLink)}>
                <span>All</span>
                <ArrowUpRight size={12} />
              </Link>
            </div>
            <div {...stylex.props(s.wBody)}>
              {list.length === 0 ? (
                <div {...stylex.props(ui.empty)}>No agent calls yet.</div>
              ) : (
                <ul {...stylex.props(s.listPad)}>
                  {list.map((act) => (
                    <li key={act.id} {...stylex.props(s.row)}>
                      <ClientBadge actorId={act.actorId} name={act.actorName} size="sm" />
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
  const move = (index: number, by: -1 | 1) =>
    setDraft((cur) => {
      const j = index + by;
      if (!cur || j < 0 || j >= cur.length) return cur;
      const copy = [...cur];
      [copy[index], copy[j]] = [copy[j], copy[index]];
      return copy;
    });

  return (
    <PageFrame
      title="Overview"
      subtitle={subtitleSummary}
      wide
      bare
      actions={
        editing ? null : (
          <>
            {topAsk ? <AskChip line={topAsk} /> : null}
            <button type="button" onClick={syncNow} disabled={syncing} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
              <RefreshCw size={13} strokeWidth={1.7} {...stylex.props(syncing && s.spin)} />
              <span>{syncing ? "Syncing…" : "Sync now"}</span>
            </button>
            <button type="button" data-board-edit onClick={startEdit} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
              <SlidersHorizontal size={13} strokeWidth={1.7} />
              <span>Customize</span>
            </button>
          </>
        )
      }
    >
      {editing ? (
        <div role="status" {...stylex.props(s.editHint)}>
          <SlidersHorizontal size={14} strokeWidth={1.7} />
          <span>Drag a widget by its name to move it. Choose how wide it is, or hide it.</span>
          <div {...stylex.props(s.editHintActions)}>
            <button type="button" onClick={resetEdit} disabled={savingBoard} title="Back to the layout unicorn starts with" {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
              <RotateCcw size={12.5} />
              <span>Reset</span>
            </button>
            <button type="button" data-board-cancel onClick={cancelEdit} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
              Cancel
            </button>
            <button type="button" data-board-save onClick={commitEdit} disabled={savingBoard} {...stylex.props(ui.btn, ui.btnSm)}>
              <Check size={12.5} />
              <span>{savingBoard ? "Saving…" : "Save layout"}</span>
            </button>
          </div>
        </div>
      ) : null}

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragId(null)}>
        <div {...stylex.props(s.board)} data-board data-editing={editing ? "1" : undefined}>
          {slots.map((slot, index) => {
            const title = data.overview.widgetsMeta[slot.id] ?? slot.id;
            return (
              <BoardWidget
                key={slot.id}
                slot={slot}
                title={title}
                editing={editing}
                dragging={dragId !== null}
                bar={(handle) => (
                  <div {...stylex.props(s.editBar)}>
                    {handle}
                    <div {...stylex.props(s.editTools)}>
                      <div {...stylex.props(s.sizeGroup)} role="group" aria-label={`Width of ${title}`}>
                        {SIZES.map((sz) => (
                          <button
                            key={sz}
                            type="button"
                            data-size={sz}
                            aria-pressed={slot.size === sz}
                            onClick={() => setDraft((cur) => (cur ? cur.map((x) => (x.id === slot.id ? { ...x, size: sz } : x)) : cur))}
                            {...stylex.props(s.sizeBtn, slot.size === sz && s.sizeBtnActive)}
                          >
                            {SIZE_LABEL[sz]}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        disabled={index === 0}
                        aria-label={`Move ${title} earlier`}
                        title="Move earlier"
                        onClick={() => move(index, -1)}
                        {...stylex.props(ui.btn, ui.btnGhost, ui.btnIcon)}
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        disabled={index === slots.length - 1}
                        aria-label={`Move ${title} later`}
                        title="Move later"
                        onClick={() => move(index, 1)}
                        {...stylex.props(ui.btn, ui.btnGhost, ui.btnIcon)}
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Hide ${title}`}
                        onClick={() => setDraft((cur) => (cur ? cur.filter((x) => x.id !== slot.id) : cur))}
                        {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
                      >
                        <EyeOff size={12.5} />
                        <span>Hide</span>
                      </button>
                    </div>
                  </div>
                )}
              >
                {renderWidget(slot)}
              </BoardWidget>
            );
          })}
        </div>
        <DragOverlay dropAnimation={null}>
          {dragId ? (
            <div {...stylex.props(s.dragChip)}>
              <GripVertical size={14} strokeWidth={1.8} />
              <span>{data.overview.widgetsMeta[dragId] ?? dragId}</span>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      {editing ? (
        <div {...stylex.props(ui.pane, s.tray)}>
          <span {...stylex.props(s.trayLabel)}>Hidden widgets</span>
          {hiddenIds.length === 0 ? (
            <span {...stylex.props(ui.muted, ui.small)}>None. Every widget is on your Overview.</span>
          ) : (
            hiddenIds.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setDraft((cur) => [...(cur ?? []), { id, size: id === "units" || id === "due" ? "m" : "s" }])}
                {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
              >
                <Plus size={12.5} />
                <span>Add {data.overview.widgetsMeta[id] ?? id}</span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </PageFrame>
  );
}
