"use client";

import React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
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
  StickyNote,
} from "lucide-react";
import { SPRING_SNAPPY } from "@/lib/motion";
import { shortAgo } from "@/lib/date";
import { usePanel } from "@/store/PanelProvider";
import { darkTheme, lightTheme } from "@/styles/themes";
import { colors, radii, text, leading, tracking } from "@/styles/tokens.stylex";
import { ui } from "@/styles/primitives";
import { BrandBadge, Wordmark } from "./BrandMark";
import { Menu, MenuItem, MenuNote, MenuPopup, MenuSeparator, MenuTrigger } from "./Menu";

const MOBILE = "@media (max-width: 780px)";

const s = stylex.create({
  root: {
    position: "relative",
    isolation: "isolate",
    display: "grid",
    gridTemplateColumns: {
      default: "252px minmax(0, 1fr)",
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
  sidebar: {
    position: "sticky",
    top: {
      default: 12,
      [MOBILE]: 0,
    },
    height: {
      default: "calc(100dvh - 24px)",
      [MOBILE]: "auto",
    },
    marginTop: {
      default: 12,
      [MOBILE]: 0,
    },
    marginBottom: {
      default: 12,
      [MOBILE]: 0,
    },
    marginLeft: {
      default: 12,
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
    backdropFilter: {
      default: "none",
      [MOBILE]: "blur(14px)",
    },
    boxShadow: {
      default: colors.shadowPane,
      [MOBILE]: `0 1px 0 ${colors.separator}`,
    },
  },
  brandRow: {
    display: "flex",
    alignItems: "center",
    gap: 7,
    height: 32,
    paddingLeft: 6,
    paddingRight: 6,
    borderRadius: radii.sm,
    flexShrink: 0,
  },
  // Lift the horn so its foot sits on the wordmark's baseline (measured on the rendered sidebar:
  // the foot ends 0.4px past the baseline, the overshoot a round foot needs). Centred when the wordmark is hidden.
  // The horn's 24-unit box leaves ~4.5px of air right of its foot; the negative margin takes that back so the
  // foot sits about half a cap height from the U instead of 12px away.
  brandMark: {
    transform: {
      default: "translateY(-2.7px)",
      [MOBILE]: "none",
    },
    marginRight: {
      default: -6,
      [MOBILE]: 0,
    },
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
  brandHead: {
    display: "flex",
    alignItems: "center",
    gap: 0,
    flexShrink: 0,
  },
  // Sits 7px after the wordmark's n. Lifted half a pixel so the pill is centred on the wordmark's cap
  // height rather than hanging below it from the baseline the two words share.
  brandTag: {
    flexShrink: 0,
    transform: "translateY(-0.5px)",
    borderWidth: 0,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: text.caption,
    fontWeight: 500,
    color: colors.muted,
    backgroundColor: colors.control,
    paddingLeft: 6,
    paddingRight: 6,
    height: 17,
    lineHeight: leading.caption,
    borderRadius: radii.pill,
  },
  cmdTrigger: {
    display: {
      default: "flex",
      [MOBILE]: "none",
    },
    alignItems: "center",
    gap: 7,
    height: 34,
    marginTop: 6,
    marginBottom: 8,
    paddingLeft: 10,
    paddingRight: 7,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: {
      default: colors.control,
      ":hover": colors.controlHover,
    },
    color: colors.muted,
    fontSize: text.body,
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
    marginTop: 18,
    marginBottom: 4,
    marginLeft: 10,
    marginRight: 10,
    fontSize: text.caption,
    fontWeight: 400,
    color: colors.faint,
  },
  navGroupFirst: {
    marginTop: 2,
  },
  navItem: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 10,
    height: 32,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: radii.md,
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    backgroundColor: "transparent",
    fontSize: text.body,
    fontWeight: 400,
    letterSpacing: "-0.006em",
    whiteSpace: "nowrap",
    flexShrink: 0,
    transitionProperty: "color, background-color",
    transitionDuration: "100ms",
    zIndex: 1,
  },
  navItemActive: {
    color: colors.fg,
    fontWeight: 500,
  },
  // The page you are on: a grey tile that slides between items.
  navPill: {
    position: "absolute",
    inset: 0,
    borderRadius: radii.md,
    backgroundColor: colors.control,
    zIndex: -1,
  },
  navIcon: {
    display: "grid",
    placeItems: "center",
    color: "inherit",
    opacity: 0.8,
    flexShrink: 0,
  },
  navIconActive: {
    opacity: 1,
  },
  navCount: {
    marginLeft: "auto",
    fontSize: text.caption,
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
    gap: 10,
    width: "100%",
    height: 32,
    paddingLeft: 10,
    paddingRight: 10,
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
    fontSize: text.small,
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
    maxWidth: 1280,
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
  // A reading-width page keeps the same leading edge as a wide one, so the title does not
  // jump sideways when the student moves between pages.
  column: {
    width: "100%",
    maxWidth: 984,
  },
  columnWide: {
    maxWidth: "none",
  },

  // The page header sits straight on the page: a large, tight title, one line saying what the
  // page is, and the page's actions at the trailing edge.
  pageHead: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 16,
    flexWrap: "wrap",
    minHeight: 64,
    paddingTop: {
      default: 22,
      [MOBILE]: 14,
    },
    paddingBottom: {
      default: 20,
      [MOBILE]: 14,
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
    fontSize: text.page,
    lineHeight: leading.page,
    fontWeight: 600,
    letterSpacing: tracking.page,
    color: colors.fg,
  },
  topSub: {
    margin: 0,
    fontSize: text.body,
    lineHeight: leading.body,
    color: colors.muted,
  },
  topActions: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  // One white panel, lifted by a soft shadow, holds a page's content. Overview lays out its
  // own frames instead.
  sheet: {
    borderRadius: {
      default: radii.xl,
      [MOBILE]: radii.lg,
    },
    backgroundColor: colors.sheet,
    boxShadow: colors.shadowPane,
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
  // Hold the row's height before data arrives, or the foot grows and the links above it jump.
  if (!data) return <span aria-hidden {...stylex.props(s.footLink)} style={{ visibility: "hidden" }} />;
  if (data.meta.demo) {
    const exp = data.meta.demoExpiresAt;
    const nowMs = Date.parse(data.meta.now);
    const diffMs = exp ? Date.parse(exp) - nowMs : null;
    const label =
      diffMs === null || Number.isNaN(diffMs)
        ? "Demo workspace"
        : diffMs <= 0
          ? "Demo expired"
          : diffMs >= 2 * 3_600_000
            ? `Demo · ${Math.round(diffMs / 3_600_000)}h left`
            : diffMs >= 2 * 60_000
              ? `Demo · ${Math.round(diffMs / 60_000)}m left`
              : "Demo · expires soon";
    const tone = diffMs !== null && diffMs <= 2 * 3_600_000 ? s.syncIdle : s.syncOk;
    return (
      <Link href="/panel/connect/" title="Isolated demo copy with sample data" {...stylex.props(s.footLink)}>
        <span aria-hidden {...stylex.props(s.syncDot, tone)} />
        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
      </Link>
    );
  }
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
      {!syncing && !failed && !schedulerRunning ? <span style={{ fontSize: text.caption, opacity: 0.8 }}>Hourly off</span> : null}
    </Link>
  );
}

// The demo's one menu, on the "Demo" tag beside the wordmark: what this copy is, how long it
// lasts, and the one thing worth trying (connecting an agent). Kept out of the page itself so the
// overview reads exactly as it does for a real student.
function DemoMenu() {
  const { data } = usePanel();
  const router = useRouter();
  if (!data?.meta.demo) return null;
  const exp = data.meta.demoExpiresAt;
  const left = exp ? Date.parse(exp) - Date.parse(data.meta.now) : NaN;
  const lifetime = Number.isNaN(left)
    ? "It is deleted after a day."
    : left <= 0
      ? "It has expired."
      : left >= 2 * 3_600_000
        ? `It is deleted in ${Math.round(left / 3_600_000)} hours.`
        : `It is deleted in ${Math.max(1, Math.round(left / 60_000))} minutes.`;
  const sid = data.meta.demoSessionId;
  return (
    <Menu>
      <MenuTrigger aria-label="About this demo" {...stylex.props(s.brandTag)}>Demo</MenuTrigger>
      <MenuPopup align="start">
        <MenuNote>Your own copy, with made-up data. {lifetime}</MenuNote>
        <MenuItem onClick={() => router.push("/panel/connect/")}>
          <Plug size={13} strokeWidth={1.65} />
          Connect your agent
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={() => window.open("/privacy", "_blank", "noopener")}>Privacy</MenuItem>
        {sid ? <MenuItem onClick={() => void navigator.clipboard?.writeText(sid)}>Copy session ID {sid}</MenuItem> : null}
      </MenuPopup>
    </Menu>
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
        {
          href: "/panel/notes/",
          match: "/panel/notes",
          label: "Notes",
          icon: <StickyNote size={15} strokeWidth={1.6} />,
          badge: data?.overview.notebook?.openForAgent ? data.overview.notebook.openForAgent : undefined,
          badgeLabel: "waiting for your agent",
        },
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
      <div data-panel-root="" {...stylex.props(themeClass, s.root)}>
        <aside {...stylex.props(s.sidebar)}>
          <div {...stylex.props(s.brandHead)}>
            <Link href="/panel/" {...stylex.props(s.brandRow)} translate="no">
              <BrandBadge size={18} xstyle={s.brandMark} />
              <span {...stylex.props(s.brandText)}>
                <Wordmark />
              </span>
            </Link>
            <DemoMenu />
          </div>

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
  /** The page lays out its own frames (Overview); skip the shared sheet. */
  bare?: boolean;
  hero?: boolean;
  borderless?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div {...stylex.props(s.mainInner)}>
     <div {...stylex.props(s.column, wide && s.columnWide)}>
      <header {...stylex.props(s.pageHead)}>
        <div {...stylex.props(s.pageHeadText)}>
          <h1 {...stylex.props(s.topTitle)}>{title}</h1>
          {subtitle ? <div {...stylex.props(s.topSub)}>{subtitle}</div> : null}
        </div>
        {actions ? <div {...stylex.props(s.topActions)}>{actions}</div> : null}
      </header>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.12 }} {...stylex.props(!bare && s.sheet)}>
        {children}
      </motion.div>
     </div>
    </div>
  );
}
