"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  CheckCircle2,
  EyeOff,
  GripVertical,
  Plus,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import { AskChip } from "@/components/AskChip";
import { ClientBadge } from "@/components/ClientLogo";
import { SegmentedControl } from "@/components/SegmentedControl";
import { PageFrame } from "@/components/Shell";
import { termDates, termWeek } from "@/lib/term-week";
import { FitSwitch, WidgetFit, type Fit } from "@/lib/widget-fit";
import { EventGlyph, StatusRing, dueStatus } from "@/components/StatusIcon";
import { dayKey, formatIn, internalHref, relativeTime, shortAgo } from "@/lib/date";
import { usePointerDrag, zoneAt, type DragLift, type DragPoint } from "@/lib/pointer-drag";
import { usePanelActions, usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii, text, leading, tracking } from "@/styles/tokens.stylex";
import { widget as w } from "@/styles/widget";
import type { BoardSlot, SerializedItem, WidgetId, WidgetSize, WidgetState } from "@/types";

// Code-split optional / heavy Overview widgets so only widgets present in boardLayout load!
const Onboarding = dynamic(() => import("@/components/Onboarding").then((m) => m.Onboarding), { ssr: false });
const ActivityChart = dynamic(() => import("@/components/ActivityChart").then((m) => m.ActivityChart));
const UnitsList = dynamic(() => import("@/components/overview/UnitsList").then((m) => m.UnitsList));
const PlanBoard = dynamic(() => import("@/components/overview/PlanBoard").then((m) => m.PlanBoard));
const ClassesWidget = dynamic(() => import("@/components/overview/ClassesWidget").then((m) => m.ClassesWidget));
const FocusWidget = dynamic(() => import("@/components/overview/FocusWidget").then((m) => m.FocusWidget));
const ClockWidget = dynamic(() => import("@/components/overview/ClockWidget").then((m) => m.ClockWidget));
const CalendarWidget = dynamic(() => import("@/components/overview/SmallWidgets").then((m) => m.CalendarWidget));
const NotesWidget = dynamic(() => import("@/components/overview/NotesWidget").then((m) => m.NotesWidget));
const WeekWidget = dynamic(() => import("@/components/overview/TermWidget").then((m) => m.WeekWidget));

const TABLET = "@media (max-width: 1060px)";
// Due soon list heights: six 38px rows or five 48px stacked ones, with the list padding.
const DUE_LIST_H = 238;
const DUE_LIST_STACKED_H = 250;
const DUE_WEEK_H = 260;
const MOBILE = "@media (max-width: 680px)";

const s = stylex.create({
  board: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(12, minmax(0, 1fr))",
      [TABLET]: "minmax(0, 1fr)",
    },
    gap: 12,
    alignItems: "stretch",
  },
  // Each widget is a frame: a grey tray with its title on it and a white inset for the content.
  widget: {
    position: "relative",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    padding: 6,
  },
  widgetEditing: {
    overflow: "hidden",
  },
  widgetEditingBody: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    userSelect: "none",
  },
  // While another widget is dragged over this one, it lights up as the place the drop lands.
  widgetTarget: {
    outlineWidth: 2,
    outlineStyle: "solid",
    outlineColor: colors.brand,
    outlineOffset: 2,
  },
  widgetLifted: {
    opacity: 0.35,
  },
  spanXS: {
    gridColumn: {
      default: "span 4",
      [TABLET]: "span 1",
    },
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
    fontSize: text.caption,
    fontWeight: 500,
    color: colors.muted,
    lineHeight: 1,
  },
  calNum: {
    fontSize: text.small,
    fontWeight: 600,
    color: colors.fg,
    fontVariantNumeric: "tabular-nums",
    lineHeight: leading.small,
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
    fontSize: text.body,
    lineHeight: leading.body,
    fontWeight: 400,
    letterSpacing: "-0.006em",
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
    fontSize: text.small,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  rowDueLate: {
    color: colors.dangerText,
    fontWeight: 500,
  },
  rowDueFaint: {
    color: colors.faint,
  },
  // Compact rows: the title on its own line, its unit and date under it.
  rowText: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
  },
  rowSub: {
    fontSize: text.caption,
    lineHeight: leading.caption,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  rowStacked: {
    alignItems: "flex-start",
  },
  // Long one-line facts wrap to two lines instead of cutting off mid-word.
  rowClamp: {
    whiteSpace: "normal",
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
  },
  listCols: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    columnGap: 16,
  },
  // Full width: the next seven days side by side, each with what is due on it.
  // Due soon keeps one height whatever day is picked, so the widgets beside it never jump: the
  // list holds six rows (five stacked ones when compact) and scrolls past that.
  dueScroll: {
    height: DUE_LIST_H,
    overflowY: "auto",
    overscrollBehavior: "contain",
    scrollbarWidth: "thin",
  },
  dueScrollStacked: {
    height: DUE_LIST_STACKED_H,
  },
  weekBoard: {
    display: "grid",
    height: DUE_WEEK_H,
    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
    gap: 0,
    marginLeft: -14,
    marginRight: -14,
    marginTop: -4,
    marginBottom: -6,
    flex: 1,
  },
  weekCol: {
    overflowY: "auto",
    scrollbarWidth: "none",
    display: "flex",
    flexDirection: "column",
    gap: 4,
    minWidth: 0,
    minHeight: 0,
    paddingTop: 12,
    paddingBottom: 12,
    paddingLeft: 8,
    paddingRight: 8,
    borderLeftWidth: 1,
    borderLeftStyle: "solid",
    borderLeftColor: { default: colors.separator, ":first-child": "transparent" },
  },
  weekColToday: {
    backgroundColor: colors.surface2,
  },
  weekColHead: {
    display: "flex",
    alignItems: "baseline",
    gap: 6,
    paddingLeft: 4,
    paddingBottom: 6,
  },
  weekColDow: {
    fontSize: text.caption,
    color: colors.muted,
  },
  weekColNum: {
    fontSize: text.title,
    fontWeight: 600,
    letterSpacing: tracking.title,
    color: colors.fg,
    fontVariantNumeric: "tabular-nums",
  },
  weekItem: {
    display: "flex",
    alignItems: "flex-start",
    gap: 6,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 6,
    paddingRight: 6,
    borderRadius: radii.sm,
    color: colors.fg,
    textDecoration: "none",
    backgroundColor: { default: "transparent", ":hover": colors.control },
  },
  weekItemText: {
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: 1,
  },
  weekItemTitle: {
    fontSize: text.small,
    lineHeight: leading.small,
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  // Full width "What changed": a column per unit.
  groupBoard: {
    display: "grid",
    gap: 16,
  },
  groupCol: {
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
  },
  groupHead: {
    display: "flex",
    paddingTop: 4,
    paddingBottom: 2,
  },
  weekEmpty: {
    paddingLeft: 4,
    fontSize: text.caption,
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
    fontSize: text.caption,
    fontWeight: 600,
    color: colors.fg,
    fontVariantNumeric: "tabular-nums",
  },
  courseStats: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    fontSize: text.caption,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  courseName: {
    marginTop: 4,
    fontSize: text.small,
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
    fontSize: text.caption,
    color: colors.muted,
    minWidth: 0,
  },

  // Customize: every frame grows a bar that is its handle, its width and its way out.
  editBar: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
    paddingBottom: 6,
    marginBottom: 6,
    borderBottomWidth: 1,
    borderBottomStyle: "dashed",
    borderBottomColor: colors.border,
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
      default: colors.inset,
      ":hover": colors.inset,
    },
    boxShadow: colors.shadowCard,
    color: colors.fg,
    fontSize: text.small,
    fontWeight: 500,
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
    gap: 4,
    // The tools move to their own line as one group rather than breaking apart.
    flexWrap: "nowrap",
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
    fontSize: text.caption,
    fontWeight: 500,
    cursor: "pointer",
  },
  sizeBtnActive: {
    backgroundColor: colors.segActive,
    boxShadow: colors.shadowCard,
    color: colors.fg,
  },
  // Customize is a rare act, so it waits under the board instead of competing in the header.
  boardFoot: {
    display: "flex",
    justifyContent: "center",
    marginTop: 16,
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
    backgroundColor: colors.control,
    color: colors.fg,
    fontSize: text.body,
  },
  editHintActions: {
    marginLeft: "auto",
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
  },
  tray: {
    marginTop: 12,
    paddingTop: 12,
    paddingBottom: 12,
    paddingLeft: 18,
    paddingRight: 12,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  trayLabel: {
    marginRight: 6,
    fontSize: text.body,
    fontWeight: 500,
    color: colors.fg,
  },
  dragGhost: {
    position: "fixed",
    left: 0,
    top: 0,
    zIndex: 80,
    pointerEvents: "none",
    willChange: "transform",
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
    boxShadow: colors.shadowFloat,
    color: colors.fg,
    fontSize: text.body,
    fontWeight: 500,
    cursor: "grabbing",
  },
  // The header's summary: the day (and the semester week), then a chip if something is overdue.
  summary: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: 10,
    rowGap: 6,
    marginTop: 4,
  },
  summaryDay: {
    fontSize: text.body,
    lineHeight: leading.body,
    fontWeight: 500,
    color: colors.fg2,
    fontVariantNumeric: "tabular-nums",
  },
  summaryWeek: {
    color: colors.muted,
    fontWeight: 400,
  },
  summaryRule: {
    width: 1,
    height: 14,
    backgroundColor: colors.border,
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    minHeight: 24,
    maxWidth: "100%",
    paddingTop: 2,
    paddingBottom: 2,
    paddingLeft: 9,
    paddingRight: 7,
    borderRadius: radii.pill,
    backgroundColor: { default: colors.control, ":hover": colors.controlHover },
    color: colors.fg2,
    fontSize: text.small,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    textDecoration: "none",
    whiteSpace: { default: "nowrap", [MOBILE]: "normal" },
    transitionProperty: "background-color, color",
    transitionDuration: "120ms",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
    outlineOffset: 2,
  },
  chipDanger: {
    backgroundColor: { default: colors.dangerSoft, ":hover": colors.dangerSoft },
    color: colors.dangerText,
  },
  chipDot: {
    width: 6,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.danger,
  },
  chipArrow: {
    opacity: 0.55,
  },
});

const ALL_WIDGET_IDS: WidgetId[] = ["clock", "week", "classes", "focus", "notes", "calendar", "due", "plan", "units", "changes", "briefs", "grades", "agents", "profile", "calls"];
const SIZES: WidgetSize[] = ["xs", "s", "m", "l"];
const SIZE_LABEL: Record<WidgetSize, string> = { xs: "Compact", s: "Narrow", m: "Wide", l: "Full" };
// The size a widget comes back at when it is added from Hidden widgets.
const ADD_SIZE: Partial<Record<WidgetId, WidgetSize>> = { clock: "xs", week: "xs", focus: "xs", classes: "m", notes: "s", calendar: "s", units: "m", due: "m" };
const NO_WIDGETS: WidgetState = {
  term: {
    start: null,
    source: null,
    weeks: 12,
    breaks: [],
    swotWeeks: 1,
    examWeeks: 3,
    set: { start: false, weeks: false, breaks: false, swotWeeks: false, examWeeks: false },
    name: null,
  },
};

interface BoardDrag {
  lift: (id: WidgetId, lift: DragLift) => void;
  move: (point: DragPoint) => void;
  drop: (point: DragPoint) => void;
  cancel: () => void;
}

/** One pane on the board. In Customize its name is the handle you drag, and the pane is a place to drop. */
function BoardWidget({
  slot,
  title,
  editing,
  lifted,
  target,
  drag,
  bar,
  children,
}: {
  slot: BoardSlot;
  title: string;
  editing: boolean;
  lifted: boolean;
  target: boolean;
  drag: BoardDrag;
  bar: (handle: React.ReactNode) => React.ReactNode;
  children: React.ReactNode;
}) {
  const handleRef = usePointerDrag<HTMLButtonElement>(
    { onLift: (l) => drag.lift(slot.id, l), onMove: drag.move, onDrop: drag.drop, onCancel: drag.cancel },
    // The handle is itself a button, so only the bar's other buttons are kept from starting a drag.
    { disabled: !editing, ignore: "[data-no-drag]", touchDelay: 160 },
  );
  const spanStyle = slot.size === "l" ? s.spanL : slot.size === "m" ? s.spanM : slot.size === "xs" ? s.spanXS : s.spanS;
  return (
    <section
      data-widget={slot.id}
      data-size={slot.size}
      data-board-slot={editing ? slot.id : undefined}
      aria-label={title}
      {...stylex.props(ui.frame, s.widget, spanStyle, editing && s.widgetEditing, target && s.widgetTarget, lifted && s.widgetLifted)}
    >
      {editing
        ? bar(
            <button
              ref={handleRef}
              type="button"
              data-drag-handle
              aria-label={`Drag to move ${title}`}
              title="Drag to move"
              {...stylex.props(s.handle)}
            >
              <GripVertical size={14} strokeWidth={1.8} {...stylex.props(s.handleGrip)} />
              <span>{title}</span>
            </button>,
          )
        : null}
      <WidgetFit initial={slot.size}>
        {editing ? (
          // The real widget, live at the size being tried; inert so a click lands on nothing.
          <div inert {...stylex.props(s.widgetEditingBody)}>
            {children}
          </div>
        ) : (
          children
        )}
      </WidgetFit>
    </section>
  );
}

function compactDueLabel(dueAt: string | null, zone: string, nowMs: number, todayKey: string, tomorrowKey: string): string {
  if (!dueAt) return "";
  const ms = Date.parse(dueAt);
  if (ms < nowMs) return `${relativeTime(dueAt, nowMs).replace(/ ago$/, "")} late`;
  // Within the hour the minutes are what matter; today and tomorrow need the time, not just the day.
  if (ms - nowMs < 3_600_000) return `in ${Math.max(1, Math.round((ms - nowMs) / 60_000))} min`;
  const dk = dayKey(dueAt, zone);
  const at = formatIn(dueAt, zone, { hour: "2-digit", minute: "2-digit", hour12: false });
  if (dk === todayKey) return `Today ${at}`;
  if (dk === tomorrowKey) return `Tomorrow ${at}`;
  return formatIn(dueAt, zone, { weekday: "short", day: "numeric" });
}

export default function OverviewPage() {
  const { data } = usePanelData();
  const { markBriefRead, saveBoardLayout, resetBoardLayout } = usePanelActions();
  const [editing, setEditing] = useState(false);
  const [dragId, setDragId] = useState<WidgetId | null>(null);
  const [overId, setOverId] = useState<WidgetId | null>(null);
  const overRef = useRef<WidgetId | null>(null);
  const chip = useRef<HTMLDivElement | null>(null);
  const chipAt = useRef<DragPoint>({ x: 0, y: 0 });
  const [draft, setDraft] = useState<BoardSlot[] | null>(null);
  const [savingBoard, setSavingBoard] = useState(false);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [inboxTab, setInboxTab] = useState<"updates" | "briefs">("updates");

  const slots = editing && draft ? draft : data?.overview.boardLayout ?? [];

  const hiddenIds = useMemo(() => {
    const shown = new Set(slots.map((x) => x.id));
    return ALL_WIDGET_IDS.filter((id) => !shown.has(id));
  }, [slots]);

  // Escape cancels Customize editing; warn before unloading with unsaved layout edits.
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !dragId) {
        e.preventDefault();
        setEditing(false);
        setDraft(null);
      }
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    document.addEventListener("keydown", onKey);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [editing, dragId]);

  const overviewComputed = useMemo(() => {
    if (!data) return null;
    const nowMs = Date.parse(data.meta.now);
    const zone = data.meta.timezone;
    const todayKey = dayKey(data.meta.now, zone);
    const tomorrowKey = dayKey(new Date(nowMs + 86_400_000).toISOString(), zone);
    const { overdue, ahead } = data.overview;
    const allDue = [...overdue, ...ahead];
    const thisWeekPlan = data.plans.items.find((p) => p.kind === "weekly" && p.subject === data.plans.currentWeek) ?? null;
    const unreadBriefs = data.briefs.filter((b) => !b.readAt);
    const widgets = data.overview.widgets ?? NO_WIDGETS;
    const profileCount = data.memory.stores.find((store) => store.target === "user")?.items.length ?? 0;

    // Single pass bucket by day key for both the 7-day strip and the full-width week board.
    const byDay = new Map<string, SerializedItem[]>();
    const overdueOpen: SerializedItem[] = [];
    for (const it of allDue) {
      if (!it.dueAt) continue;
      const dk = dayKey(it.dueAt, zone);
      const list = byDay.get(dk);
      if (list) list.push(it);
      else byDay.set(dk, [it]);
      if (Date.parse(it.dueAt) < nowMs && !it.handedIn && dk !== todayKey) {
        overdueOpen.push(it);
      }
    }

    const sevenDays = Array.from({ length: 7 }, (_, i) => {
      const iso = new Date(nowMs + i * 86_400_000).toISOString();
      const key = dayKey(iso, zone);
      const dayItems = byDay.get(key) ?? [];
      const weekItems = i === 0 && overdueOpen.length ? [...overdueOpen, ...dayItems] : dayItems;
      return {
        key,
        dow: formatIn(iso, zone, { weekday: "short" }).slice(0, 3),
        dom: formatIn(iso, zone, { day: "numeric" }),
        isToday: i === 0,
        count: dayItems.length,
        hasOverdueHere: i === 0 && overdue.length > 0,
        weekItems,
      };
    });

    const today = formatIn(data.meta.now, zone, { weekday: "long", day: "numeric", month: "long" });
    const dates = termDates(widgets.term);
    const at = dates ? termWeek(todayKey, dates) : null;
    let termNow: string | null = null;
    if (at && at.phase === "in") {
      const slot = at.slot;
      termNow = slot.kind === "teaching" ? `Week ${slot.week}` : slot.kind === "break" ? "Mid-semester break" : slot.kind === "swot" ? "SWOT vac" : "Exams";
    }
    return { nowMs, zone, todayKey, tomorrowKey, overdue, ahead, allDue, thisWeekPlan, unreadBriefs, widgets, profileCount, sevenDays, today, termNow };
  }, [data]);

  if (!data || !overviewComputed) return null;

  const { nowMs, zone, todayKey, tomorrowKey, overdue, ahead, allDue, thisWeekPlan, unreadBriefs, widgets, profileCount, sevenDays, today, termNow } = overviewComputed;
  const subtitleSummary = (
    <div {...stylex.props(s.summary)}>
      <span {...stylex.props(s.summaryDay)}>
        {today}
        {termNow ? <span {...stylex.props(s.summaryWeek)}> · {termNow}</span> : null}
      </span>
      {overdue.length > 0 ? (
        <>
          <span aria-hidden="true" {...stylex.props(s.summaryRule)} />
          <Link href="/panel/due/" {...stylex.props(s.chip, s.chipDanger)}>
            <span aria-hidden="true" {...stylex.props(s.chipDot)} />
            {overdue.length} overdue
            <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" {...stylex.props(s.chipArrow)} />
          </Link>
        </>
      ) : null}
    </div>
  );

  // A chip with the widget's name follows the pointer; the pane under it is outlined as the place it lands.
  const placeChip = (point: DragPoint) => {
    chipAt.current = point;
    if (chip.current) chip.current.style.transform = `translate3d(${point.x + 12}px, ${point.y + 12}px, 0)`;
  };
  const setOver = (id: WidgetId | null) => {
    overRef.current = id;
    setOverId(id);
  };
  const boardDrag: BoardDrag = {
    lift: (id, l) => {
      setDragId(id);
      setOver(null);
      placeChip(l);
    },
    move: (point) => {
      placeChip(point);
      const zone = zoneAt(point, "data-board-slot", chip.current) as WidgetId | null;
      if (zone !== overRef.current) setOver(zone);
    },
    drop: (point) => {
      const from = dragId;
      const to = (zoneAt(point, "data-board-slot", chip.current) as WidgetId | null) ?? overRef.current;
      setDragId(null);
      setOver(null);
      if (!from || !to || from === to) return;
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
    },
    cancel: () => {
      setDragId(null);
      setOver(null);
    },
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

  type Change = (typeof data.overview.recentChanges)[number];
  const changeLink = (ch: Change, style: ReturnType<typeof stylex.props>, inner: React.ReactNode) => {
    const target = internalHref(ch.href);
    if (target && ch.external)
      return (
        <a href={target} target="_blank" rel="noopener noreferrer" {...style}>
          {inner}
        </a>
      );
    if (target)
      return (
        <Link href={target} {...style}>
          {inner}
        </Link>
      );
    return <div {...style}>{inner}</div>;
  };
  const changeRow = (ch: Change, stacked: boolean, showCourse = true) => {
    const ago = shortAgo(ch.createdAt, nowMs);
    const inner = stacked ? (
      <>
        <span style={{ paddingTop: 3 }}>
          <EventGlyph type={ch.type} size={14} />
        </span>
        <span {...stylex.props(s.rowText)}>
          <span {...stylex.props(s.rowTitle)}>{ch.title}</span>
          <span {...stylex.props(s.rowSub)}>
            {showCourse && ch.course ? `${ch.course} · ` : ""}
            {ago}
          </span>
        </span>
      </>
    ) : (
      <>
        <EventGlyph type={ch.type} size={14} />
        <span {...stylex.props(s.rowTitle)}>{ch.title}</span>
        {showCourse && ch.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{ch.course}</span> : null}
        <span {...stylex.props(s.rowDue, s.rowDueFaint)}>{ago}</span>
      </>
    );
    return (
      <li key={ch.seq} {...stylex.props(s.row, stacked && s.rowStacked)}>
        {changeLink(ch, stylex.props(s.rowLink, stacked && s.rowStacked), inner)}
      </li>
    );
  };

  const renderGrades = (fit: Fit) => {
    const all = data.grades.filter((g) => g.grade).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.order - a.order);
    const marked = all.slice(0, 5);
    const mark = (g: (typeof all)[number]) => (g.percent !== null ? `${g.percent}%` : g.grade);
    // Full width: a column per unit, its average on top.
    const units: { course: string; items: typeof all; avg: number | null }[] = [];
    if (fit === "l") {
      for (const g of all) {
        const key = g.course || "Other";
        let u = units.find((x) => x.course === key);
        if (!u) {
          if (units.length >= 4) continue;
          u = { course: key, items: [], avg: null };
          units.push(u);
        }
        u.items.push(g);
      }
      for (const u of units) {
        const pcts = u.items.map((g) => g.percent).filter((p): p is number => p !== null);
        u.avg = pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null;
      }
    }
    return (
      <>
        <div {...stylex.props(w.head)}>
          <h2 {...stylex.props(w.title)}>{data.overview.widgetsMeta.grades}</h2>
          <Link href="/panel/grades/" {...stylex.props(ui.moreLink)}>
            <span>All</span>
            <ArrowUpRight size={12} />
          </Link>
        </div>
        <div {...stylex.props(w.body)}>
          {marked.length === 0 ? (
            <div {...stylex.props(ui.empty)}>No grades yet.</div>
          ) : fit === "l" && units.length > 1 ? (
            <div {...stylex.props(s.groupBoard)} style={{ gridTemplateColumns: `repeat(${units.length}, minmax(0, 1fr))` }}>
              {units.map((u) => (
                <section key={u.course} {...stylex.props(s.groupCol)}>
                  <div {...stylex.props(s.groupHead)} style={{ justifyContent: "space-between", alignItems: "baseline" }}>
                    <span {...stylex.props(ui.badge, ui.badgeCourse)}>{u.course}</span>
                    {u.avg !== null ? <span {...stylex.props(s.rowSub)}>avg {u.avg}%</span> : null}
                  </div>
                  <ul {...stylex.props(s.listPad)}>
                    {u.items.slice(0, 4).map((g) => (
                      <li key={`${g.course}-${g.itemId}`} {...stylex.props(s.row)}>
                        <span {...stylex.props(s.rowTitle)}>{g.title}</span>
                        <strong {...stylex.props(s.rowDue, ui.fgText)}>{mark(g)}</strong>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          ) : (
            <ul {...stylex.props(s.listPad)}>
              {marked.map((g) => (
                <li key={`${g.course}-${g.itemId}`} {...stylex.props(s.row, fit === "xs" && s.rowStacked)}>
                  {fit === "xs" ? (
                    <>
                      <span style={{ paddingTop: 3 }}>
                        <EventGlyph type="grade.changed" size={14} />
                      </span>
                      <span {...stylex.props(s.rowText)}>
                        <span {...stylex.props(s.rowTitle)}>{g.title}</span>
                        {g.course ? <span {...stylex.props(s.rowSub)}>{g.course}</span> : null}
                      </span>
                    </>
                  ) : (
                    <>
                      <EventGlyph type="grade.changed" size={14} />
                      <span {...stylex.props(s.rowTitle)}>{g.title}</span>
                      {g.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{g.course}</span> : null}
                    </>
                  )}
                  <strong {...stylex.props(s.rowDue, ui.fgText)}>{mark(g)}</strong>
                </li>
              ))}
            </ul>
          )}
        </div>
      </>
    );
  };

  const renderChanges = (fit: Fit) => {
    const all = data.overview.recentChanges;
    // Full width: one column per unit, newest unit first, so a busy unit
    // does not push the others off the card.
    const groups: { course: string; items: Change[] }[] = [];
    if (fit === "l") {
      for (const ch of all.slice(0, 16)) {
        const key = ch.course || "Other";
        let g = groups.find((x) => x.course === key);
        if (!g) {
          if (groups.length >= 4) continue;
          g = { course: key, items: [] };
          groups.push(g);
        }
        if (g.items.length < 4) g.items.push(ch);
      }
    }
    const list = all.slice(0, fit === "xs" ? 5 : 6);
    return (
      <>
        <div {...stylex.props(w.head)}>
          <h2 {...stylex.props(w.title)}>{data.overview.widgetsMeta.changes}</h2>
          {data.meta.pass ? null : (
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
          )}
        </div>

        <div {...stylex.props(w.body)}>
          {inboxTab === "updates" ? (
            all.length === 0 ? (
              <div {...stylex.props(ui.empty)}>No recent updates.</div>
            ) : fit === "l" && groups.length > 1 ? (
              <div {...stylex.props(s.groupBoard)} style={{ gridTemplateColumns: `repeat(${groups.length}, minmax(0, 1fr))` }}>
                {groups.map((g) => (
                  <section key={g.course} {...stylex.props(s.groupCol)}>
                    <div {...stylex.props(s.groupHead)}>
                      <span {...stylex.props(ui.badge, ui.badgeCourse)}>{g.course}</span>
                    </div>
                    <ul {...stylex.props(s.listPad)}>{g.items.map((ch) => changeRow(ch, true, false))}</ul>
                  </section>
                ))}
              </div>
            ) : (
              <ul {...stylex.props(s.listPad)}>{list.map((ch) => changeRow(ch, fit === "xs"))}</ul>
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
  };

  const dueRow = (item: SerializedItem, stacked: boolean) => {
    const st = dueStatus(item.dueAt, item.handedIn, nowMs);
    const href = internalHref(item.href);
    const dueText = compactDueLabel(item.dueAt, zone, nowMs, todayKey, tomorrowKey);
    const rowInner = stacked ? (
      <>
        <span style={{ paddingTop: 3 }}>
          <StatusRing status={st} size={14} />
        </span>
        <span {...stylex.props(s.rowText)}>
          <span {...stylex.props(s.rowTitle, item.handedIn && s.rowTitleDone)}>{item.title}</span>
          <span {...stylex.props(s.rowSub)}>
            {item.course ? `${item.course} · ` : ""}
            <span {...stylex.props(st === "overdue" && s.rowDueLate)}>{dueText}</span>
          </span>
        </span>
      </>
    ) : (
      <>
        <StatusRing status={st} size={14} />
        <span {...stylex.props(s.rowTitle, item.handedIn && s.rowTitleDone)}>{item.title}</span>
        {item.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{item.course}</span> : null}
        <span {...stylex.props(s.rowDue, st === "overdue" && s.rowDueLate)}>{dueText}</span>
      </>
    );
    const linkStyle = stylex.props(s.rowLink, stacked && s.rowStacked);
    return (
      <li key={`${item.source}:${item.itemId}`} {...stylex.props(s.row, stacked && s.rowStacked)}>
        {href && item.external ? (
          <a href={href} target="_blank" rel="noopener noreferrer" {...linkStyle}>
            {rowInner}
          </a>
        ) : href ? (
          <Link href={href} {...linkStyle}>
            {rowInner}
          </Link>
        ) : (
          <div {...linkStyle}>{rowInner}</div>
        )}
      </li>
    );
  };

  // Due soon, laid out for the room it has: a list when compact, the day strip and a list in
  // between, and at full width the seven days side by side.
  const renderDue = (fit: Fit) => {
        const visibleItems = selectedDay
          ? allDue.filter((it) => {
              if (!it.dueAt) return false;
              const dk = dayKey(it.dueAt, zone);
              return dk === selectedDay || (selectedDay === todayKey && Date.parse(it.dueAt) < nowMs && !it.handedIn);
            })
          : allDue.slice(0, fit === "xs" ? 5 : 6);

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

            {fit === "l" ? (
              <div {...stylex.props(w.body)}>
                <div {...stylex.props(s.weekBoard)} role="list" aria-label="Next 7 days">
                  {sevenDays.map((d) => {
                    const items = d.weekItems;
                    return (
                      <div key={d.key} role="listitem" {...stylex.props(s.weekCol, d.isToday && s.weekColToday)}>
                        <div {...stylex.props(s.weekColHead)}>
                          <span {...stylex.props(s.weekColNum)}>{d.dom}</span>
                          <span {...stylex.props(s.weekColDow)}>{d.isToday ? "Today" : d.dow}</span>
                        </div>
                        {items.length === 0 ? <span {...stylex.props(s.weekEmpty)}>—</span> : null}
                        {items.map((item) => {
                          const st = dueStatus(item.dueAt, item.handedIn, nowMs);
                          const href = internalHref(item.href) ?? item.url ?? "/panel/due/";
                          const isExternal = Boolean(item.external && /^https?:\/\//i.test(href));
                          const inner = (
                            <>
                              <span style={{ paddingTop: 2 }}>
                                <StatusRing status={st} size={13} />
                              </span>
                              <span {...stylex.props(s.weekItemText)}>
                                <span {...stylex.props(s.weekItemTitle, item.handedIn && s.rowTitleDone)}>{item.title}</span>
                                <span {...stylex.props(s.rowSub, st === "overdue" && s.rowDueLate)}>
                                  {item.course ?? ""}
                                  {st === "overdue" ? ` · ${compactDueLabel(item.dueAt, zone, nowMs, todayKey, tomorrowKey)}` : ""}
                                </span>
                              </span>
                            </>
                          );
                          return isExternal ? (
                            <a key={`${item.source}:${item.itemId}`} href={href} target="_blank" rel="noopener noreferrer" {...stylex.props(s.weekItem)}>
                              {inner}
                            </a>
                          ) : (
                            <Link key={`${item.source}:${item.itemId}`} href={href} {...stylex.props(s.weekItem)}>
                              {inner}
                            </Link>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
            <div {...stylex.props(w.body)}>
              {fit !== "xs" ? (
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
              ) : null}

              <div data-due-scroll {...stylex.props(s.dueScroll, fit === "xs" && s.dueScrollStacked)}>
                {visibleItems.length === 0 ? (
                  <div {...stylex.props(ui.empty)}>
                    {selectedDay ? "Nothing due on this day." : "Nothing due in the next 14 days."}
                  </div>
                ) : (
                  <ul {...stylex.props(s.listPad)}>
                    {visibleItems.map((item) => dueRow(item, fit === "xs"))}
                  </ul>
                )}
              </div>
            </div>
            )}
          </>
        );
  };

  const renderWidget = (slot: BoardSlot) => {
    switch (slot.id) {
      case "due":
        return <FitSwitch>{(fit) => renderDue(fit)}</FitSwitch>;

      case "plan":
        return <PlanBoard plan={thisWeekPlan} editing={false} />;

      case "units":
        return <UnitsList data={data} editing={false} />;

      case "changes": {
        return <FitSwitch>{(fit) => renderChanges(fit)}</FitSwitch>;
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
            <div {...stylex.props(w.body)}>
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

      case "grades":
        return <FitSwitch>{(fit) => renderGrades(fit)}</FitSwitch>;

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
            <div {...stylex.props(w.body)} style={{ padding: 14 }}>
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
            <div {...stylex.props(w.body)}>
              {!user || user.items.length === 0 ? (
                <div {...stylex.props(ui.empty)}>Nothing saved yet.</div>
              ) : (
                <FitSwitch>
                  {(fit) => (
                    <ul {...stylex.props(s.listPad, fit === "l" && s.listCols)}>
                      {user.items.slice(0, fit === "l" ? 6 : 4).map((it) => (
                        <li key={it.id} {...stylex.props(s.row)}>
                          <span {...stylex.props(s.rowTitle, s.rowClamp)}>{it.text}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </FitSwitch>
              )}
            </div>
          </>
        );
      }

      case "clock":
        return <ClockWidget zone={zone} title={data.overview.widgetsMeta.clock} classes={data.overview.timetable?.classes} />;
      case "week":
        return <WeekWidget term={widgets.term} today={todayKey} title={data.overview.widgetsMeta.week} />;
      case "calendar":
        return (
          <CalendarWidget
            items={data.deadlines}
            zone={zone}
            nowIso={data.meta.now}
            term={widgets.term}
            classes={data.overview.timetable?.classes ?? []}
            title={data.overview.widgetsMeta.calendar}
          />
        );
      case "notes":
        return <NotesWidget title={data.overview.widgetsMeta.notes} />;
      case "classes":
        return <ClassesWidget timetable={data.overview.timetable ?? null} zone={zone} title={data.overview.widgetsMeta.classes} />;
      case "focus":
        return <FocusWidget zone={zone} title={data.overview.widgetsMeta.focus} />;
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
            <div {...stylex.props(w.body)}>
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
            {topAsk ? <AskChip line={topAsk.label} prompt={topAsk.prompt} /> : null}
          </>
        )
      }
    >
      {editing || profileCount > 0 || data.meta.pass ? null : <Onboarding />}
      {editing ? (
        <div role="status" {...stylex.props(s.editHint)}>
          <SlidersHorizontal size={14} strokeWidth={1.7} />
          <span>Drag a widget by its name to move it. Choose how wide it is, or hide it.</span>
          <div {...stylex.props(s.editHintActions)}>
            <button type="button" onClick={resetEdit} disabled={savingBoard} title="Back to the layout Unicorn starts with" {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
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

      <>
        <div {...stylex.props(s.board)} data-board data-editing={editing ? "1" : undefined}>
          {slots.map((slot, index) => {
            const title = data.overview.widgetsMeta[slot.id] ?? slot.id;
            return (
              <BoardWidget
                key={slot.id}
                slot={slot}
                title={title}
                editing={editing}
                lifted={dragId === slot.id}
                target={dragId !== null && overId === slot.id && dragId !== slot.id}
                drag={boardDrag}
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
        {dragId && typeof document !== "undefined"
          ? createPortal(
              <div
                ref={(node) => {
                  chip.current = node;
                  if (node) node.style.transform = `translate3d(${chipAt.current.x + 12}px, ${chipAt.current.y + 12}px, 0)`;
                }}
                aria-hidden="true"
                {...stylex.props(s.dragGhost)}
              >
                <div {...stylex.props(s.dragChip)}>
                  <GripVertical size={14} strokeWidth={1.8} />
                  <span>{data.overview.widgetsMeta[dragId] ?? dragId}</span>
                </div>
              </div>,
              document.querySelector("[data-panel-root]") ?? document.body,
            )
          : null}
      </>

      {editing ? null : (
        <div {...stylex.props(s.boardFoot)}>
          <button type="button" data-board-edit onClick={startEdit} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
            <SlidersHorizontal size={13} strokeWidth={1.7} />
            <span>Customize Overview</span>
          </button>
        </div>
      )}

      {editing ? (
        <div {...stylex.props(ui.frame, s.tray)}>
          <span {...stylex.props(s.trayLabel)}>Hidden widgets</span>
          {hiddenIds.length === 0 ? (
            <span {...stylex.props(ui.muted, ui.small)}>None. Every widget is on your Overview.</span>
          ) : (
            hiddenIds.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setDraft((cur) => [...(cur ?? []), { id, size: ADD_SIZE[id] ?? "s" }])}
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
