"use client";

import React, { useId } from "react";
import * as stylex from "@stylexjs/stylex";
import { Bot, Clock, KeyRound, Sparkles, Terminal } from "lucide-react";
import { colors } from "@/styles/tokens.stylex";

const SPECTRUM = ["#f66c6d", "#fa9947", "#f4cd4b", "#67d283", "#4baeed", "#9b7be9"];

const s = stylex.create({
  dot: {
    display: "inline-block",
    width: 6,
    height: 6,
    borderRadius: 999,
    flexShrink: 0,
  },
  clientTile: {
    display: "inline-grid",
    placeItems: "center",
    borderRadius: 6,
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    flexShrink: 0,
    color: colors.fg,
  },
  tileSm: { width: 22, height: 22 },
  tileMd: { width: 28, height: 28 },
  wordmark: {
    display: "inline-flex",
    alignItems: "baseline",
    fontWeight: 600,
    fontSize: 14.5,
    lineHeight: 1,
    letterSpacing: "-0.04em",
    color: colors.fg,
    userSelect: "none",
  },
  iDotWrap: {
    position: "relative",
    display: "inline-block",
  },
});

/** The horn mark in one stroke, two ridges winding up it (exact geometry from unicorn-landing-page/src/components/logo.tsx). */
export function UnicornHorn({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2.5 17.5 20a5.5 2 0 0 1-11 0Z" />
      <path d="M8.4 14.4q3.6 1.9 7.4-.6M10.1 9q2.2 1.2 4.3-.4" />
    </svg>
  );
}

/** Official Unicorn app icon — exact copy of unicorn-landing-page/src/app/icon.svg (spectral horn on night squircle). */
export function BrandBadge({ size = 22 }: { size?: number }) {
  const gradId = useId().replace(/:/g, "");
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width={size} height={size} style={{ flexShrink: 0, display: "block" }} aria-hidden="true">
      <defs>
        <linearGradient id={`uh-${gradId}`} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#ff5c4f" />
          <stop offset="0.3" stopColor="#ffa833" />
          <stop offset="0.55" stopColor="#5cdb78" />
          <stop offset="0.8" stopColor="#4a9eff" />
          <stop offset="1" stopColor="#a875ff" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill="#030304" />
      <g fill="none" stroke={`url(#uh-${gradId})`} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M16 4.5 22.5 25a6.5 2.4 0 0 1-13 0Z" />
        <path d="M11.7 18.2q4.3 2.3 8.8-.7M13.7 11.7q2.6 1.4 5.1-.5" />
      </g>
    </svg>
  );
}

/** Official Unicorn wordmark in Geist 600 with the spectral dot on its i (from unicorn-landing-page/src/components/wordmark.tsx). */
export function Wordmark() {
  const gradId = useId().replace(/:/g, "");
  const n = SPECTRUM.length;
  return (
    <svg viewBox="0 0 56 16" height={15} style={{ display: "block", width: "auto", overflow: "visible" }} role="img" aria-label="unicorn">
      <defs>
        <linearGradient id={`uw-${gradId}`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="1.8" y2="4.4">
          {SPECTRUM.flatMap((c, i) => [
            <stop key={`${c}a`} offset={i / n} stopColor={c} />,
            <stop key={`${c}b`} offset={(i + 1) / n} stopColor={c} />,
          ])}
          <stop offset="1" stopColor="currentColor" />
        </linearGradient>
      </defs>
      <text
        x="0"
        y="13.2"
        fontSize="15.2"
        fill="currentColor"
        style={{
          fontFamily: "var(--font-geist-sans), -apple-system, BlinkMacSystemFont, sans-serif",
          fontWeight: 600,
          letterSpacing: "-0.04em",
        }}
      >
        un<tspan fill={`url(#uw-${gradId})`}>i</tspan>corn
      </text>
    </svg>
  );
}

export function SourceDot({ hue, size = 6 }: { hue: string; size?: number }) {
  return <span {...stylex.props(s.dot)} style={{ backgroundColor: hue, width: size, height: size }} aria-hidden="true" />;
}

const CLIENT_COLORS: Record<string, string> = {
  claude: "#D97757",
  "claude-code": "#D97757",
  chatgpt: "#10A37F",
  codex: "#10A37F",
  cursor: "#6E7BF2",
  gemini: "#4285F4",
  unicorn: "#0e9398",
};

export function ClientBadge({ actorId, size = "sm" }: { actorId: string; size?: "sm" | "md" }) {
  const iconSize = size === "sm" ? 12 : 14;
  const tint = CLIENT_COLORS[actorId];
  return (
    <span {...stylex.props(s.clientTile, size === "sm" ? s.tileSm : s.tileMd)} style={tint ? { color: tint } : undefined} aria-hidden="true">
      {actorId === "unicorn" ? (
        <UnicornHorn size={iconSize} />
      ) : actorId === "scheduler" ? (
        <Clock size={iconSize} strokeWidth={1.75} />
      ) : actorId === "codex" || actorId === "claude-code" || actorId === "cursor" ? (
        <Terminal size={iconSize} strokeWidth={1.75} />
      ) : actorId === "token" ? (
        <KeyRound size={iconSize} strokeWidth={1.75} />
      ) : actorId === "claude" || actorId === "chatgpt" || actorId === "gemini" ? (
        <Sparkles size={iconSize} strokeWidth={1.75} />
      ) : (
        <Bot size={iconSize} strokeWidth={1.75} />
      )}
    </span>
  );
}
