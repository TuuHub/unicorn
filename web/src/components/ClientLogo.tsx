"use client";

import React, { useId, useMemo } from "react";
import * as stylex from "@stylexjs/stylex";
import { Clock, KeyRound } from "lucide-react";
import { CLIENT_LOGOS } from "@/lib/client-logos";
import { colors, text } from "@/styles/tokens.stylex";
import { UnicornHorn } from "./BrandMark";

const s = stylex.create({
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
    fontSize: text.caption,
    fontWeight: 600,
    lineHeight: 1,
    color: colors.muted,
  },
  monogramMd: { fontSize: text.small },
});

/**
 * The app that wrote or called, as its own logo in a quiet tile. Kept in its own module separate
 * from BrandMark so the 30 KB SVG logo table is never bundled into the global layout shell.
 * Memoized so parent re-renders never re-parse SVG DOM via dangerouslySetInnerHTML.
 */
export const ClientBadge = React.memo(function ClientBadge({
  actorId,
  name,
  size = "sm",
}: {
  actorId: string;
  name?: string | null;
  size?: "sm" | "md";
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const iconSize = size === "sm" ? 13 : 16;
  const logo = CLIENT_LOGOS[actorId];
  const html = useMemo(() => (logo ? { __html: logo.replaceAll("__ID__", uid) } : null), [logo, uid]);

  let inner: React.ReactNode;
  if (html) {
    inner = <svg width={iconSize} height={iconSize} viewBox="0 0 24 24" fill="currentColor" style={{ display: "block" }} dangerouslySetInnerHTML={html} />;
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
});

/** A client's logo alone, at text size ("Ask in Claude"). */
export const ClientLogo = React.memo(function ClientLogo({ actorId, size = 13 }: { actorId: string; size?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const logo = CLIENT_LOGOS[actorId];
  const html = useMemo(() => (logo ? { __html: logo.replaceAll("__ID__", uid) } : null), [logo, uid]);
  if (!html) return null;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ display: "block", flexShrink: 0 }} dangerouslySetInnerHTML={html} />
  );
});
