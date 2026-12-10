"use client";

import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { motion, MotionConfig } from "motion/react";
import {
  Activity,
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
  Plug,
  Search,
  Settings,
  Sparkles,
} from "lucide-react";
import { SPRING_SNAPPY } from "@/lib/motion";
import { shortAgo } from "@/lib/date";
import { usePanel } from "@/store/PanelProvider";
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
      default: 6,
      [MOBILE]: 8,
    },
    paddingTop: {
      default: 10,
      [MOBILE]: 8,
    },
    paddingBottom: {
      default: 10,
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
    height: 30,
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
    marginBottom: 3,
    marginLeft: 8,
    marginRight: 8,
    fontSize: 11,
    fontWeight: 500,
    color: colors.faint,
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
    transitionDuration: "100ms",
    zIndex: 1,
  },
  navItemActive: {
    color: colors.fg,
    fontWeight: 540,
    backgroundColor: "transparent",
  },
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
    borderTopColor: colors.border,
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
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    fontSize: 12.5,
    cursor: "pointer",
    textAlign: "left",
  },
  syncDot: {
    width: 7,
    height: 7,
    marginLeft: 3,
    marginRight: 3,
    borderRadius: "50%",
    flexShrink: 0,
  },
  syncOk: { backgroundColor: colors.success },
  syncIdle: { backgroundColor: colors.warning },
  syncBad: { backgroundColor: colors.danger },
  syncBusy: { backgroundColor: colors.faint },
  footLinkActive: {
    backgroundColor: colors.control,
    color: colors.fg,
  },
  canvas: {
    minWidth: 0,
    backgroundColor: colors.bg,
    display: "flex",
    flexDirection: "column",
  },

  // Linear-style 48px sticky view header bar
  topBar: {
    position: "sticky",
    top: 0,
    zIndex: 20,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 48,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: {
      default: 24,
      [MOBILE]: 14,
    },
    paddingRight: {
      default: 24,
      [MOBILE]: 14,
    },
    backgroundColor: colors.glassBar,
    backdropFilter: "blur(12px)",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.border,
    flexWrap: "wrap",
  },
  topBarLeft: {
    display: "flex",
    alignItems: "baseline",
    gap: 10,
    minWidth: 0,
    flexWrap: "wrap",
  },
  topTitle: {
    margin: 0,
    fontSize: 14,
    lineHeight: "20px",
    fontWeight: 600,
    letterSpacing: "-0.014em",
    color: colors.fg,
  },
  topSub: {
    margin: 0,
    fontSize: 12.5,
    lineHeight: "18px",
    color: colors.muted,
    display: {
      default: "inline",
      [MOBILE]: "none",
    },
  },
  topActions: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
  },

  mainInner: {
    width: "100%",
    maxWidth: 1040,
    marginLeft: "auto",
    marginRight: "auto",
    paddingTop: {
      default: 20,
      [MOBILE]: 14,
    },
    paddingBottom: {
      default: 56,
      [MOBILE]: 40,
    },
    paddingLeft: {
      default: 24,
      [MOBILE]: 14,
    },
    paddingRight: {
      default: 24,
      [MOBILE]: 14,
    },
  },
  mainWide: {
    maxWidth: 1240,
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

// Whether the data agents read is fresh, on every page: the last sync, whether hourly sync runs,
// and the first source that failed. It opens Settings, where each of those is fixed.
function SyncStatus() {
  const { data, syncing } = usePanel();
  if (!data) return null;
  const { lastCycle, schedulerRunning, now } = data.meta;
  const nowMs = Date.parse(now);
  const failed = Object.entries(lastCycle.byPlugin).find(([, v]) => v.lastError);
  const last = lastCycle.at;
  const ageH = last ? (nowMs - Date.parse(last)) / 3_600_000 : Infinity;
  const name = failed ? failed[0].charAt(0).toUpperCase() + failed[0].slice(1) : "";
  const label = syncing
    ? "Syncing…"
    : failed
      ? `${name} didn’t sync`
      : last
        ? shortAgo(last, nowMs) === "now"
          ? "Synced just now"
          : `Synced ${shortAgo(last, nowMs)} ago`
        : "Not synced yet";
  const tone = syncing ? s.syncBusy : failed || !last ? s.syncBad : !schedulerRunning || ageH > 6 ? s.syncIdle : s.syncOk;
  const detail = failed
    ? `${name}: ${failed[1].lastError}`
    : schedulerRunning
      ? "Hourly sync is on"
      : "Hourly sync is off. Turn it on in Settings.";
  return (
    <Link href="/panel/settings/" title={detail} {...stylex.props(s.footLink)}>
      <span aria-hidden {...stylex.props(s.syncDot, tone)} />
      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
      {!syncing && !failed && !schedulerRunning ? <span style={{ fontSize: 11.5, opacity: 0.8 }}>Hourly off</span> : null}
    </Link>
  );
}

export function Shell({ children, overlays }: { children: React.ReactNode; overlays?: React.ReactNode }) {
  const pathname = usePathname() || "/panel/";
  const normalizedPath = pathname.replace(/\/+$/, "") || "/panel";
  const { data, theme, setCmdOpen } = usePanel();

  const themeClass = theme === "dark" ? darkTheme : theme === "light" ? lightTheme : null;

  // Ordered by how often a student opens each page: today's work first, then per-unit detail,
  // then what agents do. Settings live once, at the bottom, with their own tabs.
  const groups: Array<{ label: string; links: NavDef[] }> = [
    {
      label: "",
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
      ],
    },
    {
      label: "Units",
      links: [
        { href: "/panel/units/", match: "/panel/units", label: "Units", icon: <GraduationCap size={14} strokeWidth={1.65} /> },
        { href: "/panel/grades/", match: "/panel/grades", label: "Grades", icon: <CheckCircle2 size={14} strokeWidth={1.65} /> },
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
        { href: "/panel/memory/", match: "/panel/memory", label: "Memory", icon: <Brain size={14} strokeWidth={1.65} /> },
        { href: "/panel/activity/", match: "/panel/activity", label: "Activity", icon: <Activity size={14} strokeWidth={1.65} /> },
        { href: "/panel/playbooks/", match: "/panel/playbooks", label: "Playbooks", icon: <BookOpen size={14} strokeWidth={1.65} /> },
        { href: "/panel/connect/", match: "/panel/connect", label: "Connect", icon: <Plug size={14} strokeWidth={1.65} /> },
      ],
    },
  ];

  const settingsActive = ["/panel/settings", "/panel/notifications", "/panel/deployment"].includes(normalizedPath);

  const isActive = (match: string) => {
    if (match === "/panel/units") return normalizedPath === "/panel/units" || normalizedPath.startsWith("/panel/units/");
    return normalizedPath === match;
  };


  return (
    <MotionConfig reducedMotion="user">
      <div {...stylex.props(themeClass, s.root)}>
        <aside {...stylex.props(s.sidebar)}>
          <Link href="/panel/" {...stylex.props(s.brandRow)} translate="no">
            <BrandBadge size={20} />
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
                {group.label ? (
                  <div {...stylex.props(s.navGroup, gIdx === 0 && s.navGroupFirst)}>{group.label}</div>
                ) : (
                  <div aria-hidden="true" {...stylex.props(s.navGroupFirst)} />
                )}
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
            <SyncStatus />
            <Link href="/panel/settings/" aria-current={settingsActive ? "page" : undefined} {...stylex.props(s.footLink, settingsActive && s.footLinkActive)}>
              <Settings size={13} strokeWidth={1.65} />
              <span>Settings</span>
            </Link>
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
    <>
      <header {...stylex.props(s.topBar)}>
        <div {...stylex.props(s.topBarLeft)}>
          <h1 {...stylex.props(s.topTitle)}>{title}</h1>
          {subtitle ? <span {...stylex.props(s.topSub)}>{subtitle}</span> : null}
        </div>
        {actions ? <div {...stylex.props(s.topActions)}>{actions}</div> : null}
      </header>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.1 }}
        {...stylex.props(s.mainInner, wide && s.mainWide)}
      >
        {children}
      </motion.div>
    </>
  );
}
