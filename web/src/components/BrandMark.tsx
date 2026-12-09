"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { Bot, Clock, KeyRound, Sparkles, Terminal } from "lucide-react";
import { colors } from "@/styles/tokens.stylex";

const s = stylex.create({
  hornWrap: {
    display: "grid",
    placeItems: "center",
    width: 28,
    height: 28,
    borderRadius: 9,
    backgroundImage: "linear-gradient(135deg, #8ec5ff 0%, #9ff0d0 34%, #ffe38a 66%, #ffb3d6 100%)",
    color: "#17161c",
    flexShrink: 0,
  },
  dot: {
    display: "inline-block",
    width: 7,
    height: 7,
    borderRadius: 999,
    flexShrink: 0,
  },
  clientTile: {
    display: "inline-grid",
    placeItems: "center",
    borderRadius: 999,
    backgroundColor: colors.surface2,
    boxShadow: colors.shadowCard,
    flexShrink: 0,
    color: colors.fg,
  },
  tileSm: { width: 22, height: 22 },
  tileMd: { width: 28, height: 28 },
});

export function UnicornHorn({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2.5 17.5 20a5.5 2 0 0 1-11 0Z" />
      <path d="M8.4 14.4q3.6 1.9 7.4-.6M10.1 9q2.2 1.2 4.3-.4" />
    </svg>
  );
}

export function BrandBadge() {
  return (
    <span {...stylex.props(s.hornWrap)}>
      <UnicornHorn size={16} />
    </span>
  );
}

export function SourceDot({ hue, size = 7 }: { hue: string; size?: number }) {
  return <span {...stylex.props(s.dot)} style={{ backgroundColor: hue, width: size, height: size }} aria-hidden="true" />;
}

const CLIENT_COLORS: Record<string, string> = {
  claude: "#D97757",
  "claude-code": "#D97757",
  chatgpt: "#10A37F",
  codex: "#10A37F",
  cursor: "#6E7BF2",
  gemini: "#4285F4",
  unicorn: "#14a3a8",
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
