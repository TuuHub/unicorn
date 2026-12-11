"use client";

import React, { useId } from "react";
import * as stylex from "@stylexjs/stylex";
import { Clock, KeyRound } from "lucide-react";
import { CLIENT_LOGOS } from "@/lib/client-logos";
import { colors } from "@/styles/tokens.stylex";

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
    backgroundColor: colors.surface,
    boxShadow: colors.shadowCard,
    flexShrink: 0,
    color: colors.fg,
  },
  tileSm: { width: 22, height: 22, borderRadius: 6 },
  tileMd: { width: 28, height: 28, borderRadius: 7 },
  monogram: {
    fontSize: 11,
    fontWeight: 600,
    lineHeight: 1,
    color: colors.muted,
  },
  monogramMd: { fontSize: 13 },
  wordmark: {
    fontWeight: 600,
    fontSize: 14,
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

/** The Unicorn app icon, the same drawing as web/src/app/icon.svg: a solid horn with three spiral grooves on an ink tile. */
export function BrandBadge({ size = 20 }: { size?: number }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width={size} height={size} style={{ flexShrink: 0, display: "block" }} aria-hidden="true">
      <rect width="32" height="32" rx="7.5" fill="#0a0a0a" />
      <path d="M16 6.2C17.3 11 19.6 18.4 21.1 24.1a5.1 1.9 0 0 1-10.2 0C12.4 18.4 14.7 11 16 6.2Z" fill="#ffffff" />
      <g fill="none" stroke="#0a0a0a" strokeWidth="1.35" strokeLinecap="round">
        <path d="M10.6 22.2Q15.6 23.4 21.6 19.2" />
        <path d="M12.2 16.9Q16 17.6 20 14.2" />
        <path d="M13.7 11.9Q16.2 12.2 18.6 9.7" />
      </g>
    </svg>
  );
}

export function Wordmark() {
  return <span {...stylex.props(s.wordmark)}>Unicorn</span>;
}

export function SourceDot({ hue, size = 6 }: { hue: string; size?: number }) {
  return <span {...stylex.props(s.dot)} style={{ backgroundColor: hue, width: size, height: size }} aria-hidden="true" />;
}

/**
 * The app that wrote or called, as its own logo in a quiet tile. Logos come from LobeHub Icons
 * (lib/client-logos.ts), which covers the Chinese models (DeepSeek, Qwen, Kimi, GLM, Doubao,
 * MiniMax, Hunyuan, ERNIE) as well as Claude, ChatGPT and Gemini. Anything unknown gets the first
 * letter of its name, never a generic robot.
 */
export function ClientBadge({ actorId, name, size = "sm" }: { actorId: string; name?: string | null; size?: "sm" | "md" }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const iconSize = size === "sm" ? 13 : 16;
  const logo = CLIENT_LOGOS[actorId];
  let inner: React.ReactNode;
  if (logo) {
    inner = (
      <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="currentColor" style={{ display: "block" }} dangerouslySetInnerHTML={{ __html: logo.replaceAll("__ID__", uid) }} />
    );
  } else if (actorId === "unicorn") {
    inner = <UnicornHorn size={iconSize} />;
  } else if (actorId === "scheduler") {
    inner = <Clock size={iconSize - 1} strokeWidth={1.75} />;
  } else if (actorId === "token") {
    inner = <KeyRound size={iconSize - 1} strokeWidth={1.75} />;
  } else {
    const letter = (Array.from((name ?? actorId).trim())[0] ?? "?").toUpperCase();
    inner = <span {...stylex.props(s.monogram, size === "md" && s.monogramMd)}>{letter}</span>;
  }
  return (
    <span {...stylex.props(s.clientTile, size === "sm" ? s.tileSm : s.tileMd)} aria-hidden="true">
      {inner}
    </span>
  );
}

/** A client's logo alone, at text size ("Ask in Claude"). */
export function ClientLogo({ actorId, size = 13 }: { actorId: string; size?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const logo = CLIENT_LOGOS[actorId];
  if (!logo) return null;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ display: "block", flexShrink: 0 }} dangerouslySetInnerHTML={{ __html: logo.replaceAll("__ID__", uid) }} />
  );
}
