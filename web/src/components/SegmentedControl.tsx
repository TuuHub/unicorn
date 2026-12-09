"use client";

import React, { useId } from "react";
import * as stylex from "@stylexjs/stylex";
import { motion } from "motion/react";
import { SPRING_SNAPPY } from "@/lib/motion";
import { colors, radii } from "@/styles/tokens.stylex";

const s = stylex.create({
  group: {
    display: "inline-flex",
    alignItems: "center",
    gap: 1,
    padding: 2,
    borderRadius: radii.sm,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    flexWrap: "wrap",
    maxWidth: "100%",
  },
  btn: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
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
    whiteSpace: "nowrap",
    transitionProperty: "color",
    transitionDuration: "120ms",
    zIndex: 1,
  },
  btnActive: {
    color: colors.fg,
  },
  thumb: {
    position: "absolute",
    inset: 0,
    borderRadius: radii.xs,
    backgroundColor: colors.segActive,
    boxShadow: "0 1px 2px rgba(0,0,0,0.06)",
    zIndex: -1,
  },
  count: {
    fontSize: 11,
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
}: {
  options: SegmentOption<T>[];
  value: T;
  onChange: (next: T) => void;
  layoutKey?: string;
  ariaLabel?: string;
}) {
  const autoId = useId();
  const groupId = layoutKey ?? autoId;
  return (
    <div {...stylex.props(s.group)} role="tablist" aria-label={ariaLabel}>
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            {...stylex.props(s.btn, active && s.btnActive)}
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
