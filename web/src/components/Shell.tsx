"use client";

import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { motion, MotionConfig } from "motion/react";
import {
  Activity,
  Bell,
  BookOpen,
  Brain,
  Calendar,
  CheckCircle2,
  ExternalLink,
  FileText,
  GraduationCap,
  LayoutGrid,
  ListTodo,
  LogOut,
  Monitor,
  Moon,
  Plug,
  Search,
  Server,
  Sliders,
  Sparkles,
  Sun,
} from "lucide-react";
import { SPRING_SNAPPY } from "@/lib/motion";
import { usePanel, type ThemeMode } from "@/store/PanelProvider";
import { darkTheme, lightTheme } from "@/styles/themes";
import { colors, radii } from "@/styles/tokens.stylex";
import { ui } from "@/styles/primitives";
import { BrandBadge, Wordmark } from "./BrandMark";

const MOBILE = "@media (max-width: 780px)";

const s = stylex.create({
  root: {
    display: "grid",
    gridTemplateColumns: {
      default: "220px minmax(0, 1fr)",
      [MOBILE]: "minmax(0, 1fr)",
    },
    minHeight: "100dvh",
    backgroundColor: colors.bg,
    color: colors.fg,
  },
  sidebar: {
    position: "sticky",
    top: 0,
    height: {
      default: "100dvh",
      [MOBILE]: "auto",
    },
    zIndex: 30,
    display: "flex",
    flexDirection: {
      default: "column",
      [MOBILE]: "row",
    },
    alignItems: {
      default: "stretch",
      [MOBILE]: "center",
    },
    gap: {
      default: 8,
      [MOBILE]: 8,
    },
    paddingTop: {
      default: 12,
      [MOBILE]: 8,
    },
    paddingBottom: {
      default: 12,
      [MOBILE]: 8,
    },
    paddingLeft: {
      default: 10,
      [MOBILE]: 12,
    },
    paddingRight: {
      default: 10,
      [MOBILE]: 12,
    },
    overflowY: {
      default: "auto",
      [MOBILE]: "visible",
    },
    backgroundColor: {
      default: colors.rail,
      [MOBILE]: colors.glassBar,
    },
    backdropFilter: {
      default: "none",
      [MOBILE]: "blur(14px)",
    },
    borderRightWidth: {
      default: 1,
      [MOBILE]: 0,
    },
    borderRightStyle: "solid",
    borderRightColor: colors.border,
    borderBottomWidth: {
      default: 0,
      [MOBILE]: 1,
    },
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
  },
  brandRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    paddingTop: 4,
    paddingBottom: 4,
    paddingLeft: 6,
    paddingRight: 6,
    borderRadius: radii.sm,
    flexShrink: 0,
  },
  brandText: {
    display: {
      default: "flex",
      [MOBILE]: "none",
    },
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    flex: 1,
  },
  brandName: {
    fontWeight: 600,
    fontSize: 13.5,
    letterSpacing: "-0.015em",
    color: colors.fg,
  },
  brandTag: {
    fontSize: 10.5,
    fontWeight: 500,
    color: colors.muted,
    backgroundColor: colors.control,
    paddingLeft: 5,
    paddingRight: 5,
    height: 17,
    lineHeight: "17px",
    borderRadius: radii.xs,
  },
  cmdTrigger: {
    display: {
      default: "flex",
      [MOBILE]: "none",
    },
    alignItems: "center",
    gap: 7,
    height: 28,
    paddingLeft: 8,
    paddingRight: 5,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radii.sm,
    backgroundColor: {
      default: colors.surface,
      ":hover": colors.surface2,
    },
    color: colors.muted,
    fontSize: 12.5,
    cursor: "pointer",
    textAlign: "left",
    marginBottom: 4,
    transitionProperty: "background-color, border-color, color",
    transitionDuration: "120ms",
  },
  cmdTriggerMobile: {
    display: {
      default: "none",
      [MOBILE]: "grid",
    },
    placeItems: "center",
    width: 30,
    height: 30,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
    color: colors.fg,
    flexShrink: 0,
    cursor: "pointer",
  },
  nav: {
    display: "flex",
    flexDirection: {
      default: "column",
      [MOBILE]: "row",
    },
    gap: {
      default: 1,
      [MOBILE]: 3,
    },
    flex: {
      default: "none",
      [MOBILE]: 1,
    },
    overflowX: {
      default: "visible",
      [MOBILE]: "auto",
    },
    scrollbarWidth: "none",
  },
  navGroup: {
    display: {
      default: "block",
      [MOBILE]: "none",
    },
    marginTop: 14,
    marginBottom: 4,
    marginLeft: 8,
    marginRight: 8,
    fontSize: 11,
    fontWeight: 500,
    color: colors.faint,
    letterSpacing: "0.01em",
  },
  navGroupFirst: {
    marginTop: 2,
  },
  navItem: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 8,
    height: 28,
    paddingLeft: 8,
    paddingRight: 8,
    borderRadius: radii.sm,
    color: {
      default: colors.fg2,
      ":hover": colors.fg,
    },
    backgroundColor: {
      default: "transparent",
      ":hover": colors.control,
    },
    fontSize: 13,
    fontWeight: 450,
    whiteSpace: "nowrap",
    flexShrink: 0,
    transitionProperty: "color, background-color",
    transitionDuration: "110ms",
    zIndex: 1,
  },
  navItemActive: {
    color: colors.fg,
    fontWeight: 540,
    backgroundColor: "transparent",
  },
  // Flat tonal Linear indicator — no floating shadowed box
  navPill: {
    position: "absolute",
    inset: 0,
    borderRadius: radii.sm,
    backgroundColor: colors.control,
    zIndex: -1,
  },
  navIcon: {
    color: colors.muted,
    flexShrink: 0,
  },
  navIconActive: {
    color: colors.fg,
  },
  // Quiet tabular count — never a noisy bubble
  navCount: {
    marginLeft: "auto",
    fontSize: 11.5,
    fontWeight: 500,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  navCountAlert: {
    color: colors.dangerText,
    fontWeight: 600,
  },
  sideFoot: {
    marginTop: {
      default: "auto",
      [MOBILE]: 0,
    },
    display: {
      default: "flex",
      [MOBILE]: "none",
    },
    flexDirection: "column",
    gap: 2,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  themeRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 8,
    paddingRight: 2,
    paddingBottom: 6,
    fontSize: 12,
    color: colors.muted,
  },
  themeBtns: {
    display: "inline-flex",
    gap: 1,
    padding: 2,
    borderRadius: radii.sm,
    backgroundColor: colors.control,
  },
  themeBtn: {
    display: "grid",
    placeItems: "center",
    width: 24,
    height: 20,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: "transparent",
    color: colors.muted,
    cursor: "pointer",
  },
  themeBtnActive: {
    backgroundColor: colors.surface,
    color: colors.fg,
    boxShadow: "0 1px 2px rgba(0,0,0,0.06)",
  },
  footLink: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    width: "100%",
    height: 28,
    paddingLeft: 8,
    paddingRight: 8,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.control,
    },
    color: colors.muted,
    fontSize: 12.5,
    cursor: "pointer",
    textAlign: "left",
  },
  canvas: {
    minWidth: 0,
    backgroundColor: colors.bg,
    display: "flex",
    flexDirection: "column",
  },
  mainInner: {
    width: "100%",
    maxWidth: 960,
    marginLeft: "auto",
    marginRight: "auto",
    paddingTop: {
      default: 28,
      [MOBILE]: 18,
    },
    paddingBottom: {
      default: 68,
      [MOBILE]: 48,
    },
    paddingLeft: {
      default: 40,
      [MOBILE]: 16,
    },
    paddingRight: {
      default: 40,
      [MOBILE]: 16,
    },
  },
  mainWide: {
    maxWidth: 1160,
  },
  pageHead: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 16,
    flexWrap: "wrap",
    paddingBottom: 18,
    marginBottom: 24,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  pageHeadBorderless: {
    paddingBottom: 0,
    borderBottomWidth: 0,
  },
  h1: {
    margin: 0,
    fontSize: 19,
    lineHeight: "26px",
    fontWeight: 600,
    letterSpacing: "-0.022em",
    color: colors.fg,
  },
  h1Hero: {
    fontSize: 22,
    lineHeight: "30px",
    letterSpacing: "-0.026em",
  },
  subtitle: {
    marginTop: 4,
    marginBottom: 0,
    fontSize: 13,
    lineHeight: "19px",
    color: colors.muted,
    maxWidth: "66ch",
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
});

interface NavDef {
  href: string;
  match: string;
  label: string;
  icon: React.ReactNode;
  hard?: boolean;
  badge?: number;
  alert?: boolean;
}

export function Shell({ children, overlays }: { children: React.ReactNode; overlays?: React.ReactNode }) {
  const pathname = usePathname() || "/panel/";
  const normalizedPath = pathname.replace(/\/+$/, "") || "/panel";
  const { data, theme, setTheme, setCmdOpen } = usePanel();

  const themeClass = theme === "dark" ? darkTheme : theme === "light" ? lightTheme : null;

  const groups: Array<{ label: string; links: NavDef[] }> = [
    {
      label: "Workspace",
      links: [
        { href: "/panel/", match: "/panel", label: "Overview", icon: <LayoutGrid size={14} strokeWidth={1.65} /> },
        { href: "/panel/plans/", match: "/panel/plans", label: "Plans", icon: <ListTodo size={14} strokeWidth={1.65} /> },
        {
          href: "/panel/due/",
          match: "/panel/due",
          label: "Deadlines",
          icon: <Calendar size={14} strokeWidth={1.65} />,
          badge: data?.meta.overdueCount ? data.meta.overdueCount : undefined,
          alert: Boolean(data?.meta.overdueCount),
        },
        { href: "/panel/changes/", match: "/panel/changes", label: "Changes", icon: <Sparkles size={14} strokeWidth={1.65} /> },
        { href: "/panel/grades/", match: "/panel/grades", label: "Grades", icon: <CheckCircle2 size={14} strokeWidth={1.65} /> },
        { href: "/panel/units/", match: "/panel/units", label: "Units", icon: <GraduationCap size={14} strokeWidth={1.65} /> },
        {
          href: "/panel/briefs/",
          match: "/panel/briefs",
          label: "Briefs",
          icon: <FileText size={14} strokeWidth={1.65} />,
          badge: data?.meta.unreadBriefCount ? data.meta.unreadBriefCount : undefined,
        },
      ],
    },
    {
      label: "Agents",
      links: [
        { href: "/panel/activity/", match: "/panel/activity", label: "Activity", icon: <Activity size={14} strokeWidth={1.65} /> },
        { href: "/panel/memory/", match: "/panel/memory", label: "Memory", icon: <Brain size={14} strokeWidth={1.65} /> },
        { href: "/panel/playbooks/", match: "/panel/playbooks", label: "Playbooks", icon: <BookOpen size={14} strokeWidth={1.65} /> },
        { href: "/panel/connect/", match: "/panel/connect", label: "Connect", icon: <Plug size={14} strokeWidth={1.65} /> },
      ],
    },
    {
      label: "Settings",
      links: [
        { href: "/settings", match: "/settings", label: "Sources", icon: <Sliders size={14} strokeWidth={1.65} />, hard: true },
        { href: "/panel/notifications/", match: "/panel/notifications", label: "Notifications", icon: <Bell size={14} strokeWidth={1.65} /> },
        ...(data?.meta.deployment
          ? [{ href: "/panel/deployment/", match: "/panel/deployment", label: "Deployment", icon: <Server size={14} strokeWidth={1.65} /> }]
          : []),
      ],
    },
  ];

  const isActive = (match: string) => {
    if (match === "/panel/units") return normalizedPath === "/panel/units" || normalizedPath.startsWith("/panel/units/");
    return normalizedPath === match;
  };

  const themes: Array<{ mode: ThemeMode; icon: React.ReactNode; label: string }> = [
    { mode: "system", icon: <Monitor size={11.5} strokeWidth={1.75} />, label: "System" },
    { mode: "light", icon: <Sun size={11.5} strokeWidth={1.75} />, label: "Light" },
    { mode: "dark", icon: <Moon size={11.5} strokeWidth={1.75} />, label: "Dark" },
  ];

  return (
    <MotionConfig reducedMotion="user">
      <div {...stylex.props(themeClass, s.root)}>
        <aside {...stylex.props(s.sidebar)}>
          <Link href="/panel/" {...stylex.props(s.brandRow)} translate="no">
            <BrandBadge size={22} />
            <span {...stylex.props(s.brandText)}>
              <Wordmark />
              {data?.meta.demo ? <span {...stylex.props(s.brandTag)}>Demo</span> : null}
            </span>
          </Link>

          <button type="button" onClick={() => setCmdOpen(true)} {...stylex.props(s.cmdTrigger)} data-open-cmd>
            <Search size={13} strokeWidth={1.7} />
            <span style={{ flex: 1 }}>Search…</span>
            <kbd {...stylex.props(ui.kbd)}>⌘K</kbd>
          </button>

          <nav {...stylex.props(s.nav)} aria-label="Workspace">
            {groups.map((group, gIdx) => (
              <React.Fragment key={group.label}>
                <div {...stylex.props(s.navGroup, gIdx === 0 && s.navGroupFirst)}>{group.label}</div>
                {group.links.map((item) => {
                  const active = isActive(item.match);
                  const inner = (
                    <>
                      {active ? (
                        <motion.span layoutId="sidebar-active" transition={SPRING_SNAPPY} {...stylex.props(s.navPill)} aria-hidden="true" />
                      ) : null}
                      <span {...stylex.props(s.navIcon, active && s.navIconActive)}>{item.icon}</span>
                      <span>{item.label}</span>
                      {item.badge ? (
                        <span {...stylex.props(s.navCount, item.alert && s.navCountAlert)}>{item.badge}</span>
                      ) : null}
                    </>
                  );
                  if (item.hard) {
                    return (
                      <a key={item.href} href={item.href} {...stylex.props(s.navItem)}>
                        {inner}
                      </a>
                    );
                  }
                  return (
                    <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined} {...stylex.props(s.navItem, active && s.navItemActive)}>
                      {inner}
                    </Link>
                  );
                })}
              </React.Fragment>
            ))}
          </nav>

          <button type="button" onClick={() => setCmdOpen(true)} aria-label="Search or jump" {...stylex.props(s.cmdTriggerMobile)}>
            <Search size={14} strokeWidth={1.75} />
          </button>

          <div {...stylex.props(s.sideFoot)}>
            <div {...stylex.props(s.themeRow)}>
              <span>Theme</span>
              <div {...stylex.props(s.themeBtns)} role="group" aria-label="Theme">
                {themes.map((t) => (
                  <button
                    key={t.mode}
                    type="button"
                    title={t.label}
                    aria-label={t.label}
                    aria-pressed={theme === t.mode}
                    onClick={() => setTheme(t.mode)}
                    {...stylex.props(s.themeBtn, theme === t.mode && s.themeBtnActive)}
                  >
                    {t.icon}
                  </button>
                ))}
              </div>
            </div>
            <a href="https://unicorn.tuuhub.com/docs/unicorn" target="_blank" rel="noopener noreferrer" {...stylex.props(s.footLink)}>
              <BookOpen size={13} strokeWidth={1.65} />
              <span style={{ flex: 1 }}>Docs</span>
              <ExternalLink size={11.5} strokeWidth={1.6} />
            </a>
            <form method="post" action="/logout" style={{ margin: 0 }}>
              <button type="submit" {...stylex.props(s.footLink)}>
                <LogOut size={13} strokeWidth={1.65} />
                <span>Sign out</span>
              </button>
            </form>
          </div>
        </aside>

        <main {...stylex.props(s.canvas)} data-active={normalizedPath}>
          {children}
        </main>
        {overlays}
      </div>
    </MotionConfig>
  );
}

export function PageFrame({
  title,
  subtitle,
  actions,
  wide = true,
  hero = false,
  borderless = false,
  children,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  wide?: boolean;
  hero?: boolean;
  borderless?: boolean;
  children: React.ReactNode;
}) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.11 }}
      {...stylex.props(s.mainInner, wide && s.mainWide)}
    >
      <header {...stylex.props(s.pageHead, borderless && s.pageHeadBorderless)}>
        <div style={{ minWidth: 0 }}>
          <h1 {...stylex.props(s.h1, hero && s.h1Hero)}>{title}</h1>
          {subtitle ? <p {...stylex.props(s.subtitle)}>{subtitle}</p> : null}
        </div>
        {actions ? <div {...stylex.props(s.actions)}>{actions}</div> : null}
      </header>
      {children}
    </motion.div>
  );
}
