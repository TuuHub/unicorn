"use client";

import React, { useId, useMemo, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronLeft, ChevronRight, Ellipsis, FileUp } from "lucide-react";
import { Menu, MenuItem, MenuNote, MenuPopup, MenuTrigger } from "@/components/Menu";
import { dayKey, formatIn, relativeTime } from "@/lib/date";
import { addDays, daysBetween, mondayOf } from "@/lib/term-week";
import { useFit } from "@/lib/widget-fit";
import { useNow } from "@/lib/use-now";
import { usePanelActions } from "@/store/PanelProvider";
import { glance as g, shortDay } from "@/styles/glance";
import { ui } from "@/styles/primitives";
import { colors, radii, text, leading, tracking } from "@/styles/tokens.stylex";
import { widget as w } from "@/styles/widget";
import type { Timetable, TimetableClass } from "@/types";
import { SettingSwitch, WidgetSettings, usePrefs } from "./WidgetSettings";

const MAX_FILE = 2_000_000;

type ClassesPrefs = { skipAhead: boolean; rooms: boolean; ends: boolean };
const CLASS_DEFAULTS: ClassesPrefs = { skipAhead: true, rooms: true, ends: true };

const s = stylex.create({
  body: {
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 8,
    paddingRight: 8,
    gap: 2,
  },
  row: {
    display: "grid",
    gridTemplateColumns: "52px 3px minmax(0, 1fr) auto",
    alignItems: "stretch",
    columnGap: 10,
    minHeight: 48,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 6,
    paddingRight: 8,
    borderRadius: radii.md,
  },
  rowNow: {
    backgroundColor: colors.surface2,
  },
  rowPast: {
    opacity: 0.5,
  },
  times: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    alignItems: "flex-end",
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  from: {
    fontSize: text.small,
    lineHeight: leading.small,
    fontWeight: 500,
    color: colors.fg,
  },
  to: {
    fontSize: text.caption,
    lineHeight: leading.caption,
    color: colors.muted,
  },
  // A rule beside each class; the current one fills from the top as the class goes on.
  rule: {
    position: "relative",
    width: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.control,
    overflow: "hidden",
  },
  ruleFill: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    borderRadius: radii.pill,
    backgroundColor: colors.fg,
  },
  text: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    minWidth: 0,
  },
  name: {
    fontSize: text.body,
    lineHeight: leading.body,
    color: colors.fg,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  unit: {
    fontWeight: 500,
  },
  kind: {
    color: colors.fg2,
  },
  where: {
    fontSize: text.caption,
    lineHeight: leading.caption,
    color: colors.muted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  status: {
    alignSelf: "center",
    fontSize: text.caption,
    color: colors.muted,
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  },
  statusNow: {
    color: colors.fg,
    fontWeight: 500,
  },
  empty: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    gap: 6,
    minHeight: 96,
    paddingLeft: 8,
    paddingRight: 8,
  },
  // The time between two classes: a dotted rule in line with the classes' rules.
  gapRow: {
    display: "grid",
    gridTemplateColumns: "52px 3px minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: 10,
    minHeight: 26,
    paddingLeft: 6,
    paddingRight: 8,
  },
  gapRule: {
    alignSelf: "stretch",
    justifySelf: "center",
    width: 0,
    borderLeftWidth: 1.5,
    borderLeftStyle: "dotted",
    borderLeftColor: colors.border,
  },
  gapRuleNow: {
    borderLeftStyle: "solid",
    borderLeftWidth: 2,
    borderLeftColor: colors.fg,
  },
  gapText: {
    fontSize: text.caption,
    lineHeight: leading.caption,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  gapTextNow: {
    color: colors.fg,
    fontWeight: 500,
  },
  // A short walk to another building: worth noticing.
  gapTextTight: {
    color: colors.fg2,
  },
  nowLabel: {
    justifySelf: "end",
    fontSize: text.caption,
    fontWeight: 600,
    letterSpacing: tracking.caps,
    textTransform: "uppercase",
    color: colors.fg,
  },
  ruleLive: {
    backgroundColor: colors.border,
  },
  liveCol: {
    alignSelf: "center",
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: 3,
  },
  nowTag: {
    paddingTop: 1,
    paddingBottom: 1,
    paddingLeft: 6,
    paddingRight: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.fg,
    color: colors.surface,
    fontSize: text.caption,
    lineHeight: leading.caption,
    fontWeight: 600,
    letterSpacing: tracking.caps,
    textTransform: "uppercase",
  },
  // Compact rows drop the status column and put it under the name.
  rowXs: {
    gridTemplateColumns: "48px 3px minmax(0, 1fr)",
  },
  // Wide: two days side by side.
  pair: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: 8,
  },
  dayHead: {
    margin: 0,
    paddingTop: 4,
    paddingBottom: 4,
    paddingLeft: 6,
    fontSize: text.caption,
    fontWeight: 500,
    color: colors.muted,
  },
  // Full width: the teaching week, a column a day.
  week: {
    display: "grid",
    gap: 0,
    marginLeft: -8,
    marginRight: -8,
    marginTop: -8,
    marginBottom: -8,
  },
  weekCol: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    minWidth: 0,
    minHeight: 160,
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 8,
    paddingRight: 8,
    borderLeftWidth: 1,
    borderLeftStyle: "solid",
    borderLeftColor: { default: colors.separator, ":first-child": "transparent" },
  },
  weekColToday: {
    backgroundColor: colors.surface2,
  },
  weekHead: {
    display: "flex",
    alignItems: "baseline",
    gap: 6,
    paddingLeft: 4,
    paddingBottom: 6,
  },
  weekDow: {
    fontSize: text.caption,
    color: colors.muted,
  },
  weekNum: {
    fontSize: text.title,
    fontWeight: 600,
    letterSpacing: tracking.title,
    color: colors.fg,
    fontVariantNumeric: "tabular-nums",
  },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: 1,
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 8,
    paddingRight: 6,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
    boxShadow: `inset 0 0 0 1px ${colors.separator}`,
    minWidth: 0,
  },
  cardNow: {
    backgroundColor: colors.fg,
    boxShadow: "none",
    color: colors.surface,
  },
  cardPast: {
    opacity: 0.5,
  },
  cardTime: {
    fontSize: text.caption,
    lineHeight: leading.caption,
    color: "inherit",
    opacity: 0.7,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  cardName: {
    fontSize: text.small,
    lineHeight: leading.small,
    fontWeight: 500,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  cardKind: {
    fontWeight: 400,
    opacity: 0.75,
  },
  cardWhere: {
    fontSize: text.caption,
    lineHeight: leading.caption,
    opacity: 0.7,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  weekGap: {
    paddingLeft: 8,
    paddingTop: 1,
    paddingBottom: 1,
    fontSize: text.caption,
    lineHeight: leading.caption,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  weekNow: {
    display: "flex",
    alignItems: "baseline",
    gap: 6,
    paddingTop: 2,
    paddingBottom: 2,
    paddingLeft: 6,
    borderLeftWidth: 2,
    borderLeftStyle: "solid",
    borderLeftColor: colors.fg,
  },
  weekNowLabel: {
    fontSize: text.caption,
    fontWeight: 600,
    letterSpacing: tracking.caps,
    textTransform: "uppercase",
    color: colors.fg,
  },
  weekNowText: {
    fontSize: text.caption,
    color: colors.fg2,
    fontVariantNumeric: "tabular-nums",
  },
  weekEmpty: {
    paddingLeft: 4,
    fontSize: text.caption,
    color: colors.faint,
  },
  importBody: {
    paddingTop: 14,
    paddingBottom: 14,
    gap: 12,
  },
  linkRow: {
    display: "flex",
    gap: 6,
  },
  grow: {
    flex: 1,
    minWidth: 0,
  },
  or: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    fontSize: text.caption,
    color: colors.muted,
    "::before": { content: '""', flex: 1, height: 1, backgroundColor: colors.separator },
    "::after": { content: '""', flex: 1, height: 1, backgroundColor: colors.separator },
  },
  fileBtn: {
    alignSelf: "flex-start",
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
  },
  hidden: {
    display: "none",
  },
});

function timeOf(iso: string, zone: string): string {
  return formatIn(iso, zone, { hour: "numeric", minute: "2-digit", hour12: true }).replace(/\s?(am|pm)$/i, "").trim();
}

function halfOf(iso: string, zone: string): string {
  return /pm/i.test(formatIn(iso, zone, { hour: "numeric", hour12: true })) ? "pm" : "am";
}

function minutes(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

/** "Rotunda R1" from "Clayton, Rotunda R1": the campus is the same all day. */
function placeOf(location: string): string {
  const parts = location.split(",").map((x) => x.trim()).filter(Boolean);
  return parts.length > 1 ? parts.slice(1).join(", ") : location;
}

function dayName(day: string, today: string): string {
  const d = daysBetween(today, day);
  if (d === 0) return "Today";
  if (d === 1) return "Tomorrow";
  if (d === -1) return "Yesterday";
  return shortDay(day);
}

/** "FIT2004 Workshop", or the title as the feed wrote it. */
function ClassName({ c }: { c: TimetableClass }) {
  if (c.unit) {
    return (
      <span {...stylex.props(s.name)} title={c.title}>
        <span {...stylex.props(s.unit)}>{c.unit}</span>
        {c.kind ? <span {...stylex.props(s.kind)}> {c.kind}</span> : null}
      </span>
    );
  }
  return (
    <span {...stylex.props(s.name)} title={c.title}>
      {c.title}
    </span>
  );
}

function ImportForm({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const { saveTimetable, pushToast } = usePanelActions();
  const id = useId();
  const file = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState<"link" | "file" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (kind: "link" | "file", fields: Record<string, string>) => {
    setBusy(kind);
    setError(null);
    const result = await saveTimetable(fields);
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    pushToast("Timetable imported.");
    onDone();
  };

  const pick = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_FILE) {
      setError("That file is too big to be a timetable.");
      return;
    }
    await run("file", { ics: await f.text(), name: f.name });
    if (file.current) file.current.value = "";
  };

  return (
    <>
      <p {...stylex.props(g.prompt)}>See today’s classes here, and let Unicorn count the semester’s weeks and breaks from them.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (link.trim()) void run("link", { url: link.trim() });
        }}
        {...stylex.props(g.field)}
      >
        <label htmlFor={`${id}-link`} {...stylex.props(g.label)}>
          Calendar link
        </label>
        <div {...stylex.props(s.linkRow)}>
          <input
            id={`${id}-link`}
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="webcal://…"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            aria-describedby={`${id}-help`}
            {...stylex.props(ui.input, s.grow)}
          />
          <button type="submit" disabled={!link.trim() || busy !== null} {...stylex.props(ui.btn, ui.btnSm)} style={{ height: "auto" }}>
            {busy === "link" ? "Importing…" : "Import"}
          </button>
        </div>
        <span id={`${id}-help`} {...stylex.props(g.meta)}>
          In Allocate+, copy “Subscribe to your timetable” from the bottom of the home page. Unicorn keeps the link private and checks it twice a day.
        </span>
      </form>
      <div {...stylex.props(s.or)}>or</div>
      <input ref={file} type="file" accept=".ics,text/calendar" onChange={(e) => void pick(e.target.files?.[0])} {...stylex.props(s.hidden)} />
      <div {...stylex.props(g.formActions)}>
        <button type="button" disabled={busy !== null} onClick={() => file.current?.click()} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm, s.fileBtn)}>
          <FileUp size={14} strokeWidth={1.8} />
          {busy === "file" ? "Importing…" : "Choose an .ics file"}
        </button>
        {onCancel ? (
          <button type="button" onClick={onCancel} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
            Cancel
          </button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" {...stylex.props(g.error)}>
          {error}
        </p>
      ) : null}
    </>
  );
}

/** The day's classes from the imported timetable, with the one on now and the next one marked. */
export const ClassesWidget = React.memo(function ClassesWidget({ timetable, zone, title }: { timetable: Timetable | null; zone: string; title: string }) {
  const { saveTimetable, pushToast } = usePanelActions();
  const now = useNow(30_000);
  const nowMs = now.getTime();
  const today = dayKey(now.toISOString(), zone);
  const [prefs, setPrefs] = usePrefs("classes", CLASS_DEFAULTS);
  const fit = useFit();
  const [picked, setPicked] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);

  const byDay = useMemo(() => {
    const map = new Map<string, TimetableClass[]>();
    for (const c of timetable?.classes ?? []) {
      const key = dayKey(c.start, zone);
      const list = map.get(key);
      if (list) list.push(c);
      else map.set(key, [c]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    }
    return map;
  }, [timetable, zone]);

  // Today while it has a class left; else the next day that has one.
  const auto = useMemo(() => {
    if (!prefs.skipAhead || (byDay.get(today) ?? []).some((c) => Date.parse(c.end) > nowMs)) return today;
    for (let d = 1; d <= 21; d++) {
      const day = addDays(today, d);
      if (byDay.has(day)) return day;
    }
    return today;
  }, [byDay, today, nowMs, prefs.skipAhead]);
  const day = picked ?? auto;
  const list = byDay.get(day) ?? [];
  const nextClass = timetable?.classes.find((c) => Date.parse(c.start) > nowMs) ?? null;
  const weekView = fit === "l";
  const step = (by: number) => setPicked(addDays(day, weekView ? by * 7 : by));
  // Wide: the day and the next day that has classes, side by side.
  const second = useMemo(() => {
    if (fit !== "m") return null;
    for (let d = 1; d <= 7; d++) {
      const next = addDays(day, d);
      if (byDay.has(next)) return next;
    }
    return null;
  }, [fit, day, byDay]);
  const monday = mondayOf(day);
  const weekDays = useMemo(() => {
    const days = [0, 1, 2, 3, 4].map((n) => addDays(monday, n));
    for (const n of [5, 6]) if (byDay.has(addDays(monday, n))) days.push(addDays(monday, n));
    return days;
  }, [monday, byDay]);

  const compact = fit === "xs";
  // A day of the week view: cards, the free time between them, and a now line on today.
  const weekColumn = (d: string, items: TimetableClass[]) => {
    const out: React.ReactNode[] = [];
    const nowLine = (key: string, text: string) => (
      <div key={key} {...stylex.props(s.weekNow)} aria-current="time">
        <span {...stylex.props(s.weekNowLabel)}>Now</span>
        <span {...stylex.props(s.weekNowText)}>{text}</span>
      </div>
    );
    const isToday = d === today;
    if (isToday && items.length && nowMs < Date.parse(items[0]!.start)) out.push(nowLine("first", `first class in ${minutes(Date.parse(items[0]!.start) - nowMs)}`));
    items.forEach((c, k) => {
      const live = isToday && Date.parse(c.start) <= nowMs && nowMs < Date.parse(c.end);
      const past = isToday && Date.parse(c.end) <= nowMs;
      out.push(
        <div key={c.id} title={c.title} {...stylex.props(s.card, live && s.cardNow, past && s.cardPast)}>
          <span {...stylex.props(s.cardTime)}>
            {live ? `Now · ${minutes(Date.parse(c.end) - nowMs)} left` : `${timeOf(c.start, zone)}${prefs.ends ? `–${timeOf(c.end, zone)}` : ""} ${halfOf(prefs.ends ? c.end : c.start, zone)}`}
          </span>
          <span {...stylex.props(s.cardName)}>
            {c.unit ?? c.title}
            {c.unit && c.kind ? <span {...stylex.props(s.cardKind)}> {c.kind}</span> : null}
          </span>
          {c.location && prefs.rooms ? <span {...stylex.props(s.cardWhere)}>{placeOf(c.location)}</span> : null}
        </div>,
      );
      const next = items[k + 1];
      if (!next) return;
      const from = Date.parse(c.end);
      const to = Date.parse(next.start);
      if (isToday && from <= nowMs && nowMs < to) {
        out.push(nowLine(`gap-${c.id}`, `free for ${minutes(to - nowMs)}`));
        return;
      }
      const moving = Boolean(c.location && next.location && placeOf(c.location) !== placeOf(next.location));
      if (to - from >= 15 * 60_000) out.push(<span key={`gap-${c.id}`} {...stylex.props(s.weekGap, isToday && to <= nowMs && s.cardPast)}>{minutes(to - from)} free</span>);
      else if (moving) out.push(<span key={`gap-${c.id}`} {...stylex.props(s.weekGap)}>{to > from ? `${minutes(to - from)} to walk` : "Straight on"}</span>);
    });
    return out;
  };

  // One day as the student lives it: each class, the time between two classes (and the walk when
  // the room changes), and where "now" is, during a class or between two.
  const dayList = (d: string, items: TimetableClass[]) => {
    const isToday = d === today;
    const rows: React.ReactNode[] = [];
    const nowRow = (key: string, text: string) => (
      <li key={key} {...stylex.props(s.gapRow, compact && s.rowXs)} aria-current="time">
        <span {...stylex.props(s.nowLabel)}>Now</span>
        <span {...stylex.props(s.gapRule, s.gapRuleNow)} aria-hidden="true" />
        <span {...stylex.props(s.gapText, s.gapTextNow)}>{text}</span>
      </li>
    );
    if (isToday && items.length && nowMs < Date.parse(items[0]!.start)) {
      rows.push(nowRow("now-first", `First class in ${minutes(Date.parse(items[0]!.start) - nowMs)}`));
    }
    items.forEach((c, k) => {
      const start = Date.parse(c.start);
      const end = Date.parse(c.end);
      const live = isToday && start <= nowMs && nowMs < end;
      const past = isToday && end <= nowMs;
      const progress = live ? (nowMs - start) / (end - start) : past ? 1 : 0;
      // A future day has no "now" to count from, so its next class says nothing about time.
      const soon = !isToday && c.id === nextClass?.id && start - nowMs < 12 * 3_600_000 ? `in ${minutes(start - nowMs)}` : "";
      const sub = compact ? (live ? `Now · ${minutes(end - nowMs)} left` : soon) || (prefs.rooms ? c.location : null) : prefs.rooms ? c.location : null;
      rows.push(
        <li key={c.id} aria-current={live ? "true" : undefined} {...stylex.props(s.row, compact && s.rowXs, live && s.rowNow, past && s.rowPast)}>
          <span {...stylex.props(s.times)}>
            <span {...stylex.props(s.from)}>{timeOf(c.start, zone)}</span>
            {prefs.ends ? <span {...stylex.props(s.to)}>{timeOf(c.end, zone)}</span> : null}
          </span>
          <span {...stylex.props(s.rule, live && s.ruleLive)} aria-hidden="true">
            {progress > 0 ? <span style={{ height: `${Math.round(progress * 100)}%` }} {...stylex.props(s.ruleFill)} /> : null}
          </span>
          <span {...stylex.props(s.text)}>
            <ClassName c={c} />
            {sub ? <span {...stylex.props(s.where, compact && live && s.statusNow)}>{sub}</span> : null}
          </span>
          {compact ? null : live ? (
            <span {...stylex.props(s.liveCol)}>
              <span {...stylex.props(s.nowTag)}>Now</span>
              <span {...stylex.props(s.status, s.statusNow)}>{minutes(end - nowMs)} left</span>
            </span>
          ) : (
            <span {...stylex.props(s.status)}>{soon}</span>
          )}
        </li>,
      );
      const next = items[k + 1];
      if (!next) return;
      const gapFrom = end;
      const gapTo = Date.parse(next.start);
      const gap = gapTo - gapFrom;
      const moving = Boolean(c.location && next.location && placeOf(c.location) !== placeOf(next.location));
      const inGap = isToday && gapFrom <= nowMs && nowMs < gapTo;
      if (inGap) {
        const left = minutes(gapTo - nowMs);
        rows.push(nowRow(`gap-${c.id}`, moving && gapTo - nowMs < 20 * 60_000 ? `${left} to get to ${placeOf(next.location!)}` : `Free for ${left}`));
        return;
      }
      let text = "";
      if (gap >= 15 * 60_000) text = `${minutes(gap)} free`;
      if (moving && gap < 20 * 60_000) text = gap > 0 ? `${minutes(gap)} to get to ${placeOf(next.location!)}` : `Straight on to ${placeOf(next.location!)}`;
      if (!text) return;
      rows.push(
        <li key={`gap-${c.id}`} {...stylex.props(s.gapRow, compact && s.rowXs, isToday && gapTo <= nowMs && s.rowPast)}>
          <span />
          <span {...stylex.props(s.gapRule)} aria-hidden="true" />
          <span {...stylex.props(s.gapText, moving && gap < 20 * 60_000 && s.gapTextTight)}>{text}</span>
        </li>,
      );
    });
    return (
      <ol aria-label={`Classes, ${dayName(d, today)}`} style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 2 }}>
        {rows}
      </ol>
    );
  };

  const refresh = async () => {
    const result = await saveTimetable({ refresh: "1" });
    pushToast(result.ok ? "Timetable updated." : result.error, result.ok ? undefined : { tone: "error" });
  };
  const remove = async () => {
    const result = await saveTimetable({ clear: "1" });
    pushToast(result.ok ? "Timetable removed." : result.error, result.ok ? undefined : { tone: "error" });
  };

  if (!timetable || replacing) {
    return (
      <>
        <div {...stylex.props(w.head)}>
          <div {...stylex.props(w.titleRow)}>
            <h2 {...stylex.props(w.title)}>{title}</h2>
            {replacing ? <span {...stylex.props(w.meta)}>Replace timetable</span> : null}
          </div>
        </div>
        <div {...stylex.props(w.body, s.importBody)}>
          <ImportForm onDone={() => setReplacing(false)} onCancel={replacing ? () => setReplacing(false) : undefined} />
        </div>
      </>
    );
  }

  return (
    <>
      <div {...stylex.props(w.head)}>
        <div {...stylex.props(w.titleRow)}>
          <h2 {...stylex.props(w.title)}>{title}</h2>
          <span {...stylex.props(w.meta)}>
            {weekView
              ? mondayOf(today) === monday
                ? "This week"
                : addDays(mondayOf(today), 7) === monday
                  ? "Next week"
                  : `Week of ${shortDay(monday)}`
              : second
                ? null
                : dayName(day, today)}
          </span>
        </div>
        <div {...stylex.props(g.headTools)}>
          {weekView ? (mondayOf(auto) !== monday ? (
            <button type="button" onClick={() => setPicked(null)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
              This week
            </button>
          ) : null) : day !== auto ? (
            <button type="button" onClick={() => setPicked(null)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
              {auto === today ? "Today" : "Next"}
            </button>
          ) : null}
          <button type="button" aria-label={weekView ? "Previous week" : "Previous day"} title={weekView ? "Previous week" : "Previous day"} onClick={() => step(-1)} {...stylex.props(g.iconBtn)}>
            <ChevronLeft size={15} strokeWidth={1.8} />
          </button>
          <button type="button" aria-label={weekView ? "Next week" : "Next day"} title={weekView ? "Next week" : "Next day"} onClick={() => step(1)} {...stylex.props(g.iconBtn)}>
            <ChevronRight size={15} strokeWidth={1.8} />
          </button>
          <WidgetSettings title="Classes options">
            <SettingSwitch label="Show the next day" hint="Once today’s classes are over" checked={prefs.skipAhead} onChange={(skipAhead) => setPrefs({ skipAhead })} />
            <SettingSwitch label="Rooms" checked={prefs.rooms} onChange={(rooms) => setPrefs({ rooms })} />
            <SettingSwitch label="End times" checked={prefs.ends} onChange={(ends) => setPrefs({ ends })} />
          </WidgetSettings>
          <Menu>
            <MenuTrigger aria-label="Timetable" title="Timetable: check, replace or remove" {...stylex.props(g.iconBtn)}>
              <Ellipsis size={15} />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuNote>
                From {timetable.source.label}, updated {relativeTime(timetable.importedAt, nowMs)}
              </MenuNote>
              {timetable.source.kind === "url" ? <MenuItem onClick={() => void refresh()}>Check for changes now</MenuItem> : null}
              <MenuItem onClick={() => setReplacing(true)}>Replace timetable…</MenuItem>
              <MenuItem onClick={() => void remove()}>Remove timetable</MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>
      <div {...stylex.props(w.body, s.body)}>
        {weekView ? (
          <div {...stylex.props(s.week)} style={{ gridTemplateColumns: `repeat(${weekDays.length}, minmax(0, 1fr))` }}>
            {weekDays.map((d) => {
              const items = byDay.get(d) ?? [];
              return (
                <section key={d} aria-label={dayName(d, today)} {...stylex.props(s.weekCol, d === today && s.weekColToday)}>
                  <div {...stylex.props(s.weekHead)}>
                    <span {...stylex.props(s.weekDow)}>{d === today ? "Today" : shortDay(d).split(" ")[0]!.replace(",", "")}</span>
                    <span {...stylex.props(s.weekNum)}>{Number(d.slice(8))}</span>
                  </div>
                  {items.length === 0 ? <span {...stylex.props(s.weekEmpty)}>–</span> : null}
                  {weekColumn(d, items)}
                </section>
              );
            })}
          </div>
        ) : second ? (
          <div {...stylex.props(s.pair)}>
            {[day, second].map((d) => (
              <div key={d}>
                <p {...stylex.props(s.dayHead)}>{dayName(d, today)}</p>
                {dayList(d, byDay.get(d) ?? [])}
              </div>
            ))}
          </div>
        ) : list.length === 0 ? (
          <div {...stylex.props(s.empty)}>
            <p {...stylex.props(g.prompt)}>No classes {day === today ? "today" : `on ${shortDay(day)}`}.</p>
            {!nextClass ? (
              <p {...stylex.props(g.meta)}>This timetable has no more classes. Import next semester’s from the menu when it’s out.</p>
            ) : null}
            {nextClass ? (
              <button type="button" onClick={() => setPicked(dayKey(nextClass.start, zone))} {...stylex.props(g.linkBtn)} style={{ alignSelf: "flex-start" }}>
                Next: {dayName(dayKey(nextClass.start, zone), today)}, {timeOf(nextClass.start, zone)} {halfOf(nextClass.start, zone)} · {nextClass.unit ?? nextClass.title}
              </button>
            ) : null}
          </div>
        ) : (
          dayList(day, list)
        )}
      </div>
    </>
  );
});
