"use client";

import React, { Suspense, useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import * as stylex from "@stylexjs/stylex";
import { Calendar, Check, ChevronRight, Download, EyeOff, Ellipsis, Undo2 } from "lucide-react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/Menu";
import { SegmentedControl } from "@/components/SegmentedControl";
import { Collapse } from "@/components/Collapse";
import { PageFrame } from "@/components/Shell";
import { Suggestions } from "@/components/Suggestions";
import { StatusRing, dueStatus } from "@/components/StatusIcon";
import { formatIn, internalHref, relativeTime } from "@/lib/date";
import { usePanelActions, usePanelData } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii, text } from "@/styles/tokens.stylex";
import type { SerializedItem } from "@/types";

const s = stylex.create({
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
    marginBottom: 20,
  },
  group: {
    marginBottom: 24,
  },
  groupHead: {
    display: "flex",
    alignItems: "baseline",
    gap: 8,
    paddingBottom: 6,
    marginBottom: 2,
    fontSize: text.caption,
    fontWeight: 500,
    color: colors.muted,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  groupHeadLate: {
    color: colors.dangerText,
  },
  count: {
    fontVariantNumeric: "tabular-nums",
    color: colors.faint,
    fontWeight: 500,
  },
  rowWrap: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 2,
  },
  rowLink: {
    flex: 1,
    minWidth: 0,
  },
  rowMenu: {
    flexShrink: 0,
    display: "grid",
    placeItems: "center",
    width: 28,
    height: 28,
    marginRight: -8,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.control },
    color: { default: colors.muted, ":hover": colors.fg },
    cursor: "pointer",
  },
  marked: {
    fontSize: text.caption,
    color: colors.muted,
    flexShrink: 0,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minHeight: 40,
    paddingLeft: 8,
    paddingRight: 8,
    marginLeft: -8,
    marginRight: -8,
    borderRadius: radii.sm,
    color: colors.fg,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.surface2,
    },
    transitionProperty: "background-color",
    transitionDuration: "120ms",
  },
  title: {
    flex: 1,
    minWidth: 0,
    fontWeight: 500,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  titleDone: {
    color: colors.muted,
  },
  course: {
    fontSize: text.caption,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    flexShrink: 0,
    width: 64,
  },
  state: {
    fontSize: text.caption,
    color: colors.muted,
    flexShrink: 0,
  },
  rel: {
    fontSize: text.small,
    color: colors.fg2,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    flexShrink: 0,
    width: 92,
    textAlign: "right",
  },
  relLate: {
    color: colors.dangerText,
  },
  when: {
    fontSize: text.caption,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    flexShrink: 0,
    width: 132,
    textAlign: "right",
    display: {
      default: "block",
      "@media (max-width: 720px)": "none",
    },
  },
  disclose: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    height: 28,
    paddingLeft: 0,
    paddingRight: 0,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: "transparent",
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    fontSize: text.caption,
    fontWeight: 500,
    cursor: "pointer",
  },
  chevron: {
    transitionProperty: "transform",
    transitionDuration: "160ms",
  },
  chevronOpen: {
    transform: "rotate(90deg)",
  },
});

// States worth a word on the row. "new" (not yet submitted) is the default and says nothing.
const QUIET_STATES = new Set(["new", "open", ""]);

function DeadlinesContent() {
  const params = useSearchParams();
  const { data } = usePanelData();
  const { markDeadline } = usePanelActions();
  const router = useRouter();
  const [days, setDaysState] = useState<"14" | "30" | "60">(() => {
    const p = params.get("days");
    return p === "14" || p === "60" ? p : "30";
  });
  const [course, setCourseState] = useState<string>(() => params.get("course") ?? "");
  const [showPastDone, setShowPastDone] = useState(false);
  const [showHidden, setShowHidden] = useState(false);

  const syncUrl = useCallback((nextCourse: string, nextDays: "14" | "30" | "60") => {
    const q = new URLSearchParams();
    if (nextCourse) q.set("course", nextCourse);
    if (nextDays !== "30") q.set("days", nextDays);
    const qs = q.toString();
    window.history.replaceState(null, "", qs ? `/panel/due/?${qs}` : "/panel/due/");
  }, []);

  const setDays = useCallback(
    (next: "14" | "30" | "60") => {
      setDaysState(next);
      syncUrl(course, next);
    },
    [course, syncUrl],
  );

  const setCourse = useCallback(
    (next: string) => {
      setCourseState(next);
      syncUrl(next, days);
    },
    [days, syncUrl],
  );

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

  const { groups, pastDone } = useMemo(() => {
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
      groups: [
        { id: "overdue", label: "Overdue", items: overdue },
        { id: "week", label: "Next 7 days", items: thisWeek },
        { id: "next", label: "The week after", items: nextWeek },
        { id: "later", label: "Later", items: later },
      ].filter((g) => g.items.length > 0),
      pastDone: completed,
    };
  }, [filtered, nowMs]);

  const hidden = useMemo(
    () => (data?.hiddenDeadlines ?? []).filter((item) => !course || item.course === course),
    [course, data],
  );
  const deadlineSuggestions = useMemo(
    () => (data?.suggestions ?? []).filter((x) => x.kind === "deadline.hide" || x.kind === "deadline.done"),
    [data],
  );

  if (!data) return null;

  const icsHref = `/panel/due.ics${course ? `?course=${encodeURIComponent(course)}` : ""}`;

  const renderRow = (item: SerializedItem) => {
    const href = internalHref(item.href);
    const st = dueStatus(item.dueAt, item.handedIn, nowMs);
    const late = st === "overdue";
    const state = (item.state ?? "").toLowerCase();
    const inner = (
      <>
        <StatusRing status={st} size={14} />
        <span {...stylex.props(s.title, item.handedIn && s.titleDone)}>{item.title}</span>
        {item.markedBy === "done" ? (
          <span {...stylex.props(s.marked)}>Done (you said so)</span>
        ) : item.markedBy === "rule" ? (
          <span {...stylex.props(s.marked)} title="You hand these in outside the LMS. Change it on the Memory page.">
            Done (your habit)
          </span>
        ) : !QUIET_STATES.has(state) ? (
          <span {...stylex.props(s.state)}>{item.state}</span>
        ) : null}
        <span {...stylex.props(s.course)}>{item.course ?? ""}</span>
        <span {...stylex.props(s.when)}>
          {item.dueAt ? formatIn(item.dueAt, zone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : ""}
        </span>
        <span {...stylex.props(s.rel, late && s.relLate)}>
          {item.dueAt ? (late ? `${relativeTime(item.dueAt, nowMs).replace(/ ago$/, "")} late` : relativeTime(item.dueAt, nowMs)) : item.kind}
        </span>
      </>
    );
    const key = `${item.source}:${item.itemId}`;
    const link =
      href && item.external ? (
        <a href={href} target="_blank" rel="noopener noreferrer" {...stylex.props(s.row, s.rowLink)}>
          {inner}
        </a>
      ) : href ? (
        <Link href={href} {...stylex.props(s.row, s.rowLink)}>
          {inner}
        </Link>
      ) : (
        <div {...stylex.props(s.row, s.rowLink)}>{inner}</div>
      );
    // Sources get deadlines wrong: a quiz done on paper never shows as handed in, an attendance
    // item carries a date it doesn't need. The student gets the last word, and can take it back.
    const wrapProps = stylex.props(s.rowWrap);
    return (
      <div key={key} data-task-card="" {...wrapProps} className={`${wrapProps.className ?? ""} unicorn-cv-row`}>
        {link}
        <Menu>
          <MenuTrigger aria-label={`Options for "${item.title}"`} title="Already done, or not a real deadline?" data-reveal="dim" {...stylex.props(s.rowMenu)}>
            <Ellipsis size={15} />
          </MenuTrigger>
          <MenuPopup align="end">
            {item.markedBy === "done" ? (
              <MenuItem onClick={() => markDeadline(item.source, item.itemId, "clear")}>
                <Undo2 size={14} />
                Not done after all
              </MenuItem>
            ) : item.markedBy === "rule" ? (
              <MenuItem onClick={() => router.push("/panel/memory/")}>
                <Undo2 size={14} />
                Change this habit
              </MenuItem>
            ) : !item.handedIn ? (
              <MenuItem onClick={() => markDeadline(item.source, item.itemId, "done")}>
                <Check size={14} />
                I’ve handed this in
              </MenuItem>
            ) : null}
            <MenuItem onClick={() => markDeadline(item.source, item.itemId, "ignored")}>
              <EyeOff size={14} />
              Not a real deadline, hide it
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    );
  };

  return (
    <PageFrame
      title="Deadlines"
      subtitle={`Times in ${zone}`}
      wide={false}
      actions={
        <a href={icsHref} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
          <Download size={13} strokeWidth={1.75} />
          <span>Add to calendar</span>
        </a>
      }
    >
      <div {...stylex.props(s.toolbar)}>
        {data.courses.length > 0 ? (
          <SegmentedControl
            layoutKey="due-course"
            value={course}
            onChange={setCourse}
            ariaLabel="Filter by unit"
            options={[{ value: "", label: "All units" }, ...data.courses.map((c) => ({ value: c, label: c }))]}
          />
        ) : null}
        <div style={{ marginLeft: "auto" }}>
          <SegmentedControl
            layoutKey="due-days"
            value={days}
            onChange={setDays}
            ariaLabel="Time horizon"
            options={[
              { value: "14", label: "2 weeks" },
              { value: "30", label: "30 days" },
              { value: "60", label: "60 days" },
            ]}
          />
        </div>
      </div>

      <Suggestions
        items={deadlineSuggestions}
        title="A pattern in your marks"
        hint={null}
      />

      {groups.length === 0 ? (
        <div {...stylex.props(ui.empty)}>
          <Calendar size={20} strokeWidth={1.6} style={{ opacity: 0.5 }} />
          <span>Nothing due in the next {days} days.</span>
        </div>
      ) : (
        <div data-due-list>
          {groups.map((g) => (
            <section key={g.id} {...stylex.props(s.group)} aria-labelledby={`due-${g.id}`}>
              <h2 id={`due-${g.id}`} {...stylex.props(s.groupHead, g.id === "overdue" && s.groupHeadLate)}>
                <span>{g.label}</span>
                <span {...stylex.props(s.count)}>{g.items.length}</span>
              </h2>
              {g.items.map(renderRow)}
            </section>
          ))}
        </div>
      )}

      {pastDone.length > 0 ? (
        <section {...stylex.props(s.group)}>
          <button type="button" aria-expanded={showPastDone} onClick={() => setShowPastDone((v) => !v)} {...stylex.props(s.disclose)}>
            <ChevronRight size={13} strokeWidth={1.8} {...stylex.props(s.chevron, showPastDone && s.chevronOpen)} />
            <span>Submitted earlier</span>
            <span {...stylex.props(s.count)}>{pastDone.length}</span>
          </button>
          <Collapse open={showPastDone}>
            <div>{pastDone.map(renderRow)}</div>
          </Collapse>
        </section>
      ) : null}

      {hidden.length > 0 ? (
        // Hidden is not gone: every deadline left off the list is here, with who hid it and the
        // one click that brings it back.
        <section {...stylex.props(s.group)}>
          <button type="button" aria-expanded={showHidden} onClick={() => setShowHidden((v) => !v)} {...stylex.props(s.disclose)}>
            <ChevronRight size={13} strokeWidth={1.8} {...stylex.props(s.chevron, showHidden && s.chevronOpen)} />
            <span>Hidden</span>
            <span {...stylex.props(s.count)}>{hidden.length}</span>
          </button>
          <Collapse open={showHidden}>
            <div>
              <p {...stylex.props(ui.muted, ui.small)} style={{ margin: "2px 0 4px" }}>
                Left out of this list, your agent’s answers and reminders.
              </p>
              {hidden.map((item) => (
                <div key={`${item.source}:${item.itemId}`} {...stylex.props(s.row)}>
                  <EyeOff size={14} strokeWidth={1.7} aria-hidden style={{ opacity: 0.5, flexShrink: 0 }} />
                  <span {...stylex.props(s.title, s.titleDone)}>{item.title}</span>
                  <span {...stylex.props(s.course)}>{item.course ?? ""}</span>
                  <span {...stylex.props(s.when)}>
                    {item.dueAt ? formatIn(item.dueAt, zone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : ""}
                  </span>
                  {item.hiddenBy === "you" ? (
                    <button type="button" onClick={() => markDeadline(item.source, item.itemId, "clear")} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                      Show again
                    </button>
                  ) : (
                    <Link href="/panel/memory/" title="A habit you kept hides deadlines like this one. Edit or delete it in Memory." {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
                      Hidden by a habit · Change
                    </Link>
                  )}
                </div>
              ))}
            </div>
          </Collapse>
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
