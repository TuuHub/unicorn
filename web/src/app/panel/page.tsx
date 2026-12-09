"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  EyeOff,
  FileText,
  GripVertical,
  Pencil,
  Plus,
  RefreshCw,
} from "lucide-react";
import { ActivityChart } from "@/components/ActivityChart";
import { AskChip } from "@/components/AskChip";
import { ClientBadge, SourceDot } from "@/components/BrandMark";
import { PlanCheckbox } from "@/components/PlanCheckbox";
import { PageFrame } from "@/components/Shell";
import { dayKey, formatIn, internalHref, relativeTime, shortAgo } from "@/lib/date";
import { EASE_OUT, SPRING_GENTLE } from "@/lib/motion";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii } from "@/styles/tokens.stylex";
import type { BoardSlot, WidgetId, WidgetSize } from "@/types";

const TABLET = "@media (max-width: 1100px)";
const MOBILE = "@media (max-width: 680px)";

const s = stylex.create({
  asksBar: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
    marginBottom: 20,
  },
  asksLabel: {
    fontSize: 12.5,
    color: colors.muted,
    marginRight: 2,
  },
  asksMore: {
    marginLeft: 4,
    fontSize: 12.5,
    color: colors.muted,
    textDecoration: "underline",
    textDecorationColor: colors.faint,
    textUnderlineOffset: 3,
  },
  overdueAccent: {
    textDecoration: "underline",
    textDecorationColor: colors.danger,
    textDecorationThickness: 2,
    textUnderlineOffset: 5,
  },
  demoPill: {
    display: "inline-flex",
    alignItems: "center",
    height: 26,
    paddingLeft: 9,
    paddingRight: 9,
    borderRadius: radii.pill,
    backgroundColor: colors.surface2,
    color: colors.muted,
    fontSize: 12,
    fontWeight: 500,
    boxShadow: colors.shadowCard,
  },
  board: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(3, minmax(0, 1fr))",
      [TABLET]: "repeat(2, minmax(0, 1fr))",
      [MOBILE]: "minmax(0, 1fr)",
    },
    gap: 14,
    alignItems: "stretch",
  },
  widget: {
    display: "flex",
    flexDirection: "column",
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    boxShadow: colors.shadowCard,
    minWidth: 0,
  },
  widgetEditing: {
    boxShadow: `0 0 0 1.5px ${colors.faint}`,
  },
  spanS: {
    gridColumn: {
      default: "span 1",
      [MOBILE]: "1 / -1",
    },
  },
  spanM: {
    gridColumn: {
      default: "span 2",
      [TABLET]: "1 / -1",
      [MOBILE]: "1 / -1",
    },
  },
  spanL: {
    gridColumn: "1 / -1",
  },
  editStrip: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    paddingTop: 9,
    paddingBottom: 0,
    paddingLeft: 12,
    paddingRight: 12,
  },
  sizeGroup: {
    display: "inline-flex",
    gap: 2,
    padding: 2,
    borderRadius: radii.pill,
    backgroundColor: colors.control,
  },
  sizeBtn: {
    height: 22,
    minWidth: 26,
    paddingLeft: 7,
    paddingRight: 7,
    borderWidth: 0,
    borderRadius: radii.pill,
    backgroundColor: "transparent",
    color: colors.muted,
    fontSize: 11.5,
    fontWeight: 600,
    cursor: "pointer",
  },
  sizeBtnActive: {
    backgroundColor: colors.surface,
    color: colors.fg,
    boxShadow: colors.shadowCard,
  },
  widgetBodyDim: {
    opacity: 0.55,
    pointerEvents: "none",
    maxHeight: 200,
    overflow: "hidden",
  },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  listRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingTop: 9,
    paddingBottom: 9,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    fontSize: 13.5,
    minWidth: 0,
  },
  listRowFirst: {
    borderTopWidth: 0,
    paddingTop: 2,
  },
  rowGrow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  rowEnd: {
    flexShrink: 0,
    fontSize: 12,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    textAlign: "right",
  },
  dayBlock: {
    display: "grid",
    gridTemplateColumns: "48px minmax(0, 1fr)",
    gap: 10,
    paddingTop: 10,
    paddingBottom: 10,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  dayBlockFirst: {
    borderTopWidth: 0,
    paddingTop: 0,
  },
  dayBadge: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "start",
    width: 44,
    height: 46,
    borderRadius: radii.lg,
    backgroundColor: colors.surface2,
    lineHeight: 1.1,
  },
  dayBadgeLate: {
    backgroundColor: colors.dangerSoft,
    color: colors.dangerText,
  },
  dayBadgeToday: {
    backgroundColor: colors.fg,
    color: colors.surface,
  },
  dayDow: {
    fontSize: 10.5,
    fontWeight: 500,
    opacity: 0.75,
  },
  dayDom: {
    fontSize: 16,
    fontWeight: 600,
    fontVariantNumeric: "tabular-nums",
  },
  nowLine: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    marginTop: 4,
    marginBottom: 8,
    fontSize: 11,
    fontWeight: 600,
    color: colors.fg,
  },
  nowRule: {
    flex: 1,
    height: 1,
    backgroundColor: colors.fg,
    opacity: 0.5,
  },
  planMeter: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    marginBottom: 10,
  },
  planNum: {
    fontSize: 19,
    fontWeight: 600,
    letterSpacing: "-0.02em",
    fontVariantNumeric: "tabular-nums",
  },
  planTask: {
    display: "flex",
    alignItems: "center",
    gap: 9,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 6,
    paddingRight: 6,
    marginLeft: -6,
    marginRight: -6,
    borderRadius: radii.md,
    cursor: "pointer",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.surface2,
    },
    transitionProperty: "background-color",
    transitionDuration: "110ms",
  },
  doneText: {
    color: colors.muted,
    textDecoration: "line-through",
    textDecorationColor: colors.faint,
  },
  dock: {
    position: "sticky",
    bottom: 16,
    zIndex: 25,
    marginTop: 16,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    flexWrap: "wrap",
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 14,
    paddingRight: 14,
    borderRadius: radii.xl,
    backgroundColor: colors.surface,
    boxShadow: colors.shadowFloat,
  },
  tray: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
  },
  dockActions: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    marginLeft: "auto",
  },
});

const SIZES: WidgetSize[] = ["s", "m", "l"];
const ALL_WIDGET_IDS: WidgetId[] = ["due", "changes", "units", "briefs", "plan", "grades", "agents", "profile", "calls"];

export default function OverviewPage() {
  const { data, syncing, syncNow, togglePlanTask, saveBoardLayout, resetBoardLayout } = usePanel();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<BoardSlot[] | null>(null);

  const slots = editing && draft ? draft : data?.overview.boardLayout ?? [];

  const thisWeekPlan = useMemo(() => {
    if (!data) return null;
    return data.plans.items.find((p) => p.kind === "weekly" && p.subject === data.plans.currentWeek) ?? null;
  }, [data]);

  if (!data) return null;
  const nowMs = Date.parse(data.meta.now);
  const zone = data.meta.timezone;
  const todayKey = dayKey(data.meta.now, zone);

  const { overdue, ahead } = data.overview;
  const headline =
    overdue.length > 0 ? (
      <>
        <span {...stylex.props(s.overdueAccent)}>{overdue[0].title}</span> is {relativeTime(overdue[0].dueAt!, nowMs).replace(/ ago$/, "")} late
      </>
    ) : ahead.length > 0 ? (
      <>
        Next up: {ahead[0].course ? `${ahead[0].course} ` : ""}
        {ahead[0].title}
      </>
    ) : (
      "Clear week ahead"
    );

  const subtitle =
    overdue.length > 0
      ? `${overdue[0].course ? `${overdue[0].course} · ` : ""}${ahead.length} more due soon.`
      : ahead.length > 0
        ? `Due ${ahead[0].dueAt ? relativeTime(ahead[0].dueAt, nowMs) : "soon"} · ${ahead.length} upcoming in 14 days.`
        : "Nothing overdue or due in the next 14 days.";

  const startEdit = () => {
    setDraft(data.overview.boardLayout.map((x) => ({ ...x })));
    setEditing(true);
  };
  const cancelEdit = () => {
    setEditing(false);
    setDraft(null);
  };
  const commitEdit = async () => {
    if (!draft) return;
    setEditing(false);
    await saveBoardLayout(draft);
    setDraft(null);
  };
  const handleReset = async () => {
    setEditing(false);
    setDraft(null);
    await resetBoardLayout();
  };

  const hiddenIds = ALL_WIDGET_IDS.filter((id) => !slots.some((sl) => sl.id === id));

  const renderWidgetBody = (id: WidgetId) => {
    switch (id) {
      case "due": {
        const grouped = new Map<string, typeof ahead>();
        for (const item of ahead.slice(0, 10)) {
          const dk = item.dueAt ? dayKey(item.dueAt, zone) : "soon";
          grouped.set(dk, [...(grouped.get(dk) ?? []), item]);
        }
        const dayEntries = [...grouped.entries()];
        if (overdue.length === 0 && dayEntries.length === 0) {
          return <div {...stylex.props(ui.empty)}>Nothing due in the next 14 days.</div>;
        }
        return (
          <div>
            {overdue.length > 0 ? (
              <>
                <div {...stylex.props(s.dayBlock, s.dayBlockFirst)}>
                  <div {...stylex.props(s.dayBadge, s.dayBadgeLate)}>
                    <span {...stylex.props(s.dayDow)}>Late</span>
                    <span {...stylex.props(s.dayDom)}>{overdue.length}</span>
                  </div>
                  <ul {...stylex.props(s.list)}>
                    {overdue.map((item, idx) => (
                      <li key={`${item.source}:${item.itemId}`} {...stylex.props(s.listRow, idx === 0 && s.listRowFirst)}>
                        <span {...stylex.props(s.rowGrow)}>
                          <SourceDot hue="#e5484d" size={6} />
                          {item.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{item.course}</span> : null}
                          <span {...stylex.props(ui.truncate)}>{item.title}</span>
                        </span>
                        <span {...stylex.props(s.rowEnd, ui.dangerText)}>
                          {item.dueAt ? relativeTime(item.dueAt, nowMs) : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div {...stylex.props(s.nowLine)}>
                  <span>Now {formatIn(data.meta.now, zone, { hour: "2-digit", minute: "2-digit", hour12: false })}</span>
                  <span {...stylex.props(s.nowRule)} />
                </div>
              </>
            ) : null}
            {dayEntries.map(([dk, items], dIdx) => {
              const firstIso = items[0].dueAt ?? data.meta.now;
              const isToday = dk === todayKey;
              return (
                <div key={dk} {...stylex.props(s.dayBlock, dIdx === 0 && overdue.length === 0 && s.dayBlockFirst)}>
                  <div {...stylex.props(s.dayBadge, isToday && s.dayBadgeToday)}>
                    <span {...stylex.props(s.dayDow)}>{formatIn(firstIso, zone, { weekday: "short" })}</span>
                    <span {...stylex.props(s.dayDom)}>{formatIn(firstIso, zone, { day: "numeric" })}</span>
                  </div>
                  <ul {...stylex.props(s.list)}>
                    {items.map((item, idx) => {
                      const hoursAway = item.dueAt ? (Date.parse(item.dueAt) - nowMs) / 3_600_000 : 999;
                      const dotHue = item.handedIn ? "#3aa76a" : hoursAway <= 48 ? "#e8a23a" : "#a3a2ad";
                      return (
                        <li key={`${item.source}:${item.itemId}`} {...stylex.props(s.listRow, idx === 0 && s.listRowFirst)}>
                          <span {...stylex.props(s.rowGrow)}>
                            <SourceDot hue={dotHue} size={6} />
                            {item.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{item.course}</span> : null}
                            <span {...stylex.props(ui.truncate, item.handedIn && s.doneText)}>{item.title}</span>
                          </span>
                          <span {...stylex.props(s.rowEnd)}>
                            {item.dueAt ? formatIn(item.dueAt, zone, { hour: "2-digit", minute: "2-digit", hour12: false }) : ""}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        );
      }

      case "changes": {
        const list = data.overview.recentChanges.slice(0, 7);
        if (list.length === 0) return <div {...stylex.props(ui.empty)}>Nothing yet. Changes show up after each sync.</div>;
        return (
          <ul {...stylex.props(s.list)}>
            {list.map((ch, idx) => {
              const target = internalHref(ch.href);
              const badgeStyle =
                ch.type === "deadline.changed"
                  ? ui.badgeWarn
                  : ch.type === "grade.changed"
                    ? ui.badgeOk
                    : ch.type === "notice.posted"
                      ? ui.badgeOpal
                      : undefined;
              const shortType =
                ch.type === "deadline.changed"
                  ? "Moved"
                  : ch.type === "grade.changed"
                    ? "Grade"
                    : ch.type === "notice.posted"
                      ? "Notice"
                      : ch.type === "item.added"
                        ? "New"
                        : "Updated";
              return (
                <li key={ch.seq} {...stylex.props(s.listRow, idx === 0 && s.listRowFirst)}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div {...stylex.props(s.rowGrow)}>
                      {ch.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{ch.course}</span> : null}
                      {target && ch.external ? (
                        <a href={target} target="_blank" rel="noopener noreferrer" {...stylex.props(ui.truncate)}>
                          {ch.title}
                        </a>
                      ) : target ? (
                        <Link href={target} {...stylex.props(ui.truncate)}>
                          {ch.title}
                        </Link>
                      ) : (
                        <span {...stylex.props(ui.truncate)}>{ch.title}</span>
                      )}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 3 }}>
                      <span {...stylex.props(ui.badge, badgeStyle)}>{shortType}</span>
                      <SourceDot hue={ch.sourceHue} size={6} />
                      <span {...stylex.props(ui.muted, ui.small)}>{ch.sourceName}</span>
                    </div>
                  </div>
                  <span {...stylex.props(s.rowEnd)}>{shortAgo(ch.createdAt, nowMs)}</span>
                </li>
              );
            })}
          </ul>
        );
      }

      case "plan": {
        if (!thisWeekPlan) {
          return (
            <div {...stylex.props(ui.empty)}>
              <p style={{ margin: 0 }}>No plan for this week.</p>
              <AskChip align="center" line="Plan my week." />
            </div>
          );
        }
        const tasks = thisWeekPlan.blocks.flatMap((b) => (b.type === "tasks" ? b.items : []));
        const visibleTasks = tasks.filter((t) => !t.checked).slice(0, 5);
        const shownTasks = visibleTasks.length > 0 ? visibleTasks : tasks.slice(0, 5);
        const pct = thisWeekPlan.total > 0 ? (thisWeekPlan.done / thisWeekPlan.total) * 100 : 0;
        return (
          <div data-overview-plan>
            <div {...stylex.props(s.planMeter)}>
              <strong {...stylex.props(s.planNum)}>
                {thisWeekPlan.done}/{thisWeekPlan.total}
              </strong>
              <div {...stylex.props(ui.progressTrack)} style={{ flex: 1 }}>
                <motion.span
                  animate={{ width: `${pct}%` }}
                  transition={{ duration: 0.25, ease: EASE_OUT }}
                  {...stylex.props(ui.progressFill, thisWeekPlan.total > 0 && thisWeekPlan.done === thisWeekPlan.total && ui.progressFillDone)}
                />
              </div>
            </div>
            <ul {...stylex.props(s.list)}>
              {shownTasks.map((t) => (
                <li
                  key={t.line}
                  onClick={() => togglePlanTask(thisWeekPlan.key, t.line, t.text)}
                  {...stylex.props(s.planTask)}
                >
                  <PlanCheckbox
                    size="sm"
                    checked={t.checked}
                    label={t.text}
                    onToggle={() => togglePlanTask(thisWeekPlan.key, t.line, t.text)}
                  />
                  <span {...stylex.props(ui.truncate, t.checked && s.doneText)} style={{ fontSize: 13.5, flex: 1 }}>
                    {t.text.replace(/[*_`]/g, "")}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        );
      }

      case "units": {
        if (data.units.length === 0) return <div {...stylex.props(ui.empty)}>Units appear after the first sync.</div>;
        return (
          <ul {...stylex.props(s.list)}>
            {data.units.map((u, idx) => (
              <li key={u.code} {...stylex.props(s.listRow, idx === 0 && s.listRowFirst)}>
                <Link href={`/panel/units/?code=${encodeURIComponent(u.code)}`} {...stylex.props(s.rowGrow)}>
                  <span {...stylex.props(ui.badge, ui.badgeCourse)} style={{ minWidth: 68, justifyContent: "center" }}>
                    {u.code}
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div {...stylex.props(ui.truncate)} style={{ fontWeight: 500 }}>
                      {u.shortName || u.title || u.code}
                    </div>
                    {u.nextDue ? (
                      <div {...stylex.props(ui.muted, ui.small, ui.truncate)}>
                        Next: {u.nextDue.title}
                      </div>
                    ) : null}
                  </div>
                </Link>
                <span {...stylex.props(s.rowEnd)}>{u.due30d} due</span>
              </li>
            ))}
          </ul>
        );
      }

      case "briefs": {
        const unread = data.briefs.filter((b) => !b.readAt).slice(0, 5);
        if (unread.length === 0) {
          return (
            <div {...stylex.props(ui.empty)}>
              <CheckCircle2 size={20} strokeWidth={1.6} style={{ opacity: 0.5 }} />
              <span>You’re caught up.</span>
            </div>
          );
        }
        return (
          <ul {...stylex.props(s.list)}>
            {unread.map((b, idx) => (
              <li key={b.id} {...stylex.props(s.listRow, idx === 0 && s.listRowFirst)}>
                <Link href="/panel/briefs/" {...stylex.props(s.rowGrow)}>
                  <FileText size={14} strokeWidth={1.6} style={{ opacity: 0.6, flexShrink: 0 }} />
                  <span {...stylex.props(ui.truncate)}>{b.title}</span>
                </Link>
                <span {...stylex.props(s.rowEnd)}>{shortAgo(b.createdAt, nowMs)}</span>
              </li>
            ))}
          </ul>
        );
      }

      case "grades": {
        const marked = data.grades
          .filter((g) => g.grade)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.order - a.order)
          .slice(0, 6);
        if (marked.length === 0) return <div {...stylex.props(ui.empty)}>No grades yet.</div>;
        return (
          <ul {...stylex.props(s.list)}>
            {marked.map((g, idx) => (
              <li key={`${g.course}-${g.itemId}`} {...stylex.props(s.listRow, idx === 0 && s.listRowFirst)}>
                <span {...stylex.props(s.rowGrow)}>
                  {g.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{g.course}</span> : null}
                  <span {...stylex.props(ui.truncate)}>{g.title}</span>
                </span>
                <span {...stylex.props(s.rowEnd)} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <strong {...stylex.props(ui.fgText)}>{g.percent !== null ? `${g.percent}%` : g.grade}</strong>
                  {g.band ? (
                    <span {...stylex.props(ui.badge, g.band.tier <= 2 ? ui.badgeOk : g.band.tier === 4 ? ui.badgeWarn : g.band.tier === 5 ? ui.badgeDanger : undefined)}>
                      {g.band.label}
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        );
      }

      case "agents": {
        const weekCalls = data.activity.stats.daily7d.reduce((sum, d) => sum + d.calls, 0);
        return (
          <div>
            <p {...stylex.props(ui.muted)} style={{ margin: "0 0 10px", fontSize: 13 }}>
              <strong {...stylex.props(ui.tabular, ui.fgText)} style={{ fontSize: 19, fontWeight: 600, marginRight: 4 }}>
                {weekCalls}
              </strong>
              calls in 7 days
            </p>
            <ActivityChart days={data.activity.stats.daily7d} compact />
          </div>
        );
      }

      case "profile": {
        const user = data.memory.stores.find((st) => st.target === "user");
        if (!user || user.items.length === 0) {
          return (
            <div {...stylex.props(ui.empty)}>
              <p style={{ margin: 0 }}>No profile facts yet.</p>
              <AskChip align="center" line="Get to know me." />
            </div>
          );
        }
        return (
          <ul {...stylex.props(s.list)}>
            {user.items.slice(0, 5).map((item, idx) => (
              <li key={item.id} {...stylex.props(s.listRow, idx === 0 && s.listRowFirst)}>
                <span>{item.text}</span>
              </li>
            ))}
          </ul>
        );
      }

      case "calls": {
        const entries = data.overview.recentActivity.slice(0, 6);
        if (entries.length === 0) return <div {...stylex.props(ui.empty)}>No recent calls yet.</div>;
        return (
          <ul {...stylex.props(s.list)}>
            {entries.map((entry, idx) => (
              <li key={entry.id} {...stylex.props(s.listRow, idx === 0 && s.listRowFirst)}>
                <span {...stylex.props(s.rowGrow)}>
                  <ClientBadge actorId={entry.actorId} size="sm" />
                  <span {...stylex.props(ui.mono, ui.truncate)} style={{ fontSize: 12.5 }}>
                    {entry.name}
                  </span>
                </span>
                <span {...stylex.props(s.rowEnd)}>{shortAgo(entry.at, nowMs)}</span>
              </li>
            ))}
          </ul>
        );
      }
    }
  };

  const widgetLinks: Partial<Record<WidgetId, { href: string; label: string }>> = {
    due: { href: "/panel/due/", label: "All deadlines" },
    changes: { href: "/panel/changes/", label: "All" },
    units: { href: "/panel/units/", label: "All units" },
    briefs: { href: "/panel/briefs/", label: "Briefs" },
    plan: { href: "/panel/plans/", label: "Plans" },
    grades: { href: "/panel/grades/", label: "All grades" },
    agents: { href: "/panel/activity/", label: "Activity" },
    profile: { href: "/panel/memory/", label: "Memory" },
    calls: { href: "/panel/activity/", label: "All calls" },
  };

  const widgetCount = (id: WidgetId): number | undefined => {
    if (id === "due") return overdue.length + ahead.length || undefined;
    if (id === "briefs") return data.meta.unreadBriefCount || undefined;
    return undefined;
  };

  return (
    <PageFrame
      hero
      title={headline}
      subtitle={subtitle}
      wide
      actions={
        <>
          {data.meta.demo ? <span {...stylex.props(s.demoPill)}>Demo data</span> : null}
          {!editing ? (
            <button type="button" onClick={startEdit} data-board-edit {...stylex.props(ui.btn, ui.btnSecondary)}>
              <Pencil size={13} strokeWidth={1.75} />
              <span>Customize</span>
            </button>
          ) : null}
          <button type="button" onClick={() => void syncNow()} disabled={syncing} {...stylex.props(ui.btn, ui.btnSecondary)}>
            <RefreshCw size={13} strokeWidth={1.75} style={syncing ? { animation: "spin 0.75s linear infinite" } : undefined} />
            <span>{syncing ? "Syncing…" : "Sync now"}</span>
          </button>
        </>
      }
    >
      {data.overview.asks.length > 0 ? (
        <div {...stylex.props(s.asksBar)}>
          <span {...stylex.props(s.asksLabel)}>Ask your agent</span>
          {data.overview.asks.map((line) => (
            <AskChip key={line} line={line} />
          ))}
          <Link href="/panel/playbooks/" {...stylex.props(s.asksMore)}>
            All playbooks
          </Link>
        </div>
      ) : null}

      <div {...stylex.props(s.board)} data-board data-editing={editing ? "1" : undefined}>
        {slots.map((slot, index) => {
          const title = data.overview.widgetsMeta[slot.id] ?? slot.id;
          const more = widgetLinks[slot.id];
          const count = widgetCount(slot.id);
          const spanStyle = slot.size === "l" ? s.spanL : slot.size === "m" ? s.spanM : s.spanS;
          return (
            <motion.section
              key={slot.id}
              layout
              transition={SPRING_GENTLE}
              data-widget={slot.id}
              data-size={slot.size}
              {...stylex.props(s.widget, spanStyle, editing && s.widgetEditing)}
            >
              {editing ? (
                <div {...stylex.props(s.editStrip)}>
                  <GripVertical size={14} style={{ opacity: 0.4 }} />
                  <div {...stylex.props(s.sizeGroup)} role="group" aria-label="Widget width">
                    {SIZES.map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        data-size={sz}
                        aria-pressed={slot.size === sz}
                        onClick={() =>
                          setDraft((cur) => (cur ? cur.map((x) => (x.id === slot.id ? { ...x, size: sz } : x)) : cur))
                        }
                        {...stylex.props(s.sizeBtn, slot.size === sz && s.sizeBtnActive)}
                      >
                        {sz.toUpperCase()}
                      </button>
                    ))}
                  </div>
                  <div style={{ marginLeft: "auto", display: "inline-flex", gap: 4 }}>
                    <button
                      type="button"
                      disabled={index === 0}
                      aria-label="Move earlier"
                      onClick={() =>
                        setDraft((cur) => {
                          if (!cur || index === 0) return cur;
                          const copy = [...cur];
                          [copy[index - 1], copy[index]] = [copy[index], copy[index - 1]];
                          return copy;
                        })
                      }
                      {...stylex.props(ui.btn, ui.btnSecondary, ui.btnIcon)}
                    >
                      <ArrowUp size={13} />
                    </button>
                    <button
                      type="button"
                      disabled={index === slots.length - 1}
                      aria-label="Move later"
                      onClick={() =>
                        setDraft((cur) => {
                          if (!cur || index >= cur.length - 1) return cur;
                          const copy = [...cur];
                          [copy[index], copy[index + 1]] = [copy[index + 1], copy[index]];
                          return copy;
                        })
                      }
                      {...stylex.props(ui.btn, ui.btnSecondary, ui.btnIcon)}
                    >
                      <ArrowDown size={13} />
                    </button>
                    <button
                      type="button"
                      aria-label={`Hide ${title}`}
                      onClick={() => setDraft((cur) => (cur ? cur.filter((x) => x.id !== slot.id) : cur))}
                      {...stylex.props(ui.btn, ui.btnSecondary, ui.btnIcon)}
                    >
                      <EyeOff size={13} />
                    </button>
                  </div>
                </div>
              ) : null}

              <div {...stylex.props(ui.cardHeadRow)}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <h2 {...stylex.props(ui.cardTitle)}>{title}</h2>
                  {count !== undefined ? (
                    <span {...stylex.props(ui.badge, ui.tabular)}>
                      {count}
                    </span>
                  ) : null}
                </div>
                {more ? (
                  <Link href={more.href} {...stylex.props(ui.moreLink)}>
                    <span>{more.label}</span>
                    <ArrowRight size={13} strokeWidth={1.7} />
                  </Link>
                ) : null}
              </div>

              <div {...stylex.props(ui.cardBody, editing && s.widgetBodyDim)} style={{ flex: 1 }}>
                {renderWidgetBody(slot.id)}
              </div>
            </motion.section>
          );
        })}
      </div>

      <AnimatePresence>
        {editing ? (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 10 }}
            transition={{ duration: 0.16, ease: EASE_OUT }}
            {...stylex.props(s.dock)}
            data-board-bar
          >
            <div {...stylex.props(s.tray)}>
              <span {...stylex.props(ui.muted, ui.small)}>
                {hiddenIds.length > 0 ? "Add widget:" : "All widgets shown"}
              </span>
              {hiddenIds.map((id) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setDraft((cur) => (cur ? [...cur, { id, size: "s" }] : cur))}
                  {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
                >
                  <Plus size={13} />
                  <span>{data.overview.widgetsMeta[id]}</span>
                </button>
              ))}
            </div>
            <div {...stylex.props(s.dockActions)}>
              <button type="button" onClick={() => void handleReset()} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                Reset to default
              </button>
              <button type="button" onClick={cancelEdit} data-board-cancel {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
                Cancel
              </button>
              <button type="button" onClick={() => void commitEdit()} {...stylex.props(ui.btn, ui.btnSm)}>
                Save layout
              </button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </PageFrame>
  );
}
