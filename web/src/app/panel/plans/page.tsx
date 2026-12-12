"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { ArrowLeft, ArrowRight, ListTodo } from "lucide-react";
import { AskChip } from "@/components/AskChip";
import { StatusGlyph, tasksOf, type Task } from "@/lib/plan-tasks";
import { SegmentedControl } from "@/components/SegmentedControl";
import { PageFrame } from "@/components/Shell";
import { dayKey, formatIn, formatWeekRange, labelForIsoWeek, mondayOfWeek, relativeTime, shiftIsoWeek } from "@/lib/date";
import { dissolve, settle, wait } from "@/lib/dissolve";
import { InlineMarkdown, MarkdownText } from "@/lib/markdown";
import { usePanelActions, usePanelData, usePanelOverlays } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii, text, leading } from "@/styles/tokens.stylex";
import type { PlanTaskStatus, SerializedPlan } from "@/types";

type View = "list" | "week";

const NARROW = "@media (max-width: 760px)";

const s = stylex.create({
  mutedRange: {
    color: colors.muted,
    fontWeight: 400,
    marginLeft: 6,
  },
  // Every plan stays one click away above the page instead of in a side rail.
  plansBar: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
    marginBottom: 14,
  },
  planPill: {
    display: "inline-flex",
    alignItems: "center",
    gap: 7,
    height: 28,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    backgroundColor: { default: "transparent", ":hover": colors.control },
    color: colors.fg2,
    fontSize: text.small,
    cursor: "pointer",
    whiteSpace: "nowrap",
    transitionProperty: "background-color, border-color",
    transitionDuration: "120ms",
  },
  planPillActive: {
    backgroundColor: { default: colors.surface, ":hover": colors.surface },
    borderColor: colors.faint,
    color: colors.fg,
  },
  pillCount: {
    fontFamily: fonts.mono,
    fontSize: text.caption,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 16,
    paddingTop: 12,
    paddingBottom: 12,
    paddingLeft: 16,
    paddingRight: 16,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  headText: { minWidth: 0 },
  progress: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    flexShrink: 0,
  },
  progressTrack: {
    width: 112,
    height: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.control,
    overflow: "hidden",
  },
  progressFill: {
    display: "block",
    width: "100%",
    height: "100%",
    borderRadius: radii.pill,
    backgroundColor: colors.fg2,
    transformOrigin: "left center",
    transitionProperty: "transform, background-color",
    transitionDuration: "300ms",
    transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
  },
  progressDone: { backgroundColor: colors.success },
  body: {
    paddingTop: 6,
    paddingBottom: 14,
    paddingLeft: 16,
    paddingRight: 16,
  },
  groupHeading: {
    marginTop: 20,
    marginBottom: 2,
    fontSize: text.caption,
    fontWeight: 500,
    color: colors.muted,
  },
  groupHeadingFirst: { marginTop: 8 },
  taskList: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
  },
  taskRow: {
    display: "flex",
    alignItems: "flex-start",
    gap: 10,
    paddingTop: 7,
    paddingBottom: 7,
    paddingLeft: 6,
    paddingRight: 6,
    marginLeft: -6,
    marginRight: -6,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.surface2 },
    transitionProperty: "background-color",
    transitionDuration: "100ms",
  },
  taskRowFocused: {
    backgroundColor: colors.surface2,
  },
  glyphBtn: {
    flexShrink: 0,
    display: "grid",
    placeItems: "center",
    width: 22,
    height: 22,
    marginTop: -1,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.control },
    cursor: "pointer",
  },
  taskText: {
    flex: 1,
    minWidth: 0,
    fontSize: text.body,
    lineHeight: leading.body,
    color: colors.fg,
    overflowWrap: "anywhere",
  },
  taskTextDone: {
    color: colors.muted,
    textDecorationLine: "line-through",
    textDecorationColor: colors.faint,
  },
  // Said in words, so nobody has to guess what an icon does.
  rowAction: {
    flexShrink: 0,
    height: 22,
    paddingLeft: 8,
    paddingRight: 8,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.control },
    color: { default: colors.muted, ":hover": colors.fg },
    fontSize: text.caption,
    cursor: "pointer",
  },
  doingTag: {
    marginLeft: 8,
    fontSize: text.caption,
    color: colors.warningText,
    lineHeight: leading.caption,
  },
  weekScroll: {
    overflowX: "auto",
  },
  weekGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(7, minmax(132px, 1fr))",
    minWidth: { default: 0, [NARROW]: 7 * 140 },
  },
  dayCol: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    minWidth: 0,
    minHeight: 260,
    paddingTop: 10,
    paddingBottom: 12,
    paddingLeft: 8,
    paddingRight: 8,
    borderLeftWidth: 1,
    borderLeftStyle: "solid",
    borderLeftColor: colors.separator,
  },
  dayColFirst: { borderLeftWidth: 0 },
  dayColToday: { backgroundColor: colors.surface2 },
  dayHead: {
    display: "flex",
    alignItems: "baseline",
    gap: 6,
    paddingLeft: 4,
    paddingBottom: 4,
    fontSize: text.caption,
    color: colors.muted,
  },
  dayNum: {
    fontFamily: fonts.mono,
    fontSize: text.small,
    color: colors.fg,
    fontVariantNumeric: "tabular-nums",
  },
  todayNum: {
    display: "inline-grid",
    placeItems: "center",
    minWidth: 20,
    height: 20,
    paddingLeft: 4,
    paddingRight: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.fg,
    color: colors.accentFg,
  },
  cell: {
    display: "flex",
    alignItems: "flex-start",
    gap: 6,
    paddingTop: 7,
    paddingBottom: 7,
    paddingLeft: 6,
    paddingRight: 8,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.control },
    fontSize: text.small,
    lineHeight: leading.small,
  },
  cellMeta: {
    display: "block",
    marginTop: 2,
    fontFamily: fonts.mono,
    fontSize: text.caption,
    color: colors.muted,
  },
  anytime: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 16,
    paddingRight: 16,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
    fontSize: text.caption,
    color: colors.muted,
  },
  emptyDay: {
    paddingLeft: 4,
    fontSize: text.caption,
    color: colors.faint,
  },
});

const DAY_NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

function statusOf(item: { status?: PlanTaskStatus; checked: boolean }): PlanTaskStatus {
  return item.status ?? (item.checked ? "done" : "todo");
}

/** Open work first, finished work sinks to the end of its group. Stable otherwise. */
function finishedLast<T extends { status?: PlanTaskStatus; checked: boolean }>(items: T[]): T[] {
  return [...items.filter((i) => statusOf(i) !== "done"), ...items.filter((i) => statusOf(i) === "done")];
}

/**
 * Ticking a task: the tick pops, the row folds away, and it settles back in at the end of its
 * group. Shared by the list and the week table so finishing feels the same in both.
 */
function useFinish(plan: SerializedPlan | null, onLanded: (line: number) => void) {
  const { setPlanTaskStatus } = usePanelActions();
  return useCallback(
    async (line: number, text: string, status: PlanTaskStatus, el: HTMLElement | null, gap: number, setFinishing: (v: boolean) => void) => {
      if (!plan) return;
      if (status === "done") {
        setPlanTaskStatus(plan.key, line, text, "todo");
        onLanded(line);
        return;
      }
      setFinishing(true);
      await wait(220);
      await dissolve(el, gap);
      setPlanTaskStatus(plan.key, line, text, "done");
      onLanded(line);
    },
    [plan, setPlanTaskStatus, onLanded],
  );
}

function ListRow({
  plan,
  item,
  focused,
  landed,
  onLanded,
}: {
  plan: SerializedPlan;
  item: { line: number; text: string; checked: boolean; status?: PlanTaskStatus };
  focused: boolean;
  landed: boolean;
  onLanded: (line: number) => void;
}) {
  const { setPlanTaskStatus } = usePanelActions();
  const el = useRef<HTMLLIElement | null>(null);
  const [finishing, setFinishing] = useState(false);
  const status = statusOf(item);
  const shown: PlanTaskStatus = finishing ? "done" : status;
  const finish = useFinish(plan, onLanded);

  useEffect(() => {
    setFinishing(false);
    if (landed) settle(el.current);
  }, [landed, status]);

  return (
    <li ref={el} data-task-line={item.line} data-task-card="" {...stylex.props(s.taskRow, focused && s.taskRowFocused)}>
      <button
        type="button"
        onClick={() => void finish(item.line, item.text, status, el.current, 0, setFinishing)}
        aria-label={status === "done" ? "Mark not done" : "Mark done"}
        title={status === "done" ? "Mark not done" : "Mark done"}
        {...stylex.props(s.glyphBtn)}
      >
        <StatusGlyph status={shown} pop={finishing} />
      </button>
      <span {...stylex.props(s.taskText, shown === "done" && s.taskTextDone)}>
        <InlineMarkdown text={item.text} />
        {status === "doing" ? <span {...stylex.props(s.doingTag)}>In progress</span> : null}
      </span>
      {status !== "done" ? (
        <button
          type="button"
          data-reveal=""
          onClick={() => setPlanTaskStatus(plan.key, item.line, item.text, status === "doing" ? "todo" : "doing")}
          {...stylex.props(s.rowAction)}
        >
          {status === "doing" ? "Stop" : "Start"}
        </button>
      ) : null}
    </li>
  );
}

function ListView({ plan, focusLine }: { plan: SerializedPlan; focusLine: number | null }) {
  const [landed, setLanded] = useState<number | null>(null);
  return (
    <div {...stylex.props(s.body)}>
      {plan.blocks.map((block, bIdx) => {
        if (block.type === "heading") {
          return (
            <h3 key={bIdx} {...stylex.props(s.groupHeading, bIdx === 0 && s.groupHeadingFirst)}>
              {block.text}
            </h3>
          );
        }
        if (block.type === "prose") return <MarkdownText key={bIdx} markdown={block.markdown} />;
        return (
          <ul key={bIdx} {...stylex.props(s.taskList)} data-tasks>
            {finishedLast(block.items).map((item) => (
              <ListRow key={item.line} plan={plan} item={item} focused={item.line === focusLine} landed={landed === item.line} onLanded={setLanded} />
            ))}
          </ul>
        );
      })}
    </div>
  );
}

function WeekCell({ plan, task, landed, onLanded }: { plan: SerializedPlan; task: Task; landed: boolean; onLanded: (line: number) => void }) {
  const el = useRef<HTMLDivElement | null>(null);
  const [finishing, setFinishing] = useState(false);
  const shown: PlanTaskStatus = finishing ? "done" : task.status;
  const finish = useFinish(plan, onLanded);
  useEffect(() => {
    setFinishing(false);
    if (landed) settle(el.current);
  }, [landed, task.status]);
  return (
    <div ref={el} {...stylex.props(s.cell)}>
      <button
        type="button"
        onClick={() => void finish(task.line, task.text, task.status, el.current, 6, setFinishing)}
        aria-label={task.status === "done" ? `Mark "${task.label}" not done` : `Mark "${task.label}" done`}
        {...stylex.props(s.glyphBtn)}
      >
        <StatusGlyph status={shown} pop={finishing} />
      </button>
      <span {...stylex.props(s.taskText, shown === "done" && s.taskTextDone)} style={{ fontSize: text.small, lineHeight: leading.small }}>
        {task.label}
        {task.course ? <span {...stylex.props(s.cellMeta)}>{task.course}</span> : null}
      </span>
    </div>
  );
}

/** The week as a table of days: what lands when, today marked, unplaced tasks above. */
function WeekView({ plan, week, todayKey, zone }: { plan: SerializedPlan; week: string; todayKey: string; zone: string }) {
  const [landed, setLanded] = useState<number | null>(null);
  const tasks = useMemo(() => tasksOf(plan), [plan]);
  const monday = mondayOfWeek(week);
  const days = DAY_NAMES.map((name, i) => {
    const date = new Date(monday.getTime() + i * 86_400_000 + 12 * 3_600_000).toISOString();
    return { name, date, key: dayKey(date, zone) };
  });
  const { unplaced, byDayIndex } = useMemo(() => {
    const loose: Array<Task & { checked: boolean }> = [];
    const buckets: Array<Array<Task & { checked: boolean }>> = Array.from({ length: 7 }, () => []);
    for (const t of tasks) {
      const idx = t.day ? DAY_NAMES.indexOf(t.day.trim().slice(0, 3).toLowerCase()) : -1;
      const item = { ...t, checked: t.status === "done" };
      if (idx < 0) loose.push(item);
      else buckets[idx]!.push(item);
    }
    return { unplaced: finishedLast(loose), byDayIndex: buckets.map((b) => finishedLast(b)) };
  }, [tasks]);
  return (
    <>
      {unplaced.length ? (
        <div {...stylex.props(s.anytime)}>
          <span>Any day</span>
          {unplaced.map((t) => (
            <WeekCell key={t.id} plan={plan} task={t} landed={landed === t.line} onLanded={setLanded} />
          ))}
        </div>
      ) : null}
      <div {...stylex.props(s.weekScroll)}>
        <div {...stylex.props(s.weekGrid)} role="table" aria-label="Plan by day">
          <div role="row" style={{ display: "contents" }}>
            {days.map((d, i) => {
              const today = d.key === todayKey;
              const cells = byDayIndex[i]!;
              return (
                <div key={d.name} role="cell" {...stylex.props(s.dayCol, i === 0 && s.dayColFirst, today && s.dayColToday)}>
                  <div {...stylex.props(s.dayHead)}>
                    <span>{formatIn(d.date, zone, { weekday: "short" })}</span>
                    <span {...stylex.props(s.dayNum, today && s.todayNum)}>{formatIn(d.date, zone, { day: "numeric" })}</span>
                  </div>
                  {cells.length === 0 ? <span {...stylex.props(s.emptyDay)}>—</span> : null}
                  {cells.map((t) => (
                    <WeekCell key={t.id} plan={plan} task={t} landed={landed === t.line} onLanded={setLanded} />
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}

function PlansContent() {
  const searchParams = useSearchParams();
  const { data } = usePanelData();
  const { setPlanTaskStatus } = usePanelActions();
  const { cmdOpen, shortcutsOpen } = usePanelOverlays();

  const currentWeek = data?.plans.currentWeek ?? "2026-W50";
  const initialAssignment = searchParams.get("assignment");
  const initialWeek = searchParams.get("week");

  const [mode, setMode] = useState<"weekly" | "assignment">(initialAssignment ? "assignment" : "weekly");
  const [subject, setSubject] = useState<string>(initialAssignment ?? initialWeek ?? currentWeek);
  const [view, setView] = useState<View>("list");
  useEffect(() => {
    if (window.localStorage.getItem("unicorn.plans.view") === "week") setView("week");
  }, []);
  const [focusIdx, setFocusIdx] = useState<number>(-1);

  useEffect(() => {
    if (initialAssignment) {
      setMode("assignment");
      setSubject(initialAssignment);
    } else if (initialWeek) {
      setMode("weekly");
      setSubject(initialWeek);
    } else if (data?.plans.currentWeek) {
      setMode("weekly");
      setSubject(data.plans.currentWeek);
    }
    setFocusIdx(-1);
  }, [initialAssignment, initialWeek, data?.plans.currentWeek]);

  const plans = data?.plans.items ?? [];
  const activeKey = `${mode}:${subject}`;
  const selectedPlan = useMemo(() => plans.find((p) => p.key === activeKey) ?? null, [plans, activeKey]);

  // Focus order follows what is on screen: open tasks first, finished last, group by group.
  const flatTasks = useMemo(() => {
    if (!selectedPlan) return [];
    const out: Array<{ line: number; text: string; checked: boolean; status?: PlanTaskStatus }> = [];
    for (const b of selectedPlan.blocks) if (b.type === "tasks") out.push(...finishedLast(b.items));
    return out;
  }, [selectedPlan]);

  const switchTo = useCallback(
    (nextMode: "weekly" | "assignment", nextSubject: string) => {
      setMode(nextMode);
      setSubject(nextSubject);
      setFocusIdx(-1);
      const url =
        nextMode === "assignment"
          ? `/panel/plans/?assignment=${encodeURIComponent(nextSubject)}`
          : nextSubject === currentWeek
            ? "/panel/plans/"
            : `/panel/plans/?week=${encodeURIComponent(nextSubject)}`;
      window.history.replaceState(null, "", url);
    },
    [currentWeek],
  );

  const chooseView = (next: View) => {
    setView(next);
    window.localStorage.setItem("unicorn.plans.view", next);
  };

  // [ / ] weeks, T this week, J / K move focus, X or Space ticks the focused task.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (cmdOpen || shortcutsOpen || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.tagName === "BUTTON" || (el as HTMLElement).isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (e.key === "[" && mode === "weekly") {
        e.preventDefault();
        switchTo("weekly", shiftIsoWeek(subject, -1));
      } else if (e.key === "]" && mode === "weekly") {
        e.preventDefault();
        switchTo("weekly", shiftIsoWeek(subject, 1));
      } else if (k === "t") {
        e.preventDefault();
        switchTo("weekly", currentWeek);
      } else if (flatTasks.length > 0 && (k === "j" || k === "k")) {
        e.preventDefault();
        const delta = k === "j" ? 1 : -1;
        setFocusIdx((cur) => (cur < 0 ? (delta > 0 ? 0 : flatTasks.length - 1) : (cur + delta + flatTasks.length) % flatTasks.length));
      } else if (selectedPlan && focusIdx >= 0 && focusIdx < flatTasks.length && (k === "x" || e.key === " ")) {
        e.preventDefault();
        const t = flatTasks[focusIdx];
        setPlanTaskStatus(selectedPlan.key, t.line, t.text, statusOf(t) === "done" ? "todo" : "done");
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [cmdOpen, currentWeek, flatTasks, focusIdx, mode, selectedPlan, shortcutsOpen, subject, switchTo, setPlanTaskStatus]);

  if (!data) return null;
  const nowMs = Date.parse(data.meta.now);
  const zone = data.meta.timezone;
  const todayKey = dayKey(data.meta.now, zone);

  const heading =
    mode === "assignment" ? (
      selectedPlan?.title ?? subject
    ) : (
      <>
        {labelForIsoWeek(subject, currentWeek)}
        <span {...stylex.props(s.mutedRange)}>{formatWeekRange(subject)}</span>
      </>
    );

  const showWeekView = mode === "weekly" && view === "week";

  const actions = (
    <>
      {mode === "weekly" ? (
        <SegmentedControl<View>
          ariaLabel="Show plan as"
          layoutKey="plan-view"
          value={view}
          onChange={chooseView}
          options={[
            { value: "list", label: "List" },
            { value: "week", label: "By day" },
          ]}
        />
      ) : null}
      {mode === "weekly" ? (
        <>
          <button type="button" onClick={() => switchTo("weekly", shiftIsoWeek(subject, -1))} aria-label="Previous week" title="Previous week ([)" {...stylex.props(ui.btn, ui.btnSecondary, ui.btnIcon)}>
            <ArrowLeft size={14} strokeWidth={1.8} />
          </button>
          <button type="button" onClick={() => switchTo("weekly", shiftIsoWeek(subject, 1))} aria-label="Next week" title="Next week (])" {...stylex.props(ui.btn, ui.btnSecondary, ui.btnIcon)}>
            <ArrowRight size={14} strokeWidth={1.8} />
          </button>
        </>
      ) : null}
    </>
  );

  const assignmentPlans = plans.filter((p) => p.kind === "assignment");
  const pct = selectedPlan && selectedPlan.total > 0 ? (selectedPlan.done / selectedPlan.total) * 100 : 0;
  const complete = Boolean(selectedPlan && selectedPlan.total > 0 && selectedPlan.done === selectedPlan.total);
  const focusLine = focusIdx >= 0 ? (flatTasks[focusIdx]?.line ?? null) : null;

  return (
    <PageFrame title={heading} actions={actions} wide>
      <nav aria-label="Plans" {...stylex.props(s.plansBar)}>
        <button
          type="button"
          onClick={() => switchTo("weekly", currentWeek)}
          aria-current={mode === "weekly" && subject === currentWeek ? "page" : undefined}
          {...stylex.props(s.planPill, mode === "weekly" && subject === currentWeek && s.planPillActive)}
        >
          This week
        </button>
        {mode === "weekly" && subject !== currentWeek ? (
          <button type="button" aria-current="page" {...stylex.props(s.planPill, s.planPillActive)}>
            {formatWeekRange(subject)}
          </button>
        ) : null}
        {assignmentPlans.map((p) => {
          const active = p.key === activeKey;
          return (
            <button
              key={p.key}
              type="button"
              onClick={() => switchTo("assignment", p.subject)}
              aria-current={active ? "page" : undefined}
              {...stylex.props(s.planPill, active && s.planPillActive)}
            >
              {p.title}
              {p.total > 0 ? (
                <span {...stylex.props(s.pillCount)}>
                  {p.done}/{p.total}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <section {...stylex.props(ui.card)} data-plan-card>
        {selectedPlan ? (
          <>
            <div {...stylex.props(s.head)}>
              <div {...stylex.props(s.headText)}>
                <h2 {...stylex.props(ui.cardTitle, ui.tabular)} data-plan-progress>
                  {selectedPlan.total > 0 ? `${selectedPlan.done} of ${selectedPlan.total} done` : "Plan"}
                </h2>
                <p {...stylex.props(ui.cardSub)}>Updated {relativeTime(selectedPlan.updatedAt, nowMs)}. Your agents read the same plan.</p>
              </div>
              {selectedPlan.total > 0 ? (
                <div
                  {...stylex.props(s.progressTrack)}
                  role="progressbar"
                  aria-label="Plan progress"
                  aria-valuemin={0}
                  aria-valuemax={selectedPlan.total}
                  aria-valuenow={selectedPlan.done}
                >
                  <span {...stylex.props(s.progressFill, complete && s.progressDone)} style={{ transform: `scaleX(${pct / 100})` }} />
                </div>
              ) : null}
            </div>
            {showWeekView ? (
              <WeekView plan={selectedPlan} week={subject} todayKey={todayKey} zone={zone} />
            ) : (
              <ListView plan={selectedPlan} focusLine={focusLine} />
            )}
          </>
        ) : (
          <div {...stylex.props(ui.cardBody, ui.empty)}>
            <ListTodo size={22} strokeWidth={1.6} style={{ opacity: 0.5 }} />
            <p style={{ margin: 0 }}>{mode === "assignment" ? "This plan no longer exists." : "No plan for this week yet."}</p>
            {mode === "weekly" ? (
              <AskChip align="center" line={subject === currentWeek ? "Plan my week." : `Plan the week of ${formatWeekRange(subject)}.`} />
            ) : null}
          </div>
        )}
      </section>
    </PageFrame>
  );
}

export default function PlansPage() {
  return (
    <Suspense fallback={null}>
      <PlansContent />
    </Suspense>
  );
}
