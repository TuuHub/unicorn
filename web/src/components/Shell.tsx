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
import { colors, fx, radii } from "@/styles/tokens.stylex";
import { ui } from "@/styles/primitives";
import { BrandBadge, Wordmark } from "./BrandMark";

const MOBILE = "@media (max-width: 780px)";

// Fine film grain, so the glass reads as a material and the gradients never band.
const GRAIN =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0.5 0 0 0 0 0.5 0 0 0 0 0.5 0 0 0 0.9 0'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)'/%3E%3C/svg%3E\")";

const s = stylex.create({
  root: {
    position: "relative",
    isolation: "isolate",
    display: "grid",
    gridTemplateColumns: {
      default: "232px minmax(0, 1fr)",
      [MOBILE]: "minmax(0, 1fr)",
    },
    // On a phone the bar is its own row and must not share a short page's spare height.
    gridTemplateRows: {
      default: "none",
      [MOBILE]: "auto minmax(0, 1fr)",
    },
    minHeight: "100dvh",
    backgroundColor: colors.bg,
    color: colors.fg,
  },
  // The wash behind every pane: fixed, so glass slides over it as the page scrolls.
  aurora: {
    position: "fixed",
    inset: 0,
    zIndex: -2,
    pointerEvents: "none",
    backgroundImage: colors.aurora,
  },
  grain: {
    position: "fixed",
    inset: 0,
    zIndex: -1,
    pointerEvents: "none",
    backgroundImage: GRAIN,
    opacity: colors.grain,
    mixBlendMode: "overlay",
  },
  sidebar: {
    position: "sticky",
    top: {
      default: 10,
      [MOBILE]: 0,
    },
    height: {
      default: "calc(100dvh - 20px)",
      [MOBILE]: "auto",
    },
    marginTop: {
      default: 10,
      [MOBILE]: 0,
    },
    marginBottom: {
      default: 10,
      [MOBILE]: 0,
    },
    marginLeft: {
      default: 10,
      [MOBILE]: 0,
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
      default: 12,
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
    borderRadius: {
      default: radii.xl,
      [MOBILE]: 0,
    },
    backgroundColor: {
      default: colors.rail,
      [MOBILE]: colors.glassBar,
    },
    backgroundImage: {
      default: colors.sheen,
      [MOBILE]: "none",
    },
    backdropFilter: fx.blurRail,
    boxShadow: {
      default: `${colors.shadowPane}, inset 0 1px 0 ${colors.edge}`,
      [MOBILE]: `0 1px 0 ${colors.border}`,
    },
  },
  brandRow: {
    display: "flex",
    alignItems: "center",
    gap: 9,
    height: 32,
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
    paddingLeft: 6,
    paddingRight: 6,
    height: 17,
    lineHeight: "17px",
    borderRadius: radii.pill,
  },
  cmdTrigger: {
    display: {
      default: "flex",
      [MOBILE]: "none",
    },
    alignItems: "center",
    gap: 7,
    height: 32,
    marginTop: 4,
    marginBottom: 6,
    paddingLeft: 9,
    paddingRight: 6,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: {
      default: colors.control,
      ":hover": colors.controlHover,
    },
    color: colors.muted,
    fontSize: 12.5,
    cursor: "pointer",
    textAlign: "left",
    transitionProperty: "background-color, color",
    transitionDuration: "120ms",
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
    borderRadius: radii.md,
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
    marginTop: 16,
    marginBottom: 4,
    marginLeft: 9,
    marginRight: 9,
    fontSize: 11,
    fontWeight: 500,
    letterSpacing: "0.01em",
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
    height: 30,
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
    fontWeight: 550,
    backgroundColor: "transparent",
  },
  // The page you are on is a lit tile of glass on the rail.
  navPill: {
    position: "absolute",
    inset: 0,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    boxShadow: `${colors.shadowCard}, inset 0 1px 0 ${colors.edge}`,
    zIndex: -1,
  },
  navIcon: {
    display: "grid",
    placeItems: "center",
    color: colors.muted,
    flexShrink: 0,
  },
  navIconActive: {
    color: colors.brand,
  },
  navCount: {
    marginLeft: "auto",
    fontSize: 11.5,
    fontWeight: 500,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  navCountAlert: {
    minWidth: 18,
    height: 18,
    paddingLeft: 5,
    paddingRight: 5,
    borderRadius: radii.pill,
    backgroundColor: colors.dangerSoft,
    color: colors.dangerText,
    fontWeight: 600,
    lineHeight: "18px",
    textAlign: "center",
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
    gap: 1,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  footLink: {
    display: "flex",
    alignItems: "center",
    gap: 9,
    width: "100%",
    height: 30,
    paddingLeft: 9,
    paddingRight: 9,
    borderWidth: 0,
    borderRadius: radii.md,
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
    display: "flex",
    flexDirection: "column",
  },

  mainInner: {
    width: "100%",
    maxWidth: 1040,
    marginLeft: "auto",
    marginRight: "auto",
    paddingTop: {
      default: 10,
      [MOBILE]: 4,
    },
    paddingBottom: {
      default: 48,
      [MOBILE]: 32,
    },
    paddingLeft: {
      default: 28,
      [MOBILE]: 12,
    },
    paddingRight: {
      default: 28,
      [MOBILE]: 12,
    },
  },
  mainWide: {
    maxWidth: 1280,
  },

  // The page header sits straight on the wash: a title you can read from across the room,
  // one line saying what the page is, and the page's actions at the trailing edge.
  pageHead: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 16,
    flexWrap: "wrap",
    minHeight: 64,
    paddingTop: {
      default: 16,
      [MOBILE]: 12,
    },
    paddingBottom: {
      default: 18,
      [MOBILE]: 12,
    },
    paddingLeft: 4,
    paddingRight: 4,
  },
  pageHeadText: {
    display: "flex",
    flexDirection: "column",
    gap: 3,
    minWidth: 0,
  },
  topTitle: {
    margin: 0,
    fontSize: {
      default: 24,
      [MOBILE]: 21,
    },
    lineHeight: "30px",
    fontWeight: 620,
    letterSpacing: "-0.024em",
    color: colors.fg,
  },
  topSub: {
    margin: 0,
    fontSize: 13,
    lineHeight: "19px",
    color: colors.muted,
  },
  topActions: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  // One sheet of glass holds a page's content. Overview lays out its own panes instead.
  sheet: {
    borderRadius: {
      default: radii.xl,
      [MOBILE]: radii.lg,
    },
    backgroundColor: colors.sheet,
    backgroundImage: colors.sheen,
    backdropFilter: fx.blurPane,
    boxShadow: `${colors.shadowPane}, inset 0 1px 0 ${colors.edge}`,
    paddingTop: {
      default: 22,
      [MOBILE]: 14,
    },
    paddingBottom: {
      default: 26,
      [MOBILE]: 18,
    },
    paddingLeft: {
      default: 26,
      [MOBILE]: 14,
    },
    paddingRight: {
      default: 26,
      [MOBILE]: 14,
    },
    minWidth: 0,
  },
});

interface NavDef {
  href: string;
  match: string;
  label: string;
  icon: React.ReactNode;
  hard?: boolean;
  badge?: number;
  /** What the number counts, for the tooltip and screen readers ("2 unread"). */
  badgeLabel?: string;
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

  // Three questions, in the order a student asks them: what do I do now, what is happening in
  // my units, and what is my agent up to. Settings live once, at the bottom, with their own tabs.
  const groups: Array<{ label: string; links: NavDef[] }> = [
    {
      label: "",
      links: [
        { href: "/panel/", match: "/panel", label: "Overview", icon: <LayoutGrid size={15} strokeWidth={1.6} /> },
        {
          href: "/panel/due/",
          match: "/panel/due",
          label: "Deadlines",
          icon: <Calendar size={15} strokeWidth={1.6} />,
          badge: data?.meta.overdueCount ? data.meta.overdueCount : undefined,
          alert: Boolean(data?.meta.overdueCount),
          badgeLabel: "overdue",
        },
        { href: "/panel/plans/", match: "/panel/plans", label: "Plans", icon: <ListTodo size={15} strokeWidth={1.6} /> },
      ],
    },
    {
      label: "Your units",
      links: [
        { href: "/panel/units/", match: "/panel/units", label: "Units", icon: <GraduationCap size={15} strokeWidth={1.6} /> },
        { href: "/panel/changes/", match: "/panel/changes", label: "Changes", icon: <Sparkles size={15} strokeWidth={1.6} /> },
        { href: "/panel/grades/", match: "/panel/grades", label: "Grades", icon: <CheckCircle2 size={15} strokeWidth={1.6} /> },
      ],
    },
    {
      label: "Your agent",
      links: [
        {
          href: "/panel/briefs/",
          match: "/panel/briefs",
          label: "Briefs",
          icon: <FileText size={15} strokeWidth={1.6} />,
          badge: data?.meta.unreadBriefCount ? data.meta.unreadBriefCount : undefined,
          badgeLabel: "unread",
        },
        { href: "/panel/memory/", match: "/panel/memory", label: "Memory", icon: <Brain size={15} strokeWidth={1.6} /> },
        { href: "/panel/activity/", match: "/panel/activity", label: "Activity", icon: <Activity size={15} strokeWidth={1.6} /> },
        { href: "/panel/playbooks/", match: "/panel/playbooks", label: "Playbooks", icon: <BookOpen size={15} strokeWidth={1.6} /> },
        { href: "/panel/connect/", match: "/panel/connect", label: "Connect", icon: <Plug size={15} strokeWidth={1.6} /> },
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
        <div aria-hidden="true" {...stylex.props(s.aurora)} />
        <div aria-hidden="true" {...stylex.props(s.grain)} />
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
                        <span
                          title={item.badgeLabel ? `${item.badge} ${item.badgeLabel}` : undefined}
                          aria-label={item.badgeLabel ? `${item.badge} ${item.badgeLabel}` : undefined}
                          {...stylex.props(s.navCount, item.alert && s.navCountAlert)}
                        >
                          {item.badge}
                        </span>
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
  bare = false,
  children,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  wide?: boolean;
  /** The page lays out its own panes of glass (Overview); skip the shared sheet. */
  bare?: boolean;
  hero?: boolean;
  borderless?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div {...stylex.props(s.mainInner, wide && s.mainWide)}>
      <header {...stylex.props(s.pageHead)}>
        <div {...stylex.props(s.pageHeadText)}>
          <h1 {...stylex.props(s.topTitle)}>{title}</h1>
          {subtitle ? <p {...stylex.props(s.topSub)}>{subtitle}</p> : null}
        </div>
        {actions ? <div {...stylex.props(s.topActions)}>{actions}</div> : null}
      </header>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.12 }} {...stylex.props(!bare && s.sheet)}>
        {children}
      </motion.div>
    </div>
  );
}
