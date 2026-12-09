"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, ArrowRight, Calendar, CheckCircle2, ListTodo } from "lucide-react";
import { AskChip } from "@/components/AskChip";
import { PlanCheckbox } from "@/components/PlanCheckbox";
import { PageFrame } from "@/components/Shell";
import { formatWeekRange, labelForIsoWeek, relativeTime, shiftIsoWeek } from "@/lib/date";
import { InlineMarkdown, MarkdownText } from "@/lib/markdown";
import { EASE_OUT } from "@/lib/motion";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii } from "@/styles/tokens.stylex";

const SPLIT_BREAK = "@media (max-width: 1020px)";

const s = stylex.create({
  split: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1.75fr) minmax(240px, 280px)",
      [SPLIT_BREAK]: "minmax(0, 1fr)",
    },
    gap: 36,
    alignItems: "start",
  },
  stage: {
    minWidth: 0,
  },
  mutedRange: {
    color: colors.muted,
    fontWeight: 450,
    marginLeft: 6,
  },
  progressWrap: {
    width: 112,
    flexShrink: 0,
  },
  groupHeading: {
    marginTop: 22,
    marginBottom: 4,
    paddingBottom: 6,
    fontSize: 12,
    fontWeight: 560,
    color: colors.muted,
    letterSpacing: "0.005em",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  groupHeadingFirst: {
    marginTop: 4,
  },
  taskList: {
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  taskRow: {
    display: "flex",
    alignItems: "flex-start",
    gap: 10,
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 8,
    paddingRight: 8,
    marginLeft: -8,
    marginRight: -8,
    borderRadius: radii.sm,
    cursor: "pointer",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.surface2,
    },
    transitionProperty: "background-color",
    transitionDuration: "100ms",
  },
  taskRowFocused: {
    backgroundColor: colors.surface2,
    boxShadow: `inset 2px 0 0 ${colors.fg}`,
  },
  taskDivider: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  taskText: {
    fontSize: 13.5,
    lineHeight: "20px",
    color: colors.fg,
    flex: 1,
    minWidth: 0,
    transitionProperty: "color, opacity",
    transitionDuration: "140ms",
  },
  taskTextDone: {
    color: colors.muted,
    textDecoration: "line-through",
    textDecorationColor: colors.faint,
  },
  railList: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: 2,
  },
  railItem: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    width: "100%",
    paddingTop: 7,
    paddingBottom: 7,
    paddingLeft: 8,
    paddingRight: 8,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.surface2,
    },
    color: colors.fg2,
    fontSize: 13,
    textAlign: "left",
    cursor: "pointer",
    transitionProperty: "background-color, color",
    transitionDuration: "100ms",
  },
  railItemActive: {
    backgroundColor: colors.control,
    color: colors.fg,
    fontWeight: 540,
  },
  railRatio: {
    marginLeft: "auto",
    fontSize: 12,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    flexShrink: 0,
  },
  kbdHint: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    flexWrap: "wrap",
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    fontSize: 12,
    color: colors.muted,
  },
  kbdPair: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
  },
});

function PlansContent() {
  const searchParams = useSearchParams();
  const { data, togglePlanTask, cmdOpen, shortcutsOpen } = usePanel();

  const currentWeek = data?.plans.currentWeek ?? "2026-W50";
  const initialAssignment = searchParams.get("assignment");
  const initialWeek = searchParams.get("week");

  const [mode, setMode] = useState<"weekly" | "assignment">(initialAssignment ? "assignment" : "weekly");
  const [subject, setSubject] = useState<string>(initialAssignment ?? initialWeek ?? currentWeek);
  const [direction, setDirection] = useState<number>(0);
  const [focusIdx, setFocusIdx] = useState<number>(-1);

  // Keep local state in sync when jumped to from Command Palette or URL params
  useEffect(() => {
    if (initialAssignment) {
      setMode("assignment");
      setSubject(initialAssignment);
      setDirection(0);
      setFocusIdx(-1);
    } else if (initialWeek) {
      setMode("weekly");
      setSubject(initialWeek);
      setDirection(0);
      setFocusIdx(-1);
    } else if (data?.plans.currentWeek) {
      setMode("weekly");
      setSubject(data.plans.currentWeek);
      setDirection(0);
    }
  }, [initialAssignment, initialWeek, data?.plans.currentWeek]);

  const plans = data?.plans.items ?? [];
  const activeKey = `${mode}:${subject}`;
  const selectedPlan = useMemo(() => plans.find((p) => p.key === activeKey) ?? null, [plans, activeKey]);

  const flatTasks = useMemo(() => {
    if (!selectedPlan) return [];
    const out: Array<{ line: number; text: string; checked: boolean }> = [];
    for (const b of selectedPlan.blocks) {
      if (b.type === "tasks") out.push(...b.items);
    }
    return out;
  }, [selectedPlan]);

  const switchTo = useCallback(
    (nextMode: "weekly" | "assignment", nextSubject: string, dir = 0) => {
      setDirection(dir);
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

  // Linear keyboard controls: [ / ] weeks, T this week, J / K focus task, X / Space toggle task
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (cmdOpen || shortcutsOpen || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || (el as HTMLElement).isContentEditable)) return;

      if (e.key === "[" && mode === "weekly") {
        e.preventDefault();
        switchTo("weekly", shiftIsoWeek(subject, -1), -1);
      } else if (e.key === "]" && mode === "weekly") {
        e.preventDefault();
        switchTo("weekly", shiftIsoWeek(subject, 1), 1);
      } else if (e.key.toLowerCase() === "t") {
        e.preventDefault();
        switchTo("weekly", currentWeek, 0);
      } else if (flatTasks.length > 0 && (e.key.toLowerCase() === "j" || e.key.toLowerCase() === "k")) {
        e.preventDefault();
        const delta = e.key.toLowerCase() === "j" ? 1 : -1;
        setFocusIdx((cur) => (cur < 0 ? (delta > 0 ? 0 : flatTasks.length - 1) : (cur + delta + flatTasks.length) % flatTasks.length));
      } else if (flatTasks.length > 0 && focusIdx >= 0 && focusIdx < flatTasks.length && (e.key.toLowerCase() === "x" || e.key === " ")) {
        e.preventDefault();
        const t = flatTasks[focusIdx];
        if (selectedPlan && t) togglePlanTask(selectedPlan.key, t.line, t.text);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [cmdOpen, currentWeek, flatTasks, focusIdx, mode, selectedPlan, shortcutsOpen, subject, switchTo, togglePlanTask]);

  if (!data) return null;
  const nowMs = Date.parse(data.meta.now);

  const prevWeek = mode === "weekly" ? shiftIsoWeek(subject, -1) : currentWeek;
  const nextWeek = mode === "weekly" ? shiftIsoWeek(subject, 1) : currentWeek;

  const heading =
    mode === "assignment" ? (
      selectedPlan?.title ?? subject
    ) : (
      <>
        {labelForIsoWeek(subject, currentWeek)}
        <span {...stylex.props(s.mutedRange)}>{formatWeekRange(subject)}</span>
      </>
    );

  const actions =
    mode === "assignment" ? (
      <button type="button" onClick={() => switchTo("weekly", currentWeek, 0)} {...stylex.props(ui.btn, ui.btnSecondary)}>
        <Calendar size={14} strokeWidth={1.7} />
        <span>This week</span>
      </button>
    ) : (
      <>
        <button
          type="button"
          onClick={() => switchTo("weekly", prevWeek, -1)}
          aria-label="Previous week"
          title="Previous week ([)"
          data-plan-dir="-1"
          {...stylex.props(ui.btn, ui.btnSecondary, ui.btnIcon)}
        >
          <ArrowLeft size={14} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          onClick={() => switchTo("weekly", currentWeek, 0)}
          title="This week (T)"
          data-plan-this-week
          {...stylex.props(ui.btn, ui.btnSecondary)}
        >
          This week
        </button>
        <button
          type="button"
          onClick={() => switchTo("weekly", nextWeek, 1)}
          aria-label="Next week"
          title="Next week (])"
          data-plan-dir="1"
          {...stylex.props(ui.btn, ui.btnSecondary, ui.btnIcon)}
        >
          <ArrowRight size={14} strokeWidth={1.8} />
        </button>
      </>
    );

  const complete = Boolean(selectedPlan && selectedPlan.total > 0 && selectedPlan.done === selectedPlan.total);
  const pct = selectedPlan && selectedPlan.total > 0 ? (selectedPlan.done / selectedPlan.total) * 100 : 0;

  let runningTaskIdx = 0;

  return (
    <PageFrame
      title={heading}
      subtitle={
        mode === "assignment"
          ? "Written by your agent. Tick items here or in any app."
          : "Written by your agent from your deadlines. Tick items here or in any app."
      }
      actions={actions}
      wide
    >
      <div {...stylex.props(s.split)}>
        <div {...stylex.props(s.stage)} data-plan-stage>
          <AnimatePresence mode="wait" initial={false}>
            <motion.section
              key={activeKey}
              initial={direction === 0 ? { opacity: 0, y: 4 } : { opacity: 0, x: direction > 0 ? 14 : -14 }}
              animate={{ opacity: 1, x: 0, y: 0 }}
              exit={direction === 0 ? { opacity: 0 } : { opacity: 0, x: direction > 0 ? -12 : 12 }}
              transition={{ duration: 0.14, ease: EASE_OUT }}
              {...stylex.props(ui.card)}
              data-plan-card
            >
              {selectedPlan ? (
                <>
                  <div {...stylex.props(ui.cardHeadRow)}>
                    <div>
                      <h2 {...stylex.props(ui.cardTitle, ui.tabular)} data-plan-progress>
                        {selectedPlan.total > 0 ? `${selectedPlan.done} of ${selectedPlan.total} done` : "Plan"}
                      </h2>
                      <p {...stylex.props(ui.cardSub)}>
                        Updated {relativeTime(selectedPlan.updatedAt, nowMs)}. Ticking saves straight to the plan your agents read.
                      </p>
                    </div>
                    {selectedPlan.total > 0 ? (
                      <div
                        {...stylex.props(ui.progressTrack, s.progressWrap)}
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={selectedPlan.total}
                        aria-valuenow={selectedPlan.done}
                      >
                        <motion.span
                          animate={{ width: `${pct}%` }}
                          transition={{ duration: 0.28, ease: EASE_OUT }}
                          {...stylex.props(ui.progressFill, complete && ui.progressFillDone)}
                        />
                      </div>
                    ) : null}
                  </div>
                  <div {...stylex.props(ui.cardBody)}>
                    {selectedPlan.blocks.map((block, bIdx) => {
                      if (block.type === "heading") {
                        return (
                          <h3 key={bIdx} {...stylex.props(s.groupHeading, bIdx === 0 && s.groupHeadingFirst)}>
                            {block.text}
                          </h3>
                        );
                      }
                      if (block.type === "prose") {
                        return <MarkdownText key={bIdx} markdown={block.markdown} />;
                      }
                      return (
                        <ul key={bIdx} {...stylex.props(s.taskList)} data-tasks>
                          {block.items.map((item, iIdx) => {
                            const myIdx = runningTaskIdx++;
                            const focused = myIdx === focusIdx;
                            return (
                              <li
                                key={item.line}
                                data-done={item.checked ? "1" : undefined}
                                data-task-line={item.line}
                                onClick={() => togglePlanTask(selectedPlan.key, item.line, item.text)}
                                {...stylex.props(s.taskRow, iIdx > 0 && s.taskDivider, focused && s.taskRowFocused)}
                              >
                                <PlanCheckbox
                                  checked={item.checked}
                                  label={item.text}
                                  onToggle={() => togglePlanTask(selectedPlan.key, item.line, item.text)}
                                />
                                <span {...stylex.props(s.taskText, item.checked && s.taskTextDone)}>
                                  <InlineMarkdown text={item.text} />
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      );
                    })}

                    <div {...stylex.props(s.kbdHint)}>
                      <span {...stylex.props(s.kbdPair)}>
                        <kbd {...stylex.props(ui.kbd)}>J</kbd>
                        <kbd {...stylex.props(ui.kbd)}>K</kbd> focus
                      </span>
                      <span {...stylex.props(s.kbdPair)}>
                        <kbd {...stylex.props(ui.kbd)}>X</kbd> toggle
                      </span>
                      <span {...stylex.props(s.kbdPair)}>
                        <kbd {...stylex.props(ui.kbd)}>[</kbd>
                        <kbd {...stylex.props(ui.kbd)}>]</kbd> week
                      </span>
                      <span {...stylex.props(s.kbdPair)}>
                        <kbd {...stylex.props(ui.kbd)}>T</kbd> this week
                      </span>
                    </div>
                  </div>
                </>
              ) : (
                <div {...stylex.props(ui.cardBody, ui.empty)}>
                  <ListTodo size={22} strokeWidth={1.6} style={{ opacity: 0.5 }} />
                  <p style={{ margin: 0 }}>
                    {mode === "assignment" ? "This plan no longer exists." : "No plan for this week yet."}
                  </p>
                  {mode === "weekly" ? (
                    <AskChip
                      align="center"
                      line={subject === currentWeek ? "Plan my week." : `Plan the week of ${formatWeekRange(subject)}.`}
                    />
                  ) : null}
                </div>
              )}
            </motion.section>
          </AnimatePresence>
        </div>

        <aside {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardHeadRow)}>
            <h2 {...stylex.props(ui.cardTitle)}>All plans</h2>
            <span {...stylex.props(ui.muted, ui.small, ui.tabular)}>
              {plans.length}
            </span>
          </div>
          <div {...stylex.props(ui.cardBody)}>
            {plans.length === 0 ? (
              <div {...stylex.props(ui.empty)}>No plans yet.</div>
            ) : (
              <ul {...stylex.props(s.railList)}>
                {plans.map((p) => {
                  const isWeekly = p.kind === "weekly";
                  const active = p.key === activeKey;
                  const doneAll = p.total > 0 && p.done === p.total;
                  const label = isWeekly
                    ? `${labelForIsoWeek(p.subject, currentWeek)} · ${formatWeekRange(p.subject)}`
                    : p.title;
                  return (
                    <li key={p.key}>
                      <button
                        type="button"
                        data-plan-switch={p.key}
                        onClick={() => switchTo(p.kind, p.subject, 0)}
                        {...stylex.props(s.railItem, active && s.railItemActive)}
                      >
                        {doneAll ? (
                          <CheckCircle2 size={15} strokeWidth={1.8} {...stylex.props(ui.successText)} style={{ flexShrink: 0 }} />
                        ) : isWeekly ? (
                          <Calendar size={15} strokeWidth={1.6} style={{ opacity: 0.65, flexShrink: 0 }} />
                        ) : (
                          <ListTodo size={15} strokeWidth={1.6} style={{ opacity: 0.65, flexShrink: 0 }} />
                        )}
                        {p.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{p.course}</span> : null}
                        <span {...stylex.props(ui.truncate)}>{label}</span>
                        {p.total > 0 ? (
                          <span {...stylex.props(s.railRatio)}>
                            {p.done}/{p.total}
                          </span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>
      </div>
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
