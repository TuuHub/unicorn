"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { colors, text } from "@/styles/tokens.stylex";

const s = stylex.create({
  dot: {
    display: "inline-block",
    width: 6,
    height: 6,
    borderRadius: 999,
    flexShrink: 0,
  },
  badge: {
    display: "block",
    flexShrink: 0,
    color: colors.fg,
    lineHeight: 0,
  },
  wordmark: {
    fontWeight: 600,
    fontSize: text.body,
    lineHeight: 1,
    letterSpacing: "-0.025em",
    color: colors.fg,
    userSelect: "none",
  },
});

export function UnicornHorn({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2.5 17.5 20a5.5 2 0 0 1-11 0Z" />
      <path d="M8.4 14.4q3.6 1.9 7.4-.6M10.1 9q2.2 1.2 4.3-.4" />
    </svg>
  );
}

/**
 * The Unicorn mark beside the wordmark: the same line horn as the favicon, in ink. Pass `xstyle`
 * to shift it so its foot sits on the wordmark's baseline.
 */
export const BrandBadge = React.memo(function BrandBadge({ size = 18, xstyle }: { size?: number; xstyle?: stylex.StyleXStyles }) {
  return (
    <span {...stylex.props(s.badge, xstyle)} aria-hidden="true">
      <UnicornHorn size={size} />
    </span>
  );
});

export function Wordmark() {
  return <span {...stylex.props(s.wordmark)}>Unicorn</span>;
}

export function SourceDot({ hue, size = 6 }: { hue: string; size?: number }) {
  return <span {...stylex.props(s.dot)} style={{ backgroundColor: hue, width: size, height: size }} aria-hidden="true" />;
}
