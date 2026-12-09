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
    gap: 2,
    padding: 3,
    borderRadius: radii.pill,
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
    paddingLeft: 11,
    paddingRight: 11,
    borderWidth: 0,
    borderRadius: radii.pill,
    backgroundColor: "transparent",
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    fontSize: 12.5,
    fontWeight: 500,
    cursor: "pointer",
    whiteSpace: "nowrap",
    transitionProperty: "color",
    transitionDuration: "140ms",
    zIndex: 1,
  },
  btnActive: {
    color: colors.fg,
  },
  thumb: {
    position: "absolute",
    inset: 0,
    borderRadius: radii.pill,
    backgroundColor: colors.segActive,
    boxShadow: colors.shadowCard,
    zIndex: -1,
  },
  count: {
    fontSize: 11,
    opacity: 0.7,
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
