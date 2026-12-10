"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  type CollisionDetection,
  type DragOverEvent,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import * as stylex from "@stylexjs/stylex";
import { ArrowUpRight, Check, CircleDashed, Ellipsis, LoaderCircle } from "lucide-react";
import { AskChip } from "@/components/AskChip";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/Menu";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii } from "@/styles/tokens.stylex";
import { widget } from "@/styles/widget";
import { usePanel } from "@/store/PanelProvider";
import { dissolve, settle, wait } from "@/lib/dissolve";
import type { PlanTaskStatus, SerializedPlan } from "@/types";

export interface Task {
  id: string;
  line: number;
  text: string;
  label: string;
  course: string | null;
  day: string | null;
  status: PlanTaskStatus;
}

const COLUMNS: Array<{ status: PlanTaskStatus; title: string; hint: string }> = [
  { status: "todo", title: "Planned", hint: "Drag a task here to put it back." },
  { status: "doing", title: "In progress", hint: "Drag what you’re working on now here." },
  { status: "done", title: "Completed", hint: "Finished tasks land here." },
];

const COURSE_RE = /^\s*([A-Z]{3,4}\d{4})\b[\s:—-]*/;

/** Flattens a plan into cards, remembering which day heading each task sat under. */
export function tasksOf(plan: SerializedPlan): Task[] {
  const tasks: Task[] = [];
  let day: string | null = null;
  for (const block of plan.blocks) {
    if (block.type === "heading") day = block.text.replace(/[*_`]/g, "");
    if (block.type !== "tasks") continue;
    for (const item of block.items) {
      const clean = item.text.replace(/[*_`]/g, "");
      const match = clean.match(COURSE_RE);
      tasks.push({
        id: `${plan.key}:${item.line}`,
        line: item.line,
        text: item.text,
        label: match ? clean.slice(match[0].length) : clean,
        course: match ? match[1] : plan.course,
        day,
        status: item.status ?? (item.checked ? "done" : "todo"),
      });
    }
  }
  return tasks;
}

const EASE = "cubic-bezier(0.23, 1, 0.32, 1)";

const popIn = stylex.keyframes({
  "0%": { transform: "scale(0.6)" },
  "60%": { transform: "scale(1.15)" },
  "100%": { transform: "scale(1)" },
});

const s = stylex.create({
  board: {
    flex: 1,
    display: "grid",
    // Three columns when the widget is wide enough, stacked when it is not; no breakpoint to keep in sync.
    gridTemplateColumns: "repeat(auto-fit, minmax(224px, 1fr))",
    alignItems: "stretch",
    gap: 6,
  },
  // Each column is its own white inset on the widget's grey tray.
  column: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    minWidth: 0,
    minHeight: 168,
    paddingTop: 10,
    paddingBottom: 8,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: radii.lg,
    backgroundColor: colors.inset,
    boxShadow: colors.shadowCard,
    transitionProperty: "box-shadow",
    transitionDuration: "150ms",
  },
  // While a card is over a column, the column's edge darkens to show where it will land.
  columnOver: {
    boxShadow: `0 0 0 1.5px ${colors.fg}`,
  },
  columnHead: {
    display: "flex",
    alignItems: "center",
    gap: 7,
    paddingTop: 2,
    paddingBottom: 8,
    marginBottom: 2,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  columnTitle: {
    margin: 0,
    fontSize: 13,
    fontWeight: 500,
    color: colors.fg,
  },
  count: {
    fontFamily: fonts.mono,
    fontSize: 12,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  hint: {
    flex: 1,
    display: "grid",
    placeItems: "center",
    margin: 0,
    paddingTop: 20,
    paddingBottom: 20,
    paddingLeft: 12,
    paddingRight: 12,
    color: colors.faint,
    fontSize: 12,
    textAlign: "center",
    textWrap: "pretty",
  },
  card: {
    position: "relative",
    display: "flex",
    alignItems: "flex-start",
    gap: 8,
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 6,
    paddingRight: 6,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.control },
    cursor: { default: "grab", ":active": "grabbing" },
    touchAction: "manipulation",
    transitionProperty: "background-color, box-shadow",
    transitionDuration: "150ms",
    transitionTimingFunction: EASE,
    outline: "none",
  },
  cardFocus: {
    boxShadow: { ":focus-visible": `0 0 0 2px ${colors.fg}` },
  },
  // The slot the card will drop into: same size, no content, so nothing around it moves.
  cardSlot: {
    backgroundColor: colors.surface3,
    boxShadow: "none",
    visibility: "visible",
  },
  hidden: {
    visibility: "hidden",
  },
  cardLifted: {
    cursor: "grabbing",
    boxShadow: colors.shadowFloat,
  },
  iconBtn: {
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
    color: { default: colors.muted, ":hover": colors.fg },
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
    transitionProperty: "background-color, color, opacity",
    transitionDuration: "120ms",
  },
  text: {
    flex: 1,
    minWidth: 0,
  },
  label: {
    margin: 0,
    fontSize: 13,
    lineHeight: "19px",
    color: colors.fg,
    textWrap: "pretty",
    overflowWrap: "anywhere",
  },
  labelDone: {
    color: colors.muted,
    textDecorationLine: "line-through",
    textDecorationColor: colors.faint,
  },
  meta: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    marginTop: 3,
    marginBottom: 0,
    fontSize: 12,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  grip: {
    flexShrink: 0,
    marginTop: 3,
    color: colors.faint,
  },
  pop: {
    animationName: popIn,
    animationDuration: "260ms",
    animationTimingFunction: EASE,
  },
  glyphDone: {
    display: "grid",
    placeItems: "center",
    width: 15,
    height: 15,
    borderRadius: radii.pill,
    backgroundColor: colors.success,
    color: colors.surface,
    flexShrink: 0,
  },
  glyphDoing: { color: colors.warning, flexShrink: 0 },
  glyphTodo: { color: colors.faint, flexShrink: 0 },
  empty: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingTop: 36,
    paddingBottom: 36,
    paddingLeft: 24,
    paddingRight: 24,
    textAlign: "center",
  },
  emptyText: {
    margin: 0,
    maxWidth: 340,
    fontSize: 13,
    color: colors.muted,
    textWrap: "pretty",
  },
});

export function StatusGlyph({ status, pop = false }: { status: PlanTaskStatus; pop?: boolean }) {
  if (status === "done") {
    return (
      <span {...stylex.props(s.glyphDone, pop && s.pop)}>
        <Check size={9} strokeWidth={3.25} />
      </span>
    );
  }
  if (status === "doing") return <LoaderCircle size={15} strokeWidth={2} {...stylex.props(s.glyphDoing)} />;
  return <CircleDashed size={15} strokeWidth={1.75} {...stylex.props(s.glyphTodo)} />;
}

function TaskCard({
  task,
  onMove,
  landed = false,
  overlay = false,
}: {
  task: Task;
  onMove: (task: Task, status: PlanTaskStatus) => void;
  landed?: boolean;
  overlay?: boolean;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: task.id, data: { task }, disabled: overlay });
  const el = useRef<HTMLDivElement | null>(null);
  const [finishing, setFinishing] = useState(false);
  useEffect(() => {
    if (landed) settle(el.current);
  }, [landed]);

  // Finishing from the card: the tick pops, the card folds away, and it reappears under Completed.
  const toggle = async () => {
    if (task.status === "done") return onMove(task, "todo");
    setFinishing(true);
    await wait(220);
    await dissolve(el.current, 6);
    onMove(task, "done");
  };
  const shown: PlanTaskStatus = finishing ? "done" : task.status;
  // Clicks on the card's own buttons must not start a drag.
  const stop = { onPointerDown: (e: React.SyntheticEvent) => e.stopPropagation(), onKeyDown: (e: React.SyntheticEvent) => e.stopPropagation() };
  return (
    <div
      ref={(node) => {
        el.current = node;
        if (!overlay) setNodeRef(node);
      }}
      data-task-card=""
      {...(overlay ? {} : attributes)}
      {...(overlay ? {} : listeners)}
      aria-roledescription="draggable task"
      {...stylex.props(s.card, s.cardFocus, isDragging && !overlay && s.cardSlot, overlay && s.cardLifted)}
    >
      <button
        type="button"
        {...stop}
        onClick={() => void toggle()}
        aria-label={task.status === "done" ? `Mark "${task.label}" not done` : `Mark "${task.label}" done`}
        title={task.status === "done" ? "Mark not done" : "Mark done"}
        {...stylex.props(s.iconBtn, isDragging && !overlay && s.hidden)}
      >
        <StatusGlyph status={shown} pop={finishing} />
      </button>
      <div {...stylex.props(s.text, isDragging && !overlay && s.hidden)}>
        <p {...stylex.props(s.label, shown === "done" && s.labelDone)}>{task.label}</p>
        {task.course || task.day ? (
          <p {...stylex.props(s.meta)}>
            {task.course ? <span>{task.course}</span> : null}
            {task.course && task.day ? <span aria-hidden="true">·</span> : null}
            {task.day ? <span>{task.day}</span> : null}
          </p>
        ) : null}
      </div>
      {overlay ? null : (
        <Menu>
          <MenuTrigger {...stop} aria-label={`Move "${task.label}"`} title="Move to…" data-reveal="" {...stylex.props(s.iconBtn, isDragging && s.hidden)}>
            <Ellipsis size={15} />
          </MenuTrigger>
          <MenuPopup align="end">
            {COLUMNS.filter((c) => c.status !== task.status).map((c) => (
              <MenuItem key={c.status} onClick={() => onMove(task, c.status)}>
                <StatusGlyph status={c.status} />
                Move to {c.title}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}

function Column({
  status,
  title,
  hint,
  tasks,
  landed,
  onMove,
}: {
  status: PlanTaskStatus;
  title: string;
  hint: string;
  tasks: Task[];
  landed: string | null;
  onMove: (task: Task, status: PlanTaskStatus) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  return (
    <section ref={setNodeRef} aria-label={`${title}, ${tasks.length} task${tasks.length === 1 ? "" : "s"}`} {...stylex.props(s.column, isOver && s.columnOver)}>
      <header {...stylex.props(s.columnHead)}>
        <StatusGlyph status={status} />
        <h3 {...stylex.props(s.columnTitle)}>{title}</h3>
        <span {...stylex.props(s.count)}>{tasks.length}</span>
      </header>
      {tasks.length === 0 ? (
        <p {...stylex.props(s.hint)}>{hint}</p>
      ) : (
        tasks.map((task) => <TaskCard key={task.id} task={task} onMove={onMove} landed={landed === task.id} />)
      )}
    </section>
  );
}

// The pointer decides the column; fall back to overlap for keyboard drags, which have no pointer.
const collide: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : rectIntersection(args);
};

/** This week's plan as three columns: Planned, In progress, Completed. Drag a card, or use its menu. */
export function PlanBoard({ plan, editing = false }: { plan: SerializedPlan | null; editing?: boolean }) {
  const { setPlanTaskStatus } = usePanel();
  const [active, setActive] = useState<Task | null>(null);
  // While dragging, the card already sits in the column under the pointer, so the drop lands
  // where the slot is and nothing has to fly back across the board.
  const [preview, setPreview] = useState<PlanTaskStatus | null>(null);
  const [landed, setLanded] = useState<string | null>(null);
  const base = useMemo(() => (plan ? tasksOf(plan) : []), [plan]);
  const tasks = useMemo(
    () => (active && preview ? base.map((t) => (t.id === active.id ? { ...t, status: preview } : t)) : base),
    [base, active, preview],
  );
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
    useSensor(KeyboardSensor),
  );

  const move = (task: Task, status: PlanTaskStatus, animate = true) => {
    if (!plan || task.status === status) return;
    setPlanTaskStatus(plan.key, task.line, task.text, status);
    if (animate) setLanded(task.id);
  };

  const onDragStart = (event: DragStartEvent) => {
    setLanded(null);
    setActive((event.active.data.current as { task: Task } | undefined)?.task ?? null);
  };
  const onDragOver = (event: DragOverEvent) => {
    const target = event.over?.id as PlanTaskStatus | undefined;
    if (target) setPreview(target);
  };
  const onDragEnd = (event: DragEndEvent) => {
    // The card's own data follows the preview column, so read the status it had before the drag.
    const task = base.find((t) => t.id === event.active.id);
    const target = (event.over?.id as PlanTaskStatus | undefined) ?? preview;
    if (task && target) move(task, target, false);
    setActive(null);
    setPreview(null);
  };
  const onDragCancel = () => {
    setActive(null);
    setPreview(null);
  };

  const done = base.filter((t) => t.status === "done").length;
  const doing = base.filter((t) => t.status === "doing").length;

  return (
    <div {...stylex.props(widget.root, editing && widget.dim)}>
      <div {...stylex.props(widget.head)}>
        <div {...stylex.props(widget.titleRow)}>
          <h2 {...stylex.props(widget.title)}>This week’s plan</h2>
          {plan ? (
            <span {...stylex.props(widget.meta)}>
              <span {...stylex.props(widget.num)}>{done}</span> of <span {...stylex.props(widget.num)}>{base.length}</span> done
              {doing ? (
                <>
                  {" · "}
                  <span {...stylex.props(widget.num)}>{doing}</span> in progress
                </>
              ) : null}
            </span>
          ) : null}
        </div>
        <Link href="/panel/plans/" {...stylex.props(ui.moreLink)}>
          <span>Full plan</span>
          <ArrowUpRight size={12} strokeWidth={1.7} />
        </Link>
      </div>
      {!plan ? (
        <div {...stylex.props(widget.body, s.empty)}>
          <p {...stylex.props(s.emptyText)}>No plan for this week yet. Ask your agent to write one from your deadlines.</p>
          <AskChip align="center" line="Plan my week." />
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={collide}
          onDragStart={onDragStart}
          onDragOver={onDragOver}
          onDragEnd={onDragEnd}
          onDragCancel={onDragCancel}
        >
          <div {...stylex.props(s.board)}>
            {COLUMNS.map((c) => (
              <Column key={c.status} {...c} tasks={tasks.filter((t) => t.status === c.status)} landed={landed} onMove={move} />
            ))}
          </div>
          <DragOverlay dropAnimation={{ duration: 200, easing: EASE }}>{active ? <TaskCard task={active} onMove={move} overlay /> : null}</DragOverlay>
        </DndContext>
      )}
    </div>
  );
}
