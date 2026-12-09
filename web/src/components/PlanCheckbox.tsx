"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { motion } from "motion/react";
import { SPRING_CHECK } from "@/lib/motion";
import { colors } from "@/styles/tokens.stylex";

const s = stylex.create({
  box: {
    flexShrink: 0,
    display: "grid",
    placeItems: "center",
    padding: 0,
    borderWidth: 0,
    backgroundColor: colors.surface,
    boxShadow: {
      default: `inset 0 0 0 1.75px ${colors.faint}`,
      ":hover": `inset 0 0 0 1.75px ${colors.fg}`,
    },
    color: colors.accentFg,
    cursor: "pointer",
    transitionProperty: "background-color, box-shadow",
    transitionDuration: "140ms",
  },
  md: {
    width: 19,
    height: 19,
    borderRadius: 6,
    marginTop: 1,
  },
  sm: {
    width: 17,
    height: 17,
    borderRadius: 5,
  },
  checked: {
    backgroundColor: {
      default: colors.accent,
      ":hover": colors.accentHover,
    },
    boxShadow: "none",
  },
});

export function PlanCheckbox({
  checked,
  onToggle,
  label,
  size = "md",
}: {
  checked: boolean;
  onToggle: () => void;
  label: string;
  size?: "sm" | "md";
}) {
  const iconSize = size === "sm" ? 11 : 12;
  return (
    <motion.button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={`${checked ? "Untick" : "Tick"}: ${label}`}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      whileTap={{ scale: 0.86 }}
      animate={checked ? { scale: [0.9, 1.09, 1] } : { scale: 1 }}
      transition={SPRING_CHECK}
      {...stylex.props(s.box, size === "sm" ? s.sm : s.md, checked && s.checked)}
    >
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <motion.path
          d="M5 12.5 9.5 17 19 7.5"
          initial={false}
          animate={{ pathLength: checked ? 1 : 0, opacity: checked ? 1 : 0 }}
          transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
        />
      </svg>
    </motion.button>
  );
}
