"use client";

import React, { useRef } from "react";
import * as stylex from "@stylexjs/stylex";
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
    transitionProperty: "color, background-color, box-shadow",
    transitionDuration: "140ms",
    transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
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
    backgroundColor: colors.segActive,
    boxShadow: colors.shadowCard,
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
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = options.findIndex((o) => o.value === value);
    if (idx < 0 || options.length < 2) return;
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % options.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + options.length) % options.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = options.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      onChange(options[nextIdx].value);
      btnRefs.current[nextIdx]?.focus();
    }
  };

  return (
    <div {...stylex.props(s.group, fill && s.groupFill)} role="tablist" aria-label={ariaLabel} onKeyDown={handleKeyDown}>
      {options.map((opt, idx) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              btnRefs.current[idx] = el;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(opt.value)}
            {...stylex.props(s.btn, fill && s.btnFill, active && s.btnActive)}
          >
            {opt.icon}
            <span>{opt.label}</span>
            {opt.count !== undefined ? <span {...stylex.props(s.count)}>{opt.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
