"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { ArrowUpRight, Check, CircleDashed, Ellipsis, LoaderCircle } from "lucide-react";
import { AskChip } from "@/components/AskChip";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/Menu";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii, text, leading } from "@/styles/tokens.stylex";
import { widget } from "@/styles/widget";
import { usePanel } from "@/store/PanelProvider";
import { dissolve, settle, wait } from "@/lib/dissolve";
import { reducedMotion, usePointerDrag, zoneAt, type DragLift, type DragPoint } from "@/lib/pointer-drag";
import type { PlanTaskStatus, SerializedPlan } from "@/types";
import { atLeast, useFit } from "@/lib/widget-fit";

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
  { status: "doing", title: "In progress", hint: "Drag what you’re working on here, or click a task and choose In progress." },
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
const DROP_ATTR = "data-drop-status";

const popIn = stylex.keyframes({
  "0%": { transform: "scale(0.6)" },
  "60%": { transform: "scale(1.15)" },
  "100%": { transform: "scale(1)" },
});

// The picked-up card grows a little and casts a shadow as it leaves the column.
const liftIn = stylex.keyframes({
  "0%": { transform: "scale(1)", boxShadow: "0 0 0 0 rgba(0,0,0,0)" },
  "100%": { transform: "scale(1.03)" },
});

const s = stylex.create({
  board: {
    flex: 1,
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    alignItems: "stretch",
    gap: 6,
  },
  // Compact and Narrow: one column at a time, picked by tabs that are also drop targets.
  boardOne: {
    gridTemplateColumns: "minmax(0, 1fr)",
  },
  tabs: {
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: 2,
    padding: 2,
    marginBottom: 6,
    borderRadius: radii.md,
    backgroundColor: colors.control,
  },
  tab: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minWidth: 0,
    height: 30,
    paddingLeft: 6,
    paddingRight: 6,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: "transparent",
    color: { default: colors.muted, ":hover": colors.fg },
    fontFamily: fonts.sans,
    fontSize: text.small,
    fontWeight: 500,
    whiteSpace: "nowrap",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
    transitionProperty: "background-color, box-shadow",
    transitionDuration: "120ms",
  },
  tabOn: {
    backgroundColor: colors.segActive,
    color: colors.fg,
    boxShadow: "0 1px 2px rgba(0,0,0,0.08)",
  },
  // A card dragged over a tab: it lands in that column.
  tabOver: {
    boxShadow: `inset 0 0 0 1.5px ${colors.fg}`,
  },
  tabLabel: {
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  tabCount: {
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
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
    fontSize: text.small,
    fontWeight: 500,
    color: colors.fg,
  },
  count: {
    fontSize: text.caption,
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
    fontSize: text.caption,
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
    cursor: "grab",
    // Pan and pinch still work over a card; a held press becomes the drag.
    touchAction: "manipulation",
    userSelect: "none",
    WebkitUserSelect: "none",
    WebkitTapHighlightColor: "transparent",
    transitionProperty: "background-color, box-shadow, transform",
    transitionDuration: "150ms",
    transitionTimingFunction: EASE,
    outline: "none",
  },
  // A finger is holding the card: it sinks a little, so the student knows to keep holding.
  cardArmed: {
    transform: "scale(0.98)",
    backgroundColor: colors.control,
    transitionDuration: "220ms",
  },
  // The hole the card left: same size, no content, so nothing around it moves.
  cardHole: {
    backgroundColor: { default: colors.surface2, ":hover": colors.surface2 },
    boxShadow: `inset 0 0 0 1px ${colors.separator}`,
  },
  hidden: {
    visibility: "hidden",
  },
  // Where the card will land in the column under the pointer.
  slot: {
    flexShrink: 0,
    borderRadius: radii.sm,
    backgroundColor: colors.surface3,
  },
  ghost: {
    position: "fixed",
    zIndex: 80,
    pointerEvents: "none",
    margin: 0,
    willChange: "transform",
  },
  ghostCard: {
    backgroundColor: { default: colors.float, ":hover": colors.float },
    boxShadow: colors.shadowFloat,
    cursor: "grabbing",
    transform: "scale(1.03)",
    animationName: liftIn,
    animationDuration: "160ms",
    animationTimingFunction: EASE,
  },
  iconBtn: {
    flexShrink: 0,
    display: "grid",
    placeItems: "center",
    width: 24,
    height: 24,
    marginTop: -2,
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
  // A bigger target for the menu where there is no mouse.
  iconBtnTouch: {
    width: { default: 24, "@media (hover: none)": 32 },
    height: { default: 24, "@media (hover: none)": 32 },
    marginTop: { default: -2, "@media (hover: none)": -6 },
    marginRight: { default: 0, "@media (hover: none)": -4 },
  },
  text: {
    flex: 1,
    minWidth: 0,
  },
  label: {
    margin: 0,
    fontSize: text.small,
    lineHeight: leading.small,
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
    fontSize: text.caption,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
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
  menuLabel: {
    paddingTop: 4,
    paddingBottom: 4,
    paddingLeft: 8,
    paddingRight: 8,
    fontFamily: fonts.sans,
    fontSize: text.caption,
    color: colors.muted,
  },
  menuCheck: {
    marginLeft: "auto",
    color: colors.fg,
  },
  menuName: {
    flex: 1,
  },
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
    fontSize: text.small,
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

/** What a card shows: its status, its words and where it came from. The board and the drag ghost share it. */
function CardFace({ task, shown }: { task: Task; shown: PlanTaskStatus }) {
  return (
    <div {...stylex.props(s.text)}>
      <p {...stylex.props(s.label, shown === "done" && s.labelDone)}>{task.label}</p>
      {task.course || task.day ? (
        <p {...stylex.props(s.meta)}>
          {task.course ? <span>{task.course}</span> : null}
          {task.course && task.day ? <span aria-hidden="true">·</span> : null}
          {task.day ? <span>{task.day}</span> : null}
        </p>
      ) : null}
    </div>
  );
}

interface DragApi {
  lift: (task: Task, lift: DragLift) => void;
  move: (point: DragPoint) => void;
  drop: (point: DragPoint) => void;
  cancel: () => void;
}

function TaskCard({
  task,
  onMove,
  drag,
  isHole,
  landed,
}: {
  task: Task;
  onMove: (task: Task, status: PlanTaskStatus) => void;
  drag: DragApi;
  isHole: boolean;
  landed: boolean;
}) {
  const el = useRef<HTMLDivElement | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [armed, setArmed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    if (landed) settle(el.current);
  }, [landed]);

  const dragRef = usePointerDrag<HTMLDivElement>({
    onArm: setArmed,
    onLift: (lift) => {
      setMenuOpen(false);
      drag.lift(task, lift);
    },
    onMove: drag.move,
    onDrop: drag.drop,
    onCancel: drag.cancel,
  });

  const setRef = useCallback(
    (node: HTMLDivElement | null) => {
      el.current = node;
      dragRef(node);
    },
    [dragRef],
  );

  // Finishing from the card: the tick pops, the card folds away, and it reappears under Completed.
  const toggle = async () => {
    if (task.status === "done") return onMove(task, "todo");
    setFinishing(true);
    await wait(220);
    await dissolve(el.current, 6);
    onMove(task, "done");
  };
  const shown: PlanTaskStatus = finishing ? "done" : task.status;
  return (
    <div
      ref={setRef}
      data-task-card=""
      data-task-id={task.id}
      // A tap or click that did not drag opens the status menu: the way to move a card without dragging.
      onClick={(e) => {
        if ((e.target as Element).closest("button, [role=menu]")) return;
        setMenuOpen(true);
      }}
      title="Drag to another column, or click to choose a status"
      {...stylex.props(s.card, armed && s.cardArmed, isHole && s.cardHole)}
    >
      <button
        type="button"
        onClick={() => void toggle()}
        aria-label={task.status === "done" ? `Mark "${task.label}" not done` : `Mark "${task.label}" done`}
        title={task.status === "done" ? "Mark not done" : "Mark done"}
        {...stylex.props(s.iconBtn, isHole && s.hidden)}
      >
        <StatusGlyph status={shown} pop={finishing} />
      </button>
      <div {...stylex.props(s.text, isHole && s.hidden)}>
        <CardFace task={task} shown={shown} />
      </div>
      <Menu open={menuOpen} onOpenChange={setMenuOpen}>
        <MenuTrigger aria-label={`Status of "${task.label}"`} title="Choose a status" data-reveal="dim" {...stylex.props(s.iconBtn, s.iconBtnTouch, isHole && s.hidden)}>
          <Ellipsis size={15} />
        </MenuTrigger>
        <MenuPopup align="end">
          <div {...stylex.props(s.menuLabel)}>Move to</div>
          {COLUMNS.map((c) => (
            <MenuItem key={c.status} onClick={() => onMove(task, c.status)}>
              <StatusGlyph status={c.status} />
              <span {...stylex.props(s.menuName)}>{c.title}</span>
              {c.status === task.status ? <Check size={13} strokeWidth={2} aria-label="Current" {...stylex.props(s.menuCheck)} /> : null}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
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
  drag,
  holeId,
  over,
  slot,
  headless = false,
}: {
  /** Under tabs, the tab already names the column. */
  headless?: boolean;
  status: PlanTaskStatus;
  title: string;
  hint: string;
  tasks: Task[];
  landed: string | null;
  onMove: (task: Task, status: PlanTaskStatus) => void;
  drag: DragApi;
  holeId: string | null;
  over: boolean;
  /** Where a card from another column would land here, and how tall it is. */
  slot: { index: number; height: number } | null;
}) {
  const rows: React.ReactNode[] = tasks.map((task) => (
    <TaskCard key={task.id} task={task} onMove={onMove} drag={drag} isHole={holeId === task.id} landed={landed === task.id} />
  ));
  if (slot) rows.splice(slot.index, 0, <div key="slot" data-drop-slot="" aria-hidden="true" style={{ height: slot.height }} {...stylex.props(s.slot)} />);
  return (
    <section
      {...{ [DROP_ATTR]: status }}
      aria-label={`${title}, ${tasks.length} task${tasks.length === 1 ? "" : "s"}`}
      {...stylex.props(s.column, over && s.columnOver)}
    >
      {headless ? null : (
        <header {...stylex.props(s.columnHead)}>
          <StatusGlyph status={status} />
          <h3 {...stylex.props(s.columnTitle)}>{title}</h3>
          <span {...stylex.props(s.count)}>{tasks.length}</span>
        </header>
      )}
      {tasks.length === 0 && !slot ? <p {...stylex.props(s.hint)}>{hint}</p> : rows}
    </section>
  );
}

interface Lifted {
  task: Task;
  over: PlanTaskStatus | null;
  rect: { left: number; top: number; width: number; height: number };
  /** The grabbed point inside the card, so the card does not jump to the pointer. */
  grab: { x: number; y: number };
}

/** This week's plan as three columns: Planned, In progress, Completed. Drag a card, or tap it and pick a column. */
export function PlanBoard({ plan, editing = false }: { plan: SerializedPlan | null; editing?: boolean }) {
  const { setPlanTaskStatus } = usePanel();
  const [lifted, setLifted] = useState<Lifted | null>(null);
  const [landed, setLanded] = useState<string | null>(null);
  const liftedRef = useRef<Lifted | null>(null);
  liftedRef.current = lifted;
  const ghost = useRef<HTMLDivElement | null>(null);
  const settling = useRef(false);
  const tasks = useMemo(() => (plan ? tasksOf(plan) : []), [plan]);

  const move = useCallback(
    (task: Task, status: PlanTaskStatus, animate = true) => {
      if (!plan || task.status === status) return;
      setPlanTaskStatus(plan.key, task.line, task.text, status);
      if (animate) setLanded(task.id);
    },
    [plan, setPlanTaskStatus],
  );

  const place = (point: DragPoint) => {
    const cur = liftedRef.current;
    if (!cur || !ghost.current) return;
    ghost.current.style.transform = `translate3d(${point.x - cur.grab.x - cur.rect.left}px, ${point.y - cur.grab.y - cur.rect.top}px, 0)`;
  };

  // Flies the ghost onto `target` (the slot, or the hole it came from) before the board changes under it.
  const flyTo = async (target: Element | null) => {
    const cur = liftedRef.current;
    const node = ghost.current;
    if (!cur || !node || !target || reducedMotion()) return;
    const to = target.getBoundingClientRect();
    const from = node.style.transform;
    const end = `translate3d(${to.left - cur.rect.left}px, ${to.top - cur.rect.top}px, 0)`;
    node.style.transform = end;
    await node.animate([{ transform: from }, { transform: end }], { duration: 180, easing: EASE }).finished.catch(() => undefined);
  };

  const drag: DragApi = {
    lift: (task, l) => {
      if (settling.current) return;
      const box = l.element.getBoundingClientRect();
      setLanded(null);
      setLifted({
        task,
        over: task.status,
        rect: { left: box.left, top: box.top, width: box.width, height: box.height },
        grab: { x: l.originX - box.left, y: l.originY - box.top },
      });
      // Phones that can, tick once so the lift is felt as well as seen.
      if (l.pointerType === "touch") navigator.vibrate?.(8);
    },
    move: (point) => {
      const cur = liftedRef.current;
      if (!cur) return;
      place(point);
      const zone = zoneAt(point, DROP_ATTR, ghost.current) as PlanTaskStatus | null;
      if (zone && zone !== cur.over) setLifted({ ...cur, over: zone });
    },
    drop: async (point) => {
      const cur = liftedRef.current;
      if (!cur) return;
      const target = (zoneAt(point, DROP_ATTR, ghost.current) as PlanTaskStatus | null) ?? cur.over;
      settling.current = true;
      const into = target && target !== cur.task.status;
      await flyTo(into ? document.querySelector("[data-drop-slot]") : document.querySelector(`[data-task-id="${CSS.escape(cur.task.id)}"]`));
      if (into && target) move(cur.task, target, false);
      setLifted(null);
      settling.current = false;
    },
    cancel: async () => {
      const cur = liftedRef.current;
      if (!cur) return;
      settling.current = true;
      await flyTo(document.querySelector(`[data-task-id="${CSS.escape(cur.task.id)}"]`));
      setLifted(null);
      settling.current = false;
    },
  };

  // The ghost starts exactly over the card it came from.
  useEffect(() => {
    if (lifted && ghost.current && !ghost.current.style.transform) ghost.current.style.transform = "translate3d(0,0,0)";
  }, [lifted]);

  const done = tasks.filter((t) => t.status === "done").length;
  const doing = tasks.filter((t) => t.status === "doing").length;
  const fit = useFit();
  const tabbed = !atLeast(fit, "m");
  const [tab, setTab] = useState<PlanTaskStatus | null>(null);
  // In progress first when something is, else what is planned.
  const shownTab: PlanTaskStatus = tab ?? (doing ? "doing" : "todo");
  const host = typeof document === "undefined" ? null : (document.querySelector("[data-panel-root]") ?? document.body);

  return (
    <div {...stylex.props(widget.root, editing && widget.dim)}>
      <div {...stylex.props(widget.head)}>
        <div {...stylex.props(widget.titleRow)}>
          <h2 {...stylex.props(widget.title)}>This week’s plan</h2>
          {plan ? (
            <span {...stylex.props(widget.meta)}>
              <span {...stylex.props(widget.num)}>{done}</span> of <span {...stylex.props(widget.num)}>{tasks.length}</span> done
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
        <div {...stylex.props(widget.root)}>
          {tabbed ? (
            <div role="tablist" aria-label="Plan columns" {...stylex.props(s.tabs)}>
              {COLUMNS.map((c) => {
                const count = tasks.filter((t) => t.status === c.status).length;
                const on = shownTab === c.status;
                return (
                  <button
                    key={c.status}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    {...{ [DROP_ATTR]: c.status }}
                    onClick={() => setTab(c.status)}
                    {...stylex.props(s.tab, on && s.tabOn, lifted?.over === c.status && !on && s.tabOver)}
                  >
                    <StatusGlyph status={c.status} />
                    <span {...stylex.props(s.tabLabel)}>{c.status === "done" ? "Done" : c.title}</span>
                    <span {...stylex.props(s.tabCount)}>{count}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
          <div {...stylex.props(s.board, tabbed && s.boardOne)}>
            {COLUMNS.filter((c) => !tabbed || c.status === shownTab).map((c) => {
              const list = tasks.filter((t) => t.status === c.status);
              const over = lifted?.over === c.status;
              const slot =
                lifted && over && lifted.task.status !== c.status
                  ? { index: list.filter((t) => t.line < lifted.task.line).length, height: lifted.rect.height }
                  : null;
              return (
                <Column
                  key={c.status}
                  {...c}
                  tasks={list}
                  landed={landed}
                  onMove={move}
                  drag={drag}
                  holeId={lifted?.task.id ?? null}
                  over={over}
                  slot={slot}
                  headless={tabbed}
                />
              );
            })}
          </div>
        </div>
      )}
      {lifted && host
        ? createPortal(
            <div
              ref={ghost}
              aria-hidden="true"
              style={{ left: lifted.rect.left, top: lifted.rect.top, width: lifted.rect.width }}
              {...stylex.props(s.ghost)}
            >
              <div {...stylex.props(s.card, s.ghostCard)}>
                <span {...stylex.props(s.iconBtn)}>
                  <StatusGlyph status={lifted.task.status} />
                </span>
                <CardFace task={lifted.task} shown={lifted.task.status} />
                <span {...stylex.props(s.iconBtn)}>
                  <Ellipsis size={15} />
                </span>
              </div>
            </div>,
            host,
          )
        : null}
    </div>
  );
}
