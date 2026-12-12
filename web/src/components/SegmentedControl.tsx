"use client";

import React, { useId } from "react";
import * as stylex from "@stylexjs/stylex";
import { motion } from "motion/react";
import { SPRING_SNAPPY } from "@/lib/motion";
import { colors, radii, text } from "@/styles/tokens.stylex";

const s = stylex.create({
  group: {
    display: "inline-flex",
    alignItems: "center",
    gap: 1,
    padding: 2,
    borderRadius: radii.md,
    backgroundColor: colors.control,
    flexWrap: "wrap",
    maxWidth: "100%",
  },
  btn: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    height: 26,
    paddingLeft: 10,
    paddingRight: 10,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: "transparent",
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    fontSize: text.caption,
    fontWeight: 500,
    cursor: "pointer",
    whiteSpace: "nowrap",
    transitionProperty: "color",
    transitionDuration: "120ms",
    zIndex: 1,
  },
  // fill: the control spans its container and the segments share the width evenly, so a
  // stretched control never leaves an empty tail beside its last segment.
  groupFill: {
    display: "flex",
    width: "100%",
    flexWrap: "nowrap",
  },
  btnFill: {
    flex: "1 1 0",
    justifyContent: "center",
    minWidth: 0,
  },
  btnActive: {
    color: colors.fg,
  },
  thumb: {
    position: "absolute",
    inset: 0,
    borderRadius: radii.sm,
    backgroundColor: colors.segActive,
    boxShadow: colors.shadowCard,
    zIndex: -1,
  },
  count: {
    fontSize: text.caption,
    opacity: 0.65,
    fontVariantNumeric: "tabular-nums",
  },
});

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  icon?: React.ReactNode;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  layoutKey,
  ariaLabel,
  fill = false,
}: {
  options: SegmentOption<T>[];
  value: T;
  onChange: (next: T) => void;
  layoutKey?: string;
  ariaLabel?: string;
  fill?: boolean;
}) {
  const autoId = useId();
  const groupId = layoutKey ?? autoId;
  return (
    <div {...stylex.props(s.group, fill && s.groupFill)} role="tablist" aria-label={ariaLabel}>
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            {...stylex.props(s.btn, fill && s.btnFill, active && s.btnActive)}
          >
            {active ? (
              <motion.span layoutId={`seg-${groupId}`} transition={SPRING_SNAPPY} {...stylex.props(s.thumb)} aria-hidden="true" />
            ) : null}
            {opt.icon}
            <span>{opt.label}</span>
            {opt.count !== undefined ? <span {...stylex.props(s.count)}>{opt.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
