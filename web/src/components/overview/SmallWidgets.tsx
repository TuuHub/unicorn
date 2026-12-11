"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import * as stylex from "@stylexjs/stylex";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { StatusRing, dueStatus } from "@/components/StatusIcon";
import { dayKey, formatIn, internalHref } from "@/lib/date";
import { addDays, mondayOf, termDates, weekday, weekLabel } from "@/lib/term-week";
import { atLeast, useFit } from "@/lib/widget-fit";
import { glance as g, shortDay } from "@/styles/glance";
import { usePanel } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, radii } from "@/styles/tokens.stylex";
import { widget as w } from "@/styles/widget";
import type { SerializedItem, TermSetting, TimetableClass } from "@/types";
import { SettingChoice, SettingSwitch, WidgetSettings, usePrefs } from "./WidgetSettings";

const NOTES_LIMIT = 4000;
const s = stylex.create({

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
  // Wide: the month on the left, the chosen day on the right.
  calSplit: {
    display: "grid",
    gridTemplateColumns: "minmax(260px, 1fr) minmax(0, 1fr)",
    alignItems: "start",
    gap: 16,
  },
  calSplitL: {
    gridTemplateColumns: "minmax(0, 440px) minmax(0, 1fr)",
    gap: 24,
  },
  dayXs: {
    height: 30,
    fontSize: 12,
  },
  dayL: {
    height: 42,
  },
  agendaSide: {
    alignSelf: "stretch",
    paddingTop: 2,
    paddingLeft: 16,
    borderTopWidth: 0,
    borderLeftWidth: 1,
    borderLeftStyle: "solid",
    borderLeftColor: colors.separator,
  },
  agendaSection: {
    margin: 0,
    paddingTop: 10,
    paddingBottom: 2,
    fontSize: 12,
    color: colors.muted,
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
  notesXs: {
    minHeight: 120,
    fontSize: 13,
    lineHeight: "20px",
  },
  // Wide: more room to write, at a measure that stays readable.
  notesWide: {
    minHeight: 220,
    paddingTop: 16,
    paddingBottom: 16,
    paddingLeft: 18,
    paddingRight: 18,
    fontSize: 15,
    lineHeight: "24px",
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
});

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

type CalendarPrefs = { weekStart: "mon" | "sun"; weekNumbers: boolean; classes: boolean };
const CAL_DEFAULTS: CalendarPrefs = { weekStart: "mon", weekNumbers: true, classes: true };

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
  classes,
  title,
}: {
  items: SerializedItem[];
  zone: string;
  nowIso: string;
  term: TermSetting;
  classes: TimetableClass[];
  title: string;
}) {
  const today = dayKey(nowIso, zone);
  const nowMs = Date.parse(nowIso);
  const [month, setMonth] = useState(monthKey(today));
  const [selected, setSelected] = useState(today);
  const dates = termDates(term);
  const [prefs, setPrefs] = usePrefs("calendar", CAL_DEFAULTS);
  const fit = useFit();
  const side = atLeast(fit, "m");
  const agendaMax = side ? 6 : fit === "xs" ? 2 : 3;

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

  const classDays = useMemo(() => {
    const map = new Map<string, TimetableClass[]>();
    for (const c of classes) {
      const key = dayKey(c.start, zone);
      map.set(key, [...(map.get(key) ?? []), c]);
    }
    return map;
  }, [classes, zone]);

  const first = `${month}-01`;
  // Sunday-first grids start the day before the Monday on or before the 1st.
  const sundayFirst = prefs.weekStart === "sun";
  const gridStart = sundayFirst ? (weekday(first) === 6 ? first : addDays(mondayOf(first), -1)) : mondayOf(first);
  const showWeeks = Boolean(dates) && prefs.weekNumbers;
  const rows: string[][] = [];
  for (let r = 0; r < 6; r++) {
    const row = Array.from({ length: 7 }, (_, c) => addDays(gridStart, r * 7 + c));
    // A sixth row only when the month reaches into it.
    if (r >= 4 && monthKey(row[0]!) !== month) break;
    rows.push(row);
  }
  const monthLabel = formatIn(`${first}T12:00:00Z`, "UTC", { month: "long", year: "numeric" });
  const picked = byDay.get(selected) ?? [];
  // Full width: what comes after the chosen day fills the rest of the agenda.
  const later =
    fit === "l"
      ? items
          .filter((item) => item.dueAt && !item.handedIn && dayKey(item.dueAt, zone) > selected)
          .sort((a, b) => Date.parse(a.dueAt!) - Date.parse(b.dueAt!))
          .slice(0, Math.max(0, 6 - Math.min(picked.length, 6)))
      : [];
  const pickedClasses = prefs.classes ? (classDays.get(selected) ?? []) : [];
  const selectedWeek = weekLabel(selected, dates);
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
        <div {...stylex.props(g.headTools)}>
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
          <button type="button" aria-label="Previous month" title="Previous month" onClick={() => setMonth(shiftMonth(month, -1))} {...stylex.props(g.iconBtn)}>
            <ChevronLeft size={15} strokeWidth={1.8} />
          </button>
          <button type="button" aria-label="Next month" title="Next month" onClick={() => setMonth(shiftMonth(month, 1))} {...stylex.props(g.iconBtn)}>
            <ChevronRight size={15} strokeWidth={1.8} />
          </button>
          <WidgetSettings title="Calendar options">
            <SettingChoice
              label="Week starts on"
              value={prefs.weekStart}
              options={[
                { value: "mon", label: "Monday" },
                { value: "sun", label: "Sunday" },
              ]}
              onChange={(weekStart) => setPrefs({ weekStart })}
            />
            <SettingSwitch label="Semester weeks" hint="A column of week numbers" checked={prefs.weekNumbers} onChange={(weekNumbers) => setPrefs({ weekNumbers })} />
            <SettingSwitch label="Classes" hint="Under the selected day" checked={prefs.classes} onChange={(classes) => setPrefs({ classes })} />
          </WidgetSettings>
        </div>
      </div>
      <div {...stylex.props(w.body, s.calBody)}>
        <div {...stylex.props(side && s.calSplit, fit === "l" && s.calSplitL)}>
        <div role="grid" aria-label={monthLabel} {...stylex.props(s.grid, !showWeeks && s.gridNoWeeks)}>
          <div role="row" style={{ display: "contents" }}>
            {showWeeks ? (
              <span role="columnheader" title="Teaching week" {...stylex.props(s.dow)}>
                Wk
              </span>
            ) : null}
            {(sundayFirst ? ["Sun", ...DOW.slice(0, 6)] : DOW).map((d) => (
              <span key={d} role="columnheader" aria-label={d} {...stylex.props(s.dow)}>
                {d.slice(0, 1)}
              </span>
            ))}
          </div>
          {rows.map((row) => {
            // The row's Monday names its teaching week.
            const wk = weekLabel(row[sundayFirst ? 1 : 0]!, dates);
            const isNow = row.includes(today);
            return (
              <div role="row" key={row[0]} style={{ display: "contents" }}>
                {showWeeks ? (
                  <span role="rowheader" title={wk?.long ?? "Outside the semester"} {...stylex.props(s.wk, isNow && s.wkNow)}>
                    {wk?.short ?? ""}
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
                      {...stylex.props(s.day, fit === "xs" && s.dayXs, fit === "l" && s.dayL, other && s.dayOther, day === selected && day !== today && s.daySelected)}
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
        <div {...stylex.props(s.agenda, side && s.agendaSide)} aria-live="polite">
          <p {...stylex.props(s.agendaHead)}>
            {selected === today ? "Today" : shortDay(selected)}
            {selectedWeek ? ` · ${selectedWeek.long.replace(/^Teaching week/, "week")}` : ""}
          </p>
          {picked.length === 0 ? (
            <p {...stylex.props(s.agendaEmpty)}>Nothing due.</p>
          ) : (
            picked.slice(0, agendaMax).map((item) => {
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
          {picked.length > agendaMax ? (
            <Link href="/panel/due/" {...stylex.props(ui.moreLink)}>
              <span>{picked.length - agendaMax} more</span>
            </Link>
          ) : null}
          {pickedClasses.length && side ? (
            <>
              <p {...stylex.props(s.agendaSection)}>Classes</p>
              {pickedClasses.slice(0, 5).map((c) => (
                <p key={c.id} {...stylex.props(s.agendaRow)} title={c.title}>
                  <span {...stylex.props(s.agendaMeta)} style={{ minWidth: 58 }}>
                    {formatIn(c.start, zone, { hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase()}
                  </span>
                  <span {...stylex.props(s.agendaTitle)}>
                    {c.unit ?? c.title}
                    {c.unit && c.kind ? ` ${c.kind}` : ""}
                  </span>
                  {c.location && fit === "l" ? <span {...stylex.props(s.agendaMeta)}>{c.location}</span> : null}
                </p>
              ))}
            </>
          ) : pickedClasses.length ? (
            <p {...stylex.props(s.agendaEmpty)}>
              {pickedClasses.length} class{pickedClasses.length === 1 ? "" : "es"} ·{" "}
              {formatIn(pickedClasses[0]!.start, zone, { hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase()} –{" "}
              {formatIn(pickedClasses.at(-1)!.end, zone, { hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase()}
            </p>
          ) : null}
          {later.length ? (
            <>
              <p {...stylex.props(s.agendaSection)}>After that</p>
              {later.map((item) => (
                <Link
                  key={`${item.source}:${item.itemId}`}
                  href={internalHref(item.href) ?? item.url ?? "/panel/due/"}
                  {...stylex.props(s.agendaRow)}
                >
                  <StatusRing status={dueStatus(item.dueAt, item.handedIn, nowMs)} size={13} />
                  <span {...stylex.props(s.agendaTitle)}>{item.title}</span>
                  <span {...stylex.props(s.agendaMeta)}>
                    {item.course ? `${item.course} · ` : ""}
                    {shortDay(dayKey(item.dueAt!, zone))}
                  </span>
                </Link>
              ))}
            </>
          ) : null}
        </div>
        </div>
      </div>
    </>
  );
}

type SaveState = "idle" | "dirty" | "saving" | "saved" | "error";

/** A scratchpad that saves as you type. Only the student reads it; agents never see it. */
export function NotesWidget({ notes, title }: { notes: string; updatedAt?: string | null; title: string }) {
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
        <button type="button" onClick={() => void flush()} {...stylex.props(g.linkBtn)}>
          Retry
        </button>
      </>
    ) : null;
  const near = text.length > NOTES_LIMIT - 400;
  const fit = useFit();

  return (
    <>
      <div {...stylex.props(w.head)}>
        <div {...stylex.props(w.titleRow)}>
          <h2 {...stylex.props(w.title)}>{title}</h2>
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
          placeholder="Only you see these. A room number, a question for your tutor, what to start tomorrow…"
          spellCheck
          onFocus={() => (focused.current = true)}
          onBlur={() => {
            focused.current = false;
            if (pending.current !== null) void flush();
          }}
          onChange={(e) => onChange(e.target.value)}
          {...stylex.props(s.notes, fit === "xs" && s.notesXs, atLeast(fit, "m") && s.notesWide)}
        />
      </div>
    </>
  );
}
