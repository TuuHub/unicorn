"use client";

import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { StatusRing, dueStatus } from "@/components/StatusIcon";
import { dayKey, formatIn, internalHref } from "@/lib/date";
import { addDays, mondayOf, termWeek, weekLabel, weekStart, type TermDates } from "@/lib/term-week";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii } from "@/styles/tokens.stylex";
import { widget as w } from "@/styles/widget";
import type { SerializedItem, TermSetting } from "@/types";

const NOTES_LIMIT = 4000;
const REDUCED = "@media (prefers-reduced-motion: reduce)";

const sweep = stylex.keyframes({
  "0%": { transform: "rotate(0deg)" },
  "100%": { transform: "rotate(360deg)" },
});

const s = stylex.create({
  body: {
    paddingTop: 14,
    paddingBottom: 14,
  },
  headTools: {
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
  },

  // Clock
  clock: {
    flex: 1,
    display: "flex",
    alignItems: "center",
    gap: 18,
  },
  face: {
    flexShrink: 0,
    color: colors.fg,
  },
  faceRing: {
    color: colors.border,
  },
  faceTick: {
    color: colors.faint,
  },
  faceTickMajor: {
    color: colors.fg2,
  },
  secondHand: {
    color: colors.muted,
    transformBox: "view-box",
    transformOrigin: "50% 50%",
    animationName: sweep,
    animationDuration: "60s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
    display: { default: null, [REDUCED]: "none" },
  },
  readout: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    minWidth: 0,
  },
  big: {
    margin: 0,
    display: "flex",
    alignItems: "baseline",
    gap: 6,
    fontSize: 28,
    lineHeight: "32px",
    fontWeight: 600,
    letterSpacing: "-0.04em",
    color: colors.fg,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  bigUnit: {
    fontSize: 15,
    fontWeight: 500,
    letterSpacing: "-0.02em",
    color: colors.muted,
  },
  line: {
    margin: 0,
    fontSize: 13,
    lineHeight: "18px",
    color: colors.fg2,
  },
  meta: {
    margin: 0,
    fontSize: 12,
    lineHeight: "16px",
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },

  // Semester week
  week: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    justifyContent: "space-between",
    gap: 14,
  },
  segments: {
    display: "flex",
    alignItems: "center",
    gap: 3,
  },
  segment: {
    position: "relative",
    flex: 1,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.control,
    overflow: "hidden",
  },
  segmentDone: {
    backgroundColor: colors.fg,
  },
  segmentFill: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    borderRadius: radii.pill,
    backgroundColor: colors.fg,
  },
  // The mid-semester break: a wider gap with a small mark in it.
  breakMark: {
    flexShrink: 0,
    width: 3,
    height: 3,
    marginLeft: 2,
    marginRight: 2,
    borderRadius: radii.pill,
    backgroundColor: colors.faint,
  },
  form: {
    flex: 1,
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
    gap: 10,
    alignContent: "start",
  },
  field: {
    display: "flex",
    flexDirection: "column",
    gap: 5,
    minWidth: 0,
  },
  fieldWide: {
    gridColumn: "1 / -1",
  },
  label: {
    fontSize: 12,
    fontWeight: 500,
    color: colors.fg2,
  },
  // A select drawn like the other fields, with its own chevron instead of the platform's.
  select: {
    appearance: "none",
    WebkitAppearance: "none",
    paddingRight: 30,
    backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E")`,
    backgroundRepeat: "no-repeat",
    backgroundPosition: "right 11px center",
    cursor: "pointer",
  },
  formActions: {
    gridColumn: "1 / -1",
    display: "flex",
    alignItems: "center",
    gap: 6,
    marginTop: 2,
  },
  push: {
    marginLeft: "auto",
  },
  prompt: {
    margin: 0,
    fontSize: 13,
    lineHeight: "19px",
    color: colors.fg2,
    textWrap: "pretty",
  },

  // Calendar
  calBody: {
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 10,
    paddingRight: 10,
    gap: 8,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "22px repeat(7, minmax(0, 1fr))",
    rowGap: 2,
    columnGap: 2,
  },
  gridNoWeeks: {
    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
  },
  dow: {
    height: 22,
    display: "grid",
    placeItems: "center",
    fontSize: 12,
    color: colors.muted,
  },
  wk: {
    display: "grid",
    placeItems: "center",
    fontSize: 12,
    color: colors.faint,
    fontVariantNumeric: "tabular-nums",
  },
  wkNow: {
    color: colors.fg2,
    fontWeight: 500,
  },
  day: {
    position: "relative",
    height: 34,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.control },
    color: colors.fg,
    fontSize: 13,
    fontVariantNumeric: "tabular-nums",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
    outlineOffset: -2,
    transitionProperty: "background-color",
    transitionDuration: "100ms",
  },
  dayOther: {
    color: colors.faint,
  },
  daySelected: {
    boxShadow: `inset 0 0 0 1.5px ${colors.fg}`,
  },
  num: {
    display: "grid",
    placeItems: "center",
    width: 22,
    height: 22,
    borderRadius: radii.pill,
    lineHeight: 1,
  },
  numToday: {
    backgroundColor: colors.fg,
    color: colors.accentFg,
    fontWeight: 600,
  },
  dots: {
    position: "absolute",
    bottom: 2,
    display: "flex",
    gap: 2,
  },
  dot: {
    width: 4,
    height: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.fg2,
  },
  dotLate: {
    backgroundColor: colors.danger,
  },
  dotDone: {
    backgroundColor: colors.faint,
  },
  agenda: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    paddingTop: 8,
    paddingLeft: 4,
    paddingRight: 4,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  agendaHead: {
    margin: 0,
    paddingBottom: 2,
    fontSize: 12,
    fontWeight: 500,
    color: colors.fg2,
  },
  agendaRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minHeight: 28,
    marginLeft: -6,
    marginRight: -6,
    paddingLeft: 6,
    paddingRight: 6,
    borderRadius: radii.sm,
    color: colors.fg,
    textDecoration: "none",
    backgroundColor: { default: "transparent", ":hover": colors.control },
  },
  agendaTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  agendaMeta: {
    flexShrink: 0,
    fontSize: 12,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  agendaEmpty: {
    margin: 0,
    minHeight: 28,
    display: "flex",
    alignItems: "center",
    fontSize: 12,
    color: colors.muted,
  },
  iconBtn: {
    display: "grid",
    placeItems: "center",
    width: 26,
    height: 26,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.control },
    color: { default: colors.muted, ":hover": colors.fg },
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
  },

  // Notes
  notesBody: {
    paddingTop: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    paddingRight: 0,
    minHeight: 150,
  },
  notes: {
    flex: 1,
    width: "100%",
    minHeight: 150,
    resize: "none",
    margin: 0,
    paddingTop: 12,
    paddingBottom: 12,
    paddingLeft: 14,
    paddingRight: 14,
    borderWidth: 0,
    borderRadius: radii.lg,
    backgroundColor: "transparent",
    color: colors.fg,
    fontFamily: "inherit",
    fontSize: 14,
    lineHeight: "22px",
    letterSpacing: "-0.006em",
    outline: "none",
    boxShadow: { default: "none", ":focus-visible": `inset 0 0 0 1.5px ${colors.fg}` },
    "::placeholder": { color: colors.faint },
  },
  saveState: {
    fontSize: 12,
    color: colors.muted,
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  },
  saveError: {
    color: colors.dangerText,
  },
  linkBtn: {
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.fg,
    fontSize: 12,
    fontWeight: 500,
    textDecorationLine: "underline",
    textUnderlineOffset: 2,
    cursor: "pointer",
  },
});

/** The current time, ticking once a minute on the minute. */
function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const d = new Date();
      setNow(d);
      timer = setTimeout(tick, 60_000 - (d.getSeconds() * 1000 + d.getMilliseconds()) + 20);
    };
    tick();
    // A laptop waking from sleep has the wrong minute until the next tick; catch up at once.
    const wake = () => document.visibilityState === "visible" && setNow(new Date());
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, []);
  return now;
}

function cityOf(zone: string): string {
  return zone.split("/").pop()!.replace(/_/g, " ");
}

function zoneName(date: Date, zone: string): string {
  try {
    const part = new Intl.DateTimeFormat("en-AU", { timeZone: zone, timeZoneName: "short" }).formatToParts(date).find((p) => p.type === "timeZoneName");
    return part?.value ?? "";
  } catch {
    return "";
  }
}

function parts(date: Date, zone: string): { h: number; m: number } {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(date);
  const get = (type: string) => Number(p.find((x) => x.type === type)?.value ?? 0);
  return { h: get("hour"), m: get("minute") };
}

function Face({ date, zone }: { date: Date; zone: string }) {
  const { h, m } = parts(date, zone);
  const minuteAngle = m * 6;
  const hourAngle = (h % 12) * 30 + m * 0.5;
  // The second hand runs on CSS alone; this only sets where it starts.
  const delay = useMemo(() => `-${new Date().getSeconds() + new Date().getMilliseconds() / 1000}s`, [date]);
  return (
    <svg width="92" height="92" viewBox="0 0 100 100" aria-hidden="true" {...stylex.props(s.face)}>
      <circle cx="50" cy="50" r="48.5" fill="none" stroke="currentColor" strokeWidth="1" {...stylex.props(s.faceRing)} />
      {Array.from({ length: 60 }, (_, i) => {
        const major = i % 5 === 0;
        return (
          <line
            key={i}
            x1="50"
            y1={major ? 6 : 6.5}
            x2="50"
            y2={major ? 13 : 9.5}
            stroke="currentColor"
            strokeWidth={major ? 1.6 : 0.8}
            strokeLinecap="round"
            transform={`rotate(${i * 6} 50 50)`}
            {...stylex.props(major ? s.faceTickMajor : s.faceTick)}
          />
        );
      })}
      <line x1="50" y1="54" x2="50" y2="28" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" transform={`rotate(${hourAngle} 50 50)`} />
      <line x1="50" y1="56" x2="50" y2="15" stroke="currentColor" strokeWidth="2" strokeLinecap="round" transform={`rotate(${minuteAngle} 50 50)`} />
      <g style={{ animationDelay: delay }} {...stylex.props(s.secondHand)}>
        <line x1="50" y1="60" x2="50" y2="12" stroke="currentColor" strokeWidth="0.9" strokeLinecap="round" />
      </g>
      <circle cx="50" cy="50" r="2.6" fill="currentColor" />
    </svg>
  );
}

/** The time where the student studies, as a face and in words. */
export function ClockWidget({ zone, title }: { zone: string; title: string }) {
  const now = useMinute();
  const iso = now.toISOString();
  const time = formatIn(iso, zone, { hour: "numeric", minute: "2-digit", hour12: true });
  const [clock, half] = time.split(/\s+/);
  const device = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : zone;
  const elsewhere = device && device !== zone && formatIn(iso, device, { hour: "numeric", minute: "2-digit", hour12: true }) !== time;
  return (
    <>
      <div {...stylex.props(w.head)}>
        <div {...stylex.props(w.titleRow)}>
          <h2 {...stylex.props(w.title)}>{title}</h2>
          <span {...stylex.props(w.meta)}>{cityOf(zone)}</span>
        </div>
      </div>
      <div {...stylex.props(w.body, s.body)}>
        <div {...stylex.props(s.clock)}>
          <Face date={now} zone={zone} />
          <div {...stylex.props(s.readout)}>
            <p {...stylex.props(s.big)} aria-live="off">
              <time dateTime={iso}>{clock}</time>
              <span {...stylex.props(s.bigUnit)}>{half?.toLowerCase()}</span>
            </p>
            <p {...stylex.props(s.line)}>{formatIn(iso, zone, { weekday: "long", day: "numeric", month: "long" })}</p>
            <p {...stylex.props(s.meta)}>
              {zoneName(now, zone)}
              {elsewhere ? ` · ${formatIn(iso, device, { hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase()} on this device` : ""}
            </p>
          </div>
        </div>
      </div>
    </>
  );
}

function termDates(term: TermSetting): TermDates | null {
  return term.start ? { start: term.start, weeks: term.weeks, breakAfter: term.breakAfter } : null;
}

function shortDay(day: string): string {
  return formatIn(`${day}T12:00:00Z`, "UTC", { weekday: "short", day: "numeric", month: "short" });
}

function TermForm({ term, onDone }: { term: TermSetting; onDone: () => void }) {
  const { saveWidgets, pushToast } = usePanel();
  const id = useId();
  const [start, setStart] = useState(term.start ?? "");
  const [weeks, setWeeks] = useState(String(term.weeks));
  const [brk, setBrk] = useState(term.breakAfter ? String(term.breakAfter) : "none");
  const [saving, setSaving] = useState(false);
  const n = Math.min(26, Math.max(1, Number(weeks) || 12));
  const save = async (fields: Record<string, string>) => {
    setSaving(true);
    const saved = await saveWidgets(fields);
    setSaving(false);
    if (saved) onDone();
    else pushToast("Couldn't save the semester dates.", { tone: "error" });
  };
  return (
    <form
      {...stylex.props(s.form)}
      onSubmit={(e) => {
        e.preventDefault();
        void save({ termStart: start, termWeeks: String(n), termBreak: brk });
      }}
    >
      <label htmlFor={`${id}-start`} {...stylex.props(s.field, s.fieldWide)}>
        <span {...stylex.props(s.label)}>Week 1 starts on</span>
        <input id={`${id}-start`} type="date" required value={start} onChange={(e) => setStart(e.target.value)} {...stylex.props(ui.input)} />
      </label>
      <label htmlFor={`${id}-weeks`} {...stylex.props(s.field)}>
        <span {...stylex.props(s.label)}>Teaching weeks</span>
        <input id={`${id}-weeks`} type="number" inputMode="numeric" min={1} max={26} value={weeks} onChange={(e) => setWeeks(e.target.value)} {...stylex.props(ui.input)} />
      </label>
      <label htmlFor={`${id}-break`} {...stylex.props(s.field)}>
        <span {...stylex.props(s.label)}>Break after week</span>
        <select id={`${id}-break`} value={brk} onChange={(e) => setBrk(e.target.value)} {...stylex.props(ui.input, s.select)}>
          <option value="none">No break</option>
          {Array.from({ length: Math.max(0, n - 1) }, (_, i) => (
            <option key={i + 1} value={String(i + 1)}>
              Week {i + 1}
            </option>
          ))}
        </select>
      </label>
      <div {...stylex.props(s.formActions)}>
        <button type="submit" disabled={saving || !start} {...stylex.props(ui.btn, ui.btnSm)}>
          {saving ? "Saving…" : "Save"}
        </button>
        {term.source ? (
          <button type="button" onClick={onDone} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
            Cancel
          </button>
        ) : null}
        {term.source === "you" ? (
          <button type="button" disabled={saving} onClick={() => void save({ termStart: "" })} title="Forget this date and read week 1 off Moodle again" {...stylex.props(s.linkBtn, s.push)}>
            Use Moodle’s date
          </button>
        ) : null}
      </div>
    </form>
  );
}

/** Which teaching week it is, how far through the semester, and where that came from. */
export function WeekWidget({ term, today, title }: { term: TermSetting; today: string; title: string }) {
  const [editing, setEditing] = useState(false);
  const dates = termDates(term);
  const showForm = editing || !dates;
  const state = dates ? termWeek(today, dates) : null;

  let headline: React.ReactNode = null;
  let line = "";
  if (state?.phase === "teaching") {
    headline = (
      <>
        Week {state.week}
        <span {...stylex.props(s.bigUnit)}>of {state.weeks}</span>
      </>
    );
    const left = state.weeks - state.week;
    line = left === 0 ? "The last teaching week" : `${left} teaching week${left === 1 ? "" : "s"} after this one`;
  } else if (state?.phase === "break") {
    headline = "Break week";
    line = `Week ${state.after + 1} starts ${shortDay(weekStart(state.after + 1, dates!))}`;
  } else if (state?.phase === "before") {
    headline = (
      <>
        {state.daysUntil}
        <span {...stylex.props(s.bigUnit)}>day{state.daysUntil === 1 ? "" : "s"} to week 1</span>
      </>
    );
    line = `Week 1 starts ${shortDay(mondayOf(dates!.start))}`;
  } else if (state?.phase === "after") {
    headline = "Teaching is over";
    line = `Week ${state.weeks} ended ${shortDay(addDays(weekStart(state.weeks, dates!), 6))}`;
  }

  // One cell per teaching week; the current one fills as the week goes on.
  const segments = dates
    ? Array.from({ length: dates.weeks }, (_, i) => {
        const n = i + 1;
        let fill = 0;
        if (state?.phase === "after") fill = 1;
        else if (state?.phase === "teaching") fill = n < state.week ? 1 : n === state.week ? (state.day + 1) / 7 : 0;
        else if (state?.phase === "break") fill = n <= state.after ? 1 : 0;
        return { n, fill };
      })
    : [];

  return (
    <>
      <div {...stylex.props(w.head)}>
        <div {...stylex.props(w.titleRow)}>
          <h2 {...stylex.props(w.title)}>{title}</h2>
          {term.name ? <span {...stylex.props(w.meta)}>{term.name}</span> : null}
        </div>
        {dates && !editing ? (
          <button type="button" onClick={() => setEditing(true)} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
            Edit dates
          </button>
        ) : null}
      </div>
      <div {...stylex.props(w.body, s.body)}>
        {showForm ? (
          <>
            {!dates ? <p {...stylex.props(s.prompt)}>Tell Unicorn when week 1 starts, and it counts the weeks for you.</p> : null}
            <TermForm term={term} onDone={() => setEditing(false)} />
          </>
        ) : (
          <div {...stylex.props(s.week)}>
            <div {...stylex.props(s.readout)}>
              <p {...stylex.props(s.big)}>{headline}</p>
              <p {...stylex.props(s.line)}>{line}</p>
            </div>
            <div>
              <div {...stylex.props(s.segments)} role="img" aria-label={state?.phase === "teaching" ? `Week ${state.week} of ${state.weeks}` : String(headline)}>
                {segments.map((seg) => (
                  <React.Fragment key={seg.n}>
                    <span title={`Week ${seg.n} · ${shortDay(weekStart(seg.n, dates!))}`} {...stylex.props(s.segment, seg.fill >= 1 && s.segmentDone)}>
                      {seg.fill > 0 && seg.fill < 1 ? <span style={{ width: `${Math.round(seg.fill * 100)}%` }} {...stylex.props(s.segmentFill)} /> : null}
                    </span>
                    {dates!.breakAfter === seg.n ? <span title="Mid-semester break" {...stylex.props(s.breakMark)} /> : null}
                  </React.Fragment>
                ))}
              </div>
              <p {...stylex.props(s.meta)} style={{ marginTop: 10 }}>
                Week 1 began {shortDay(mondayOf(dates!.start))}
                {term.source === "moodle" ? " · from Moodle" : ""}
                {dates!.breakAfter ? ` · break after week ${dates!.breakAfter}` : ""}
              </p>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function monthKey(day: string): string {
  return day.slice(0, 7);
}

function shiftMonth(key: string, by: number): string {
  const [y, m] = key.split("-").map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}

/** A month at a glance: today, the teaching week of each row, and a dot on every day something is due. */
export function CalendarWidget({
  items,
  zone,
  nowIso,
  term,
  title,
}: {
  items: SerializedItem[];
  zone: string;
  nowIso: string;
  term: TermSetting;
  title: string;
}) {
  const today = dayKey(nowIso, zone);
  const nowMs = Date.parse(nowIso);
  const [month, setMonth] = useState(monthKey(today));
  const [selected, setSelected] = useState(today);
  const dates = termDates(term);

  const byDay = useMemo(() => {
    const map = new Map<string, SerializedItem[]>();
    for (const item of items) {
      if (!item.dueAt) continue;
      const key = dayKey(item.dueAt, zone);
      map.set(key, [...(map.get(key) ?? []), item]);
    }
    for (const list of map.values()) list.sort((a, b) => Date.parse(a.dueAt!) - Date.parse(b.dueAt!));
    return map;
  }, [items, zone]);

  const first = `${month}-01`;
  const gridStart = mondayOf(first);
  const rows: string[][] = [];
  for (let r = 0; r < 6; r++) {
    const row = Array.from({ length: 7 }, (_, c) => addDays(gridStart, r * 7 + c));
    // A sixth row only when the month reaches into it.
    if (r >= 4 && monthKey(row[0]!) !== month) break;
    rows.push(row);
  }
  const monthLabel = formatIn(`${first}T12:00:00Z`, "UTC", { month: "long", year: "numeric" });
  const picked = byDay.get(selected) ?? [];
  const away = month !== monthKey(today);

  const onKey = (e: React.KeyboardEvent, day: string) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = addDays(day, step);
    setSelected(next);
    if (monthKey(next) !== month) setMonth(monthKey(next));
    requestAnimationFrame(() => (document.querySelector(`[data-cal-day="${next}"]`) as HTMLElement | null)?.focus());
  };

  return (
    <>
      <div {...stylex.props(w.head)}>
        <div {...stylex.props(w.titleRow)}>
          <h2 {...stylex.props(w.title)}>{title}</h2>
          <span {...stylex.props(w.meta)}>{monthLabel}</span>
        </div>
        <div {...stylex.props(s.headTools)}>
          {away ? (
            <button
              type="button"
              onClick={() => {
                setMonth(monthKey(today));
                setSelected(today);
              }}
              {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}
            >
              Today
            </button>
          ) : null}
          <button type="button" aria-label="Previous month" title="Previous month" onClick={() => setMonth(shiftMonth(month, -1))} {...stylex.props(s.iconBtn)}>
            <ChevronLeft size={15} strokeWidth={1.8} />
          </button>
          <button type="button" aria-label="Next month" title="Next month" onClick={() => setMonth(shiftMonth(month, 1))} {...stylex.props(s.iconBtn)}>
            <ChevronRight size={15} strokeWidth={1.8} />
          </button>
        </div>
      </div>
      <div {...stylex.props(w.body, s.calBody)}>
        <div role="grid" aria-label={monthLabel} {...stylex.props(s.grid, !dates && s.gridNoWeeks)}>
          <div role="row" style={{ display: "contents" }}>
            {dates ? (
              <span role="columnheader" title="Teaching week" {...stylex.props(s.dow)}>
                Wk
              </span>
            ) : null}
            {DOW.map((d) => (
              <span key={d} role="columnheader" aria-label={d} {...stylex.props(s.dow)}>
                {d.slice(0, 1)}
              </span>
            ))}
          </div>
          {rows.map((row) => {
            const wk = weekLabel(row[0]!, dates);
            const isNow = row.includes(today);
            return (
              <div role="row" key={row[0]} style={{ display: "contents" }}>
                {dates ? (
                  <span role="rowheader" title={wk === "Break" ? "Mid-semester break" : wk ? `Teaching week ${wk}` : "Outside teaching weeks"} {...stylex.props(s.wk, isNow && s.wkNow)}>
                    {wk === "Break" ? "–" : (wk ?? "")}
                  </span>
                ) : null}
                {row.map((day) => {
                  const due = byDay.get(day) ?? [];
                  const other = monthKey(day) !== month;
                  const label = `${formatIn(`${day}T12:00:00Z`, "UTC", { weekday: "long", day: "numeric", month: "long" })}${due.length ? `, ${due.length} due` : ""}${day === today ? ", today" : ""}`;
                  return (
                    <button
                      key={day}
                      type="button"
                      role="gridcell"
                      data-cal-day={day}
                      tabIndex={day === selected ? 0 : -1}
                      aria-selected={day === selected}
                      aria-label={label}
                      onClick={() => setSelected(day)}
                      onKeyDown={(e) => onKey(e, day)}
                      {...stylex.props(s.day, other && s.dayOther, day === selected && day !== today && s.daySelected)}
                    >
                      <span {...stylex.props(s.num, day === today && s.numToday)}>{Number(day.slice(8))}</span>
                      {due.length ? (
                        <span {...stylex.props(s.dots)} aria-hidden="true">
                          {due.slice(0, 3).map((item) => {
                            const st = dueStatus(item.dueAt, item.handedIn, nowMs);
                            return <span key={`${item.source}:${item.itemId}`} {...stylex.props(s.dot, st === "overdue" && s.dotLate, st === "done" && s.dotDone)} />;
                          })}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div {...stylex.props(s.agenda)} aria-live="polite">
          <p {...stylex.props(s.agendaHead)}>
            {selected === today ? "Today" : shortDay(selected)}
            {dates && weekLabel(selected, dates) && weekLabel(selected, dates) !== "Break" ? ` · week ${weekLabel(selected, dates)}` : ""}
          </p>
          {picked.length === 0 ? (
            <p {...stylex.props(s.agendaEmpty)}>Nothing due.</p>
          ) : (
            picked.slice(0, 3).map((item) => {
              const href = internalHref(item.href) ?? item.url ?? "/panel/due/";
              const external = !item.href && Boolean(item.url);
              const st = dueStatus(item.dueAt, item.handedIn, nowMs);
              return (
                <Link
                  key={`${item.source}:${item.itemId}`}
                  href={href}
                  {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
                  {...stylex.props(s.agendaRow)}
                >
                  <StatusRing status={st} size={13} />
                  <span {...stylex.props(s.agendaTitle)}>{item.title}</span>
                  <span {...stylex.props(s.agendaMeta)}>
                    {item.course ? `${item.course} · ` : ""}
                    {formatIn(item.dueAt!, zone, { hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase()}
                  </span>
                </Link>
              );
            })
          )}
          {picked.length > 3 ? (
            <Link href="/panel/due/" {...stylex.props(ui.moreLink)}>
              <span>{picked.length - 3} more</span>
            </Link>
          ) : null}
        </div>
      </div>
    </>
  );
}

type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";

/** A scratchpad that saves as you type. Only the student reads it; agents never see it. */
export function NotesWidget({ notes, title }: { notes: string; title: string }) {
  const { saveWidgets } = usePanel();
  const [text, setText] = useState(notes);
  const [state, setState] = useState<SaveState>("idle");
  const focused = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<string | null>(null);
  const textRef = useRef(text);
  textRef.current = text;

  // Another tab or device saved: take its text, unless the student is typing here.
  useEffect(() => {
    if (!focused.current && pending.current === null && state !== "error") setText(notes);
  }, [notes, state]);

  const flush = async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const value = pending.current;
    if (value === null) return;
    setState("saving");
    const saved = await saveWidgets({ notes: value });
    if (!saved) {
      setState("error");
      return;
    }
    // Typed more while that save was on its way: the next one is already queued.
    if (pending.current === value) {
      pending.current = null;
      setState("saved");
    }
  };

  const onChange = (value: string) => {
    setText(value);
    pending.current = value;
    setState("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 700);
  };

  useEffect(
    () => () => {
      if (pending.current !== null) void saveWidgets({ notes: pending.current });
    },
    // Unmount only: the latest text is in the ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const status =
    state === "saving" || state === "dirty" ? (
      "Saving…"
    ) : state === "saved" ? (
      "Saved"
    ) : state === "error" ? (
      <>
        <span {...stylex.props(s.saveError)}>Not saved</span>{" "}
        <button type="button" onClick={() => void flush()} {...stylex.props(s.linkBtn)}>
          Retry
        </button>
      </>
    ) : null;
  const near = text.length > NOTES_LIMIT - 400;

  return (
    <>
      <div {...stylex.props(w.head)}>
        <div {...stylex.props(w.titleRow)}>
          <h2 {...stylex.props(w.title)}>{title}</h2>
          <span {...stylex.props(w.meta)}>Only you see these</span>
        </div>
        <span role="status" {...stylex.props(s.saveState)}>
          {status}
          {near ? ` · ${text.length.toLocaleString()} / ${NOTES_LIMIT.toLocaleString()}` : ""}
        </span>
      </div>
      <div {...stylex.props(w.body, s.notesBody)}>
        <textarea
          aria-label="Notes"
          value={text}
          maxLength={NOTES_LIMIT}
          placeholder="A room number, a question for your tutor, what to start tomorrow…"
          spellCheck
          onFocus={() => (focused.current = true)}
          onBlur={() => {
            focused.current = false;
            if (pending.current !== null) void flush();
          }}
          onChange={(e) => onChange(e.target.value)}
          {...stylex.props(s.notes)}
        />
      </div>
    </>
  );
}
