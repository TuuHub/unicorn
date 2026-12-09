"use client";

import React, { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { motion } from "motion/react";
import { Calendar, Clock, Download, Kanban, List } from "lucide-react";
import { SourceDot } from "@/components/BrandMark";
import { SegmentedControl } from "@/components/SegmentedControl";
import { PageFrame } from "@/components/Shell";
import { formatIn, internalHref, relativeTime } from "@/lib/date";
import { SPRING_SNAPPY } from "@/lib/motion";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii } from "@/styles/tokens.stylex";
import type { SerializedItem } from "@/types";

const s = stylex.create({
  toolbar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    flexWrap: "wrap",
    marginBottom: 16,
  },
  board: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(240px, 100%), 1fr))",
    gap: 14,
    alignItems: "start",
  },
  lane: {
    backgroundColor: colors.surface2,
    borderRadius: radii.md,
    paddingTop: 10,
    paddingBottom: 8,
    paddingLeft: 8,
    paddingRight: 8,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
  },
  laneHead: {
    display: "flex",
    alignItems: "center",
    gap: 7,
    paddingTop: 2,
    paddingBottom: 10,
    paddingLeft: 4,
    paddingRight: 4,
    fontSize: 12.5,
    fontWeight: 560,
    color: colors.fg,
  },
  laneCards: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  taskCard: {
    display: "block",
    backgroundColor: colors.surface,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":hover": colors.faint,
    },
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 11,
    paddingRight: 11,
    transitionProperty: "border-color, transform",
    transitionDuration: "130ms",
    transform: {
      default: "none",
      ":active": "scale(0.99)",
    },
  },
  taskTop: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  when: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    fontSize: 11.5,
    color: colors.muted,
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  },
  whenLate: {
    color: colors.dangerText,
  },
  taskTitle: {
    marginTop: 7,
    marginBottom: 6,
    fontSize: 13.5,
    fontWeight: 550,
    lineHeight: 1.4,
    color: colors.fg,
  },
  taskMeta: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    fontSize: 12,
    color: colors.muted,
    flexWrap: "wrap",
  },
  laneEmpty: {
    paddingTop: 18,
    paddingBottom: 18,
    textAlign: "center",
    fontSize: 12.5,
    color: colors.muted,
  },
  listRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingTop: 10,
    paddingBottom: 10,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  listRowFirst: {
    borderTopWidth: 0,
    paddingTop: 2,
  },
});

function DeadlinesContent() {
  const params = useSearchParams();
  const { data } = usePanel();
  const [days, setDays] = useState<"14" | "30" | "60">(() => {
    const p = params.get("days");
    return p === "14" || p === "60" ? p : "30";
  });
  const [course, setCourse] = useState<string>(() => params.get("course") ?? "");
  const [view, setView] = useState<"board" | "list">("board");

  const nowMs = data ? Date.parse(data.meta.now) : Date.now();
  const zone = data?.meta.timezone ?? "Australia/Melbourne";

  const filtered = useMemo(() => {
    if (!data) return [];
    const maxDays = Number(days);
    return data.deadlines.filter((item) => {
      if (course && item.course !== course) return false;
      if (!item.dueAt) return true;
      const diffDays = (Date.parse(item.dueAt) - nowMs) / 86_400_000;
      return diffDays <= maxDays;
    });
  }, [course, data, days, nowMs]);

  const [showPastDone, setShowPastDone] = useState(false);

  const { lanes, pastDone } = useMemo(() => {
    const overdue: SerializedItem[] = [];
    const thisWeek: SerializedItem[] = [];
    const nextWeek: SerializedItem[] = [];
    const later: SerializedItem[] = [];
    const completed: SerializedItem[] = [];
    for (const item of filtered) {
      const dueMs = item.dueAt ? Date.parse(item.dueAt) : nowMs + 999 * 86_400_000;
      const diffDays = (dueMs - nowMs) / 86_400_000;
      if (diffDays < 0 && item.handedIn) completed.push(item);
      else if (diffDays < 0) overdue.push(item);
      else if (diffDays <= 7) thisWeek.push(item);
      else if (diffDays <= 14) nextWeek.push(item);
      else later.push(item);
    }
    return {
      lanes: [
        { id: "overdue", label: "Overdue", hue: "#dc2626", items: overdue, hideEmpty: true },
        { id: "week", label: "This week", hue: "#ea580c", items: thisWeek, hideEmpty: false },
        { id: "next", label: "Next week", hue: "#5e6ad2", items: nextWeek, hideEmpty: false },
        { id: "later", label: "Later", hue: "#9ca3af", items: later, hideEmpty: false },
      ].filter((l) => !l.hideEmpty || l.items.length > 0),
      pastDone: completed,
    };
  }, [filtered, nowMs]);

  if (!data) return null;

  const icsHref = `/panel/due.ics${course ? `?course=${encodeURIComponent(course)}` : ""}`;

  const renderCard = (item: SerializedItem, isLate: boolean) => {
    const href = internalHref(item.href);
    const whenText = item.dueAt
      ? formatIn(item.dueAt, zone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })
      : "";
    const inner = (
      <>
        <div {...stylex.props(s.taskTop)}>
          {item.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{item.course}</span> : <span />}
          {whenText ? (
            <span {...stylex.props(s.when, isLate && s.whenLate)}>
              <Clock size={12} strokeWidth={1.7} />
              <span>{whenText}</span>
            </span>
          ) : null}
        </div>
        <div {...stylex.props(s.taskTitle)}>{item.title}</div>
        <div {...stylex.props(s.taskMeta)}>
          <SourceDot hue={item.sourceHue} size={6} />
          <span>{item.sourceName}</span>
          <span>·</span>
          <span>{item.dueAt ? relativeTime(item.dueAt, nowMs) : item.kind}</span>
          {item.state ? (
            <span {...stylex.props(ui.badge, item.handedIn && ui.badgeOk)} style={{ marginLeft: "auto" }}>
              {item.state}
            </span>
          ) : null}
        </div>
      </>
    );

    if (href && item.external) {
      return (
        <a key={`${item.source}:${item.itemId}`} href={href} target="_blank" rel="noopener noreferrer" {...stylex.props(s.taskCard)}>
          {inner}
        </a>
      );
    }
    if (href) {
      return (
        <Link key={`${item.source}:${item.itemId}`} href={href} {...stylex.props(s.taskCard)}>
          {inner}
        </Link>
      );
    }
    return (
      <div key={`${item.source}:${item.itemId}`} {...stylex.props(s.taskCard)}>
        {inner}
      </div>
    );
  };

  return (
    <PageFrame
      title="Deadlines"
      subtitle={`Every dated item from Moodle, Canvas and Ed, in ${zone}. Overdue items stay listed until marked done.`}
      wide
      actions={
        <>
          <SegmentedControl
            layoutKey="due-view"
            value={view}
            onChange={setView}
            ariaLabel="View mode"
            options={[
              { value: "board", label: "Board", icon: <Kanban size={13} /> },
              { value: "list", label: "List", icon: <List size={13} /> },
            ]}
          />
          <a href={icsHref} {...stylex.props(ui.btn, ui.btnSecondary)}>
            <Download size={13} strokeWidth={1.75} />
            <span>Calendar (.ics)</span>
          </a>
        </>
      }
    >
      <div {...stylex.props(s.toolbar)}>
        <SegmentedControl
          layoutKey="due-days"
          value={days}
          onChange={setDays}
          ariaLabel="Time horizon"
          options={[
            { value: "14", label: "14 days" },
            { value: "30", label: "30 days" },
            { value: "60", label: "60 days" },
          ]}
        />
        {data.courses.length > 0 ? (
          <SegmentedControl
            layoutKey="due-course"
            value={course}
            onChange={setCourse}
            ariaLabel="Filter by unit"
            options={[
              { value: "", label: "All units" },
              ...data.courses.map((c) => ({ value: c, label: c })),
            ]}
          />
        ) : null}
      </div>

      {filtered.length === 0 ? (
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody, ui.empty)}>
            <Calendar size={22} strokeWidth={1.6} style={{ opacity: 0.5 }} />
            <span>Nothing due in the next {days} days.</span>
          </div>
        </section>
      ) : view === "board" ? (
        <div {...stylex.props(s.board)} data-due-board>
          {lanes.map((lane) => (
            <motion.section key={lane.id} layout transition={SPRING_SNAPPY} {...stylex.props(s.lane)}>
              <div {...stylex.props(s.laneHead)}>
                <SourceDot hue={lane.hue} size={7} />
                <span>{lane.label}</span>
                <span {...stylex.props(ui.muted, ui.small, ui.tabular)}>
                  {lane.items.length}
                </span>
              </div>
              <div {...stylex.props(s.laneCards)}>
                {lane.items.length === 0 ? (
                  <div {...stylex.props(s.laneEmpty)}>Nothing here</div>
                ) : (
                  lane.items.map((item) => renderCard(item, lane.id === "overdue"))
                )}
              </div>
            </motion.section>
          ))}
        </div>
      ) : (
        <section {...stylex.props(ui.card)}>
          <div {...stylex.props(ui.cardBody)}>
            {filtered.map((item, idx) => {
              const isLate = Boolean(item.dueAt && Date.parse(item.dueAt) < nowMs && !item.handedIn);
              return (
                <div key={`${item.source}:${item.itemId}`} {...stylex.props(s.listRow, idx === 0 && s.listRowFirst)}>
                  <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0, flex: 1 }}>
                    <SourceDot hue={isLate ? "#dc2626" : item.handedIn ? "#16a34a" : item.sourceHue} size={7} />
                    {item.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{item.course}</span> : null}
                    <span {...stylex.props(ui.truncate)} style={{ fontWeight: 500 }}>
                      {item.title}
                    </span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                    {item.state ? <span {...stylex.props(ui.badge, item.handedIn && ui.badgeOk)}>{item.state}</span> : null}
                    <span {...stylex.props(s.when, isLate && s.whenLate)}>
                      {item.dueAt ? formatIn(item.dueAt, zone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : ""}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
      {view === "board" && pastDone.length > 0 ? (
        <section {...stylex.props(ui.card)} style={{ marginTop: 18 }}>
          <div
            {...stylex.props(ui.cardHeadRow)}
            style={showPastDone ? undefined : { borderBottomColor: "transparent" }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <SourceDot hue="#16a34a" size={6} />
              <h2 {...stylex.props(ui.cardTitle)}>Submitted earlier</h2>
              <span {...stylex.props(ui.badge, ui.badgeOk, ui.tabular)}>{pastDone.length}</span>
            </div>
            <button
              type="button"
              onClick={() => setShowPastDone((v) => !v)}
              {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}
            >
              {showPastDone ? "Hide" : "Show"}
            </button>
          </div>
          {showPastDone ? (
            <div {...stylex.props(ui.cardBody)}>
              {pastDone.map((item, idx) => (
                <div key={`${item.source}:${item.itemId}`} {...stylex.props(s.listRow, idx === 0 && s.listRowFirst)}>
                  <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0, flex: 1 }}>
                    <SourceDot hue="#16a34a" size={6} />
                    {item.course ? <span {...stylex.props(ui.badge, ui.badgeCourse)}>{item.course}</span> : null}
                    <span {...stylex.props(ui.truncate)} style={{ fontWeight: 500 }}>
                      {item.title}
                    </span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                    {item.state ? <span {...stylex.props(ui.badge, ui.badgeOk)}>{item.state}</span> : null}
                    <span {...stylex.props(s.when)}>
                      {item.dueAt ? formatIn(item.dueAt, zone, { weekday: "short", day: "numeric", month: "short" }) : ""}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}
    </PageFrame>
  );
}

export default function DeadlinesPage() {
  return (
    <Suspense fallback={null}>
      <DeadlinesContent />
    </Suspense>
  );
}
