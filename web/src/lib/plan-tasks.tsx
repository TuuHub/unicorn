"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, CircleDashed, LoaderCircle } from "lucide-react";
import { colors, radii } from "@/styles/tokens.stylex";
import type { MeBlock, TaskStatus } from "@/types";

export interface PlanTask {
  line: number;
  text: string;
  label: string;
  course: string | null;
  day: string | null;
  status: TaskStatus;
}

const COURSE_RE = /^\s*([A-Z]{3,4}\d{4})\b[\s:—-]*/;
const MD_STRIP_RE = /[*_`]/g;

/** A plan's tasks as cards, each remembering the day heading it sat under. */
export function tasksOf(blocks: MeBlock[]): PlanTask[] {
  const tasks: PlanTask[] = [];
  let day: string | null = null;
  for (const block of blocks) {
    if (block.type === "heading") day = block.text.replace(MD_STRIP_RE, "");
    if (block.type !== "tasks") continue;
    for (const { line, status, text } of block.items) {
      const clean = text.replace(MD_STRIP_RE, "");
      const unit = clean.match(COURSE_RE);
      tasks.push({ line, status, text, label: unit ? clean.slice(unit[0].length) : clean, course: unit?.[1] ?? null, day });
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

export const StatusGlyph = React.memo(function StatusGlyph({ status, pop = false }: { status: TaskStatus; pop?: boolean }) {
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
