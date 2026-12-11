"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, CircleDashed, LoaderCircle } from "lucide-react";
import { colors, radii } from "@/styles/tokens.stylex";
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

const COURSE_RE = /^\s*([A-Z]{3,4}\d{4})\b[\s:—-]*/;
const MD_STRIP_RE = /[*_`]/g;

/** Flattens a plan into cards, remembering which day heading each task sat under. */
export function tasksOf(plan: SerializedPlan): Task[] {
  const tasks: Task[] = [];
  let day: string | null = null;
  for (const block of plan.blocks) {
    if (block.type === "heading") day = block.text.replace(MD_STRIP_RE, "");
    if (block.type !== "tasks") continue;
    for (const item of block.items) {
      const clean = item.text.replace(MD_STRIP_RE, "");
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
});

export const StatusGlyph = React.memo(function StatusGlyph({ status, pop = false }: { status: PlanTaskStatus; pop?: boolean }) {
  if (status === "done") {
    return (
      <span {...stylex.props(s.glyphDone, pop && s.pop)} aria-hidden="true">
        <Check size={9} strokeWidth={3.25} />
      </span>
    );
  }
  if (status === "doing") return <LoaderCircle size={15} strokeWidth={2} {...stylex.props(s.glyphDoing)} aria-hidden="true" />;
  return <CircleDashed size={15} strokeWidth={1.75} {...stylex.props(s.glyphTodo)} aria-hidden="true" />;
});
