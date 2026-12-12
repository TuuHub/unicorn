"use client";

import React from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { usePanelSelector } from "@/store/PanelProvider";
import { colors, text } from "@/styles/tokens.stylex";

export type SettingsTab = "sources" | "preferences" | "notifications" | "deployment";

const s = stylex.create({
  bar: {
    display: "flex",
    gap: 20,
    marginBottom: 24,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
    overflowX: "auto",
  },
  tab: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    height: 34,
    fontSize: text.small,
    fontWeight: 500,
    whiteSpace: "nowrap",
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    transitionProperty: "color",
    transitionDuration: "120ms",
  },
  active: {
    color: colors.fg,
    "::after": {
      content: '""',
      position: "absolute",
      left: 0,
      right: 0,
      bottom: -1,
      height: 1.5,
      backgroundColor: colors.fg,
    },
  },
});

/** One settings area, four pages: the sidebar links to Settings once and these tabs do the rest. */
export function SettingsTabs({ active }: { active: SettingsTab }) {
  const hasDeployment = usePanelSelector((s) => Boolean(s.data?.meta.deployment));
  const tabs: Array<{ id: SettingsTab; label: string; href: string }> = [
    { id: "sources", label: "Sources", href: "/panel/settings/" },
    { id: "preferences", label: "Preferences", href: "/panel/settings/?tab=preferences" },
    { id: "notifications", label: "Notifications", href: "/panel/notifications/" },
    ...(hasDeployment ? [{ id: "deployment" as const, label: "Deployment", href: "/panel/deployment/" }] : []),
  ];
  return (
    <nav aria-label="Settings" {...stylex.props(s.bar)}>
      {tabs.map((t) => (
        <Link key={t.id} href={t.href} aria-current={t.id === active ? "page" : undefined} {...stylex.props(s.tab, t.id === active && s.active)}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
