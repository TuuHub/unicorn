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
import { BrandBadge } from "./BrandMark";

const MOBILE = "@media (max-width: 780px)";

const s = stylex.create({
  root: {
    display: "grid",
    gridTemplateColumns: {
      default: "234px minmax(0, 1fr)",
      [MOBILE]: "minmax(0, 1fr)",
    },
    minHeight: "100dvh",
    backgroundColor: colors.rail,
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
      default: 10,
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
      [MOBILE]: 10,
    },
    paddingRight: {
      default: 10,
      [MOBILE]: 10,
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
    borderBottomWidth: {
      default: 0,
      [MOBILE]: 1,
    },
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  brandRow: {
    display: "flex",
    alignItems: "center",
    gap: 9,
    paddingTop: 4,
    paddingBottom: 4,
    paddingLeft: 6,
    paddingRight: 6,
    borderRadius: radii.md,
    flexShrink: 0,
  },
  brandText: {
    display: {
      default: "flex",
      [MOBILE]: "none",
    },
    flexDirection: "column",
    minWidth: 0,
    lineHeight: 1.2,
  },
  brandName: {
    fontWeight: 600,
    fontSize: 13.5,
    letterSpacing: "-0.01em",
  },
  brandSub: {
    fontSize: 11.5,
    color: colors.muted,
  },
  cmdTrigger: {
    display: {
      default: "flex",
      [MOBILE]: "none",
    },
    alignItems: "center",
    gap: 8,
    height: 32,
    paddingLeft: 10,
    paddingRight: 7,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: {
      default: colors.surface,
      ":hover": colors.surface2,
    },
    boxShadow: colors.shadowCard,
    color: colors.muted,
    fontSize: 13,
    cursor: "pointer",
    textAlign: "left",
    transitionProperty: "background-color, color",
    transitionDuration: "140ms",
  },
  cmdTriggerMobile: {
    display: {
      default: "none",
      [MOBILE]: "grid",
    },
    placeItems: "center",
    width: 32,
    height: 32,
    borderWidth: 0,
    borderRadius: radii.pill,
    backgroundColor: colors.control,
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
      [MOBILE]: 4,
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
    marginTop: 12,
    marginBottom: 4,
    marginLeft: 8,
    marginRight: 8,
    fontSize: 11.5,
    fontWeight: 500,
    color: colors.muted,
  },
  navGroupFirst: {
    marginTop: 2,
  },
  navItem: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 9,
    height: 32,
    paddingLeft: 9,
    paddingRight: 9,
    borderRadius: radii.md,
    color: {
      default: colors.fg2,
      ":hover": colors.fg,
    },
    backgroundColor: {
      default: "transparent",
      ":hover": colors.control,
    },
    fontSize: 13.5,
    fontWeight: 450,
    whiteSpace: "nowrap",
    flexShrink: 0,
    transitionProperty: "color, background-color",
    transitionDuration: "120ms",
    zIndex: 1,
  },
  navItemActive: {
    color: colors.fg,
    fontWeight: 550,
    backgroundColor: "transparent",
  },
  navPill: {
    position: "absolute",
    inset: 0,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    boxShadow: colors.shadowCard,
    zIndex: -1,
  },
  navIcon: {
    color: colors.muted,
    flexShrink: 0,
  },
  navIconActive: {
    color: colors.fg,
  },
  navCount: {
    marginLeft: "auto",
    fontSize: 11,
    fontWeight: 500,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    paddingLeft: 6,
    paddingRight: 6,
    height: 18,
    lineHeight: "18px",
    borderRadius: radii.pill,
    backgroundColor: colors.control,
  },
  navCountAlert: {
    backgroundColor: colors.dangerSoft,
    color: colors.dangerText,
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
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  themeRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 8,
    paddingRight: 4,
    paddingTop: 4,
    paddingBottom: 6,
    fontSize: 12,
    color: colors.muted,
  },
  themeBtns: {
    display: "inline-flex",
    gap: 2,
    padding: 2,
    borderRadius: radii.pill,
    backgroundColor: colors.control,
  },
  themeBtn: {
    display: "grid",
    placeItems: "center",
    width: 24,
    height: 22,
    borderWidth: 0,
    borderRadius: radii.pill,
    backgroundColor: "transparent",
    color: colors.muted,
    cursor: "pointer",
  },
  themeBtnActive: {
    backgroundColor: colors.surface,
    color: colors.fg,
    boxShadow: colors.shadowCard,
  },
  footLink: {
    display: "flex",
    alignItems: "center",
    gap: 9,
    width: "100%",
    height: 30,
    paddingLeft: 8,
    paddingRight: 8,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.control,
    },
    color: colors.muted,
    fontSize: 13,
    cursor: "pointer",
    textAlign: "left",
  },
  canvasFrame: {
    paddingTop: {
      default: 8,
      [MOBILE]: 0,
    },
    paddingRight: {
      default: 8,
      [MOBILE]: 0,
    },
    paddingBottom: {
      default: 8,
      [MOBILE]: 0,
    },
    paddingLeft: 0,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
  },
  canvas: {
    flex: 1,
    minWidth: 0,
    backgroundColor: colors.bg,
    borderRadius: {
      default: 14,
      [MOBILE]: 0,
    },
    boxShadow: {
      default: colors.shadowCard,
      [MOBILE]: "none",
    },
    overflow: "clip",
  },
  mainInner: {
    maxWidth: 920,
    marginLeft: "auto",
    marginRight: "auto",
    paddingTop: {
      default: 22,
      [MOBILE]: 16,
    },
    paddingBottom: 56,
    paddingLeft: {
      default: 28,
      [MOBILE]: 14,
    },
    paddingRight: {
      default: 28,
      [MOBILE]: 14,
    },
  },
  mainWide: {
    maxWidth: 1320,
  },
  pageHead: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 14,
    flexWrap: "wrap",
    marginBottom: 20,
  },
  h1: {
    margin: 0,
    fontSize: 21,
    lineHeight: "28px",
    fontWeight: 600,
    letterSpacing: "-0.02em",
    color: colors.fg,
  },
  h1Hero: {
    fontSize: 24,
    lineHeight: "32px",
  },
  subtitle: {
    marginTop: 4,
    marginBottom: 0,
    fontSize: 13.5,
    color: colors.muted,
    maxWidth: "70ch",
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
      label: "Campus",
      links: [
        { href: "/panel/", match: "/panel", label: "Overview", icon: <LayoutGrid size={15} strokeWidth={1.65} /> },
        { href: "/panel/plans/", match: "/panel/plans", label: "Plans", icon: <ListTodo size={15} strokeWidth={1.65} /> },
        {
          href: "/panel/due/",
          match: "/panel/due",
          label: "Deadlines",
          icon: <Calendar size={15} strokeWidth={1.65} />,
          badge: data?.meta.overdueCount ? data.meta.overdueCount : undefined,
          alert: Boolean(data?.meta.overdueCount),
        },
        { href: "/panel/changes/", match: "/panel/changes", label: "Changes", icon: <Sparkles size={15} strokeWidth={1.65} /> },
        { href: "/panel/grades/", match: "/panel/grades", label: "Grades", icon: <CheckCircle2 size={15} strokeWidth={1.65} /> },
        { href: "/panel/units/", match: "/panel/units", label: "Units", icon: <GraduationCap size={15} strokeWidth={1.65} /> },
        {
          href: "/panel/briefs/",
          match: "/panel/briefs",
          label: "Briefs",
          icon: <FileText size={15} strokeWidth={1.65} />,
          badge: data?.meta.unreadBriefCount ? data.meta.unreadBriefCount : undefined,
        },
      ],
    },
    {
      label: "Agents",
      links: [
        { href: "/panel/activity/", match: "/panel/activity", label: "Activity", icon: <Activity size={15} strokeWidth={1.65} /> },
        { href: "/panel/memory/", match: "/panel/memory", label: "Memory", icon: <Brain size={15} strokeWidth={1.65} /> },
        { href: "/panel/playbooks/", match: "/panel/playbooks", label: "Playbooks", icon: <BookOpen size={15} strokeWidth={1.65} /> },
        { href: "/panel/connect/", match: "/panel/connect", label: "Connect", icon: <Plug size={15} strokeWidth={1.65} /> },
      ],
    },
    {
      label: "Setup",
      links: [
        { href: "/settings", match: "/settings", label: "Sources", icon: <Sliders size={15} strokeWidth={1.65} />, hard: true },
        { href: "/panel/notifications/", match: "/panel/notifications", label: "Notifications", icon: <Bell size={15} strokeWidth={1.65} /> },
        ...(data?.meta.deployment
          ? [{ href: "/panel/deployment/", match: "/panel/deployment", label: "Deployment", icon: <Server size={15} strokeWidth={1.65} /> }]
          : []),
      ],
    },
  ];

  const isActive = (match: string) => {
    if (match === "/panel/units") return normalizedPath === "/panel/units" || normalizedPath.startsWith("/panel/units/");
    return normalizedPath === match;
  };

  const themes: Array<{ mode: ThemeMode; icon: React.ReactNode; label: string }> = [
    { mode: "system", icon: <Monitor size={12} strokeWidth={1.8} />, label: "System" },
    { mode: "light", icon: <Sun size={12} strokeWidth={1.8} />, label: "Light" },
    { mode: "dark", icon: <Moon size={12} strokeWidth={1.8} />, label: "Dark" },
  ];

  return (
    <MotionConfig reducedMotion="user">
      <div {...stylex.props(themeClass, s.root)}>
        <aside {...stylex.props(s.sidebar)}>
          <Link href="/panel/" {...stylex.props(s.brandRow)} translate="no">
            <BrandBadge />
            <span {...stylex.props(s.brandText)}>
              <span {...stylex.props(s.brandName)}>unicorn</span>
              <span {...stylex.props(s.brandSub)}>{data?.meta.demo ? "Demo workspace" : data?.meta.hosted ? "Hosted" : "Self-hosted"}</span>
            </span>
          </Link>

          <button type="button" onClick={() => setCmdOpen(true)} {...stylex.props(s.cmdTrigger)} data-open-cmd>
            <Search size={14} strokeWidth={1.7} />
            <span style={{ flex: 1 }}>Search or jump…</span>
            <kbd {...stylex.props(ui.kbd)}>⌘K</kbd>
          </button>

          <nav {...stylex.props(s.nav)} aria-label="Dashboard">
            {groups.map((group, gi) => (
              <React.Fragment key={group.label}>
                <p {...stylex.props(s.navGroup, gi === 0 && s.navGroupFirst)}>{group.label}</p>
                {group.links.map((item) => {
                  const active = isActive(item.match);
                  const content = (
                    <>
                      {active ? <motion.span layoutId="sidebar-active" transition={SPRING_SNAPPY} {...stylex.props(s.navPill)} aria-hidden="true" /> : null}
                      <span {...stylex.props(s.navIcon, active && s.navIconActive)}>{item.icon}</span>
                      <span>{item.label}</span>
                      {item.badge !== undefined ? (
                        <span {...stylex.props(s.navCount, item.alert && s.navCountAlert)}>{item.badge}</span>
                      ) : null}
                    </>
                  );
                  if (item.hard) {
                    return (
                      <a key={item.href} href={item.href} {...stylex.props(s.navItem)}>
                        {content}
                      </a>
                    );
                  }
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      {...stylex.props(s.navItem, active && s.navItemActive)}
                    >
                      {content}
                    </Link>
                  );
                })}
              </React.Fragment>
            ))}
          </nav>

          <button type="button" onClick={() => setCmdOpen(true)} {...stylex.props(s.cmdTriggerMobile)} aria-label="Search">
            <Search size={15} strokeWidth={1.7} />
          </button>

          <div {...stylex.props(s.sideFoot)}>
            <div {...stylex.props(s.themeRow)}>
              <span>Appearance</span>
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
              <BookOpen size={14} strokeWidth={1.6} />
              <span style={{ flex: 1 }}>Docs</span>
              <ExternalLink size={12} strokeWidth={1.6} />
            </a>
            <form method="post" action="/logout" style={{ margin: 0 }}>
              <button type="submit" {...stylex.props(s.footLink)}>
                <LogOut size={14} strokeWidth={1.6} />
                <span>Sign out</span>
              </button>
            </form>
          </div>
        </aside>

        <div {...stylex.props(s.canvasFrame)}>
          <main {...stylex.props(s.canvas)} data-active={normalizedPath}>
            {children}
          </main>
        </div>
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
  children,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  wide?: boolean;
  hero?: boolean;
  children: React.ReactNode;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.14, ease: [0.23, 1, 0.32, 1] }}
      {...stylex.props(s.mainInner, wide && s.mainWide)}
    >
      <header {...stylex.props(s.pageHead)}>
        <div>
          <h1 {...stylex.props(s.h1, hero && s.h1Hero)}>{title}</h1>
          {subtitle ? <p {...stylex.props(s.subtitle)}>{subtitle}</p> : null}
        </div>
        {actions ? <div {...stylex.props(s.actions)}>{actions}</div> : null}
      </header>
      {children}
    </motion.div>
  );
}
