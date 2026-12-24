"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { colors, radii } from "@/styles/tokens.stylex";

const s = stylex.create({
  track: {
    position: "relative",
    width: 34,
    height: 20,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    padding: 0,
    backgroundColor: colors.control,
    cursor: "pointer",
    flexShrink: 0,
    transitionProperty: "background-color, border-color",
    transitionDuration: "140ms",
  },
  trackOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  thumb: {
    position: "absolute",
    top: 2,
    left: 2,
    width: 14,
    height: 14,
    borderRadius: radii.pill,
    backgroundColor: colors.muted,
    display: "block",
    transform: "translateX(0) scale(0.84)",
    transitionProperty: "transform, background-color",
    transitionDuration: "160ms",
    transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
  },
  thumbOn: { backgroundColor: colors.accentFg, transform: "translateX(14px) scale(1)" },
});

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} {...stylex.props(s.track, checked && s.trackOn)}>
      <span {...stylex.props(s.thumb, checked && s.thumbOn)} />
    </button>
  );
}
