"use client";

import React, { useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import Clock from "react-clock";
import { dayKey, formatIn } from "@/lib/date";
import { useNow } from "@/lib/use-now";
import { useFit, type Fit } from "@/lib/widget-fit";
import type { TimetableClass } from "@/types";
import { glance as g } from "@/styles/glance";
import { colors, text, leading, tracking } from "@/styles/tokens.stylex";
import { widget as w } from "@/styles/widget";
import { SettingChoice, SettingSep, SettingSwitch, WidgetSettings, usePrefs } from "./WidgetSettings";

const s = stylex.create({
  clock: {
    flex: 1,
    display: "flex",
    alignItems: "center",
    gap: 18,
    minWidth: 0,
  },
  // react-clock draws with plain elements; globals.css tints them from this colour.
  face: {
    flexShrink: 0,
    color: colors.fg,
  },
  time: {
    display: "flex",
    alignItems: "baseline",
    gap: 2,
  },
  seconds: {
    fontSize: text.title,
    fontWeight: 500,
    letterSpacing: tracking.title,
    color: colors.muted,
  },
  half: {
    marginLeft: 4,
  },
  colon: {
    marginLeft: 1,
    marginRight: 1,
  },
  other: {
    display: "flex",
    alignItems: "baseline",
    gap: 6,
    marginTop: 6,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  // Full width: the clock on the left, today's classes along a line of hours on the right.
  wide: {
    flex: 1,
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "center",
    gap: 32,
    minWidth: 0,
  },
  bigM: {
    fontSize: text.display,
    lineHeight: leading.display,
    letterSpacing: tracking.display,
  },
  next: {
    display: "flex",
    alignItems: "baseline",
    gap: 6,
    marginTop: 6,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
    minWidth: 0,
  },
  nextWhat: {
    fontSize: text.small,
    fontWeight: 500,
    color: colors.fg,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    minWidth: 0,
  },
  soon: {
    margin: 0,
    padding: 0,
    listStyle: "none",
    display: "flex",
    flexDirection: "column",
    alignSelf: "center",
    minWidth: 0,
  },
  soonRow: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "baseline",
    gap: 12,
    paddingTop: 8,
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: { default: colors.separator, ":last-child": "transparent" },
  },
  day: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    minWidth: 0,
  },
  track: {
    position: "relative",
    height: 44,
    borderRadius: 8,
    backgroundColor: colors.surface2,
  },
  block: {
    position: "absolute",
    top: 4,
    bottom: 4,
    display: "flex",
    alignItems: "center",
    paddingLeft: 8,
    paddingRight: 6,
    borderRadius: 6,
    backgroundColor: colors.surface,
    boxShadow: `inset 0 0 0 1px ${colors.border}`,
    fontSize: text.caption,
    lineHeight: leading.caption,
    fontWeight: 500,
    color: colors.fg,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  blockPast: {
    color: colors.muted,
    backgroundColor: "transparent",
  },
  blockNow: {
    backgroundColor: colors.fg,
    color: colors.surface,
    boxShadow: "none",
  },
  nowLine: {
    position: "absolute",
    top: -3,
    bottom: -3,
    width: 2,
    marginLeft: -1,
    borderRadius: 1,
    backgroundColor: colors.fg,
  },
  hours: {
    position: "relative",
    height: 14,
  },
  hour: {
    position: "absolute",
    transform: "translateX(-50%)",
    fontSize: text.caption,
    lineHeight: leading.caption,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  otherTime: {
    fontSize: text.small,
    fontWeight: 500,
    color: colors.fg,
    fontVariantNumeric: "tabular-nums",
  },
});

type ClockPrefs = { face: "analog" | "digital"; hour12: boolean; seconds: boolean; studyZone: boolean };
const DEFAULTS: ClockPrefs = { face: "analog", hour12: true, seconds: false, studyZone: true };

function deviceZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

function cityOf(zone: string): string {
  return zone.split("/").pop()!.replace(/_/g, " ");
}

function pieces(date: Date, hour12: boolean, zone?: string): { h: string; m: string; s: string; half: string | null } {
  const parts = new Intl.DateTimeFormat("en-AU", {
    ...(zone ? { timeZone: zone } : {}),
    hour: hour12 ? "numeric" : "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: hour12 ? "h12" : "h23",
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { h: get("hour"), m: get("minute"), s: get("second"), half: hour12 ? get("dayPeriod").toLowerCase() || null : null };
}

/** Days between two zones' calendar dates: -1, 0 or 1. */
function dayShift(date: Date, zone: string): number {
  const key = (z?: string) => new Intl.DateTimeFormat("en-CA", { ...(z ? { timeZone: z } : {}), year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  const a = Date.parse(key(zone));
  const b = Date.parse(key());
  return Math.round((a - b) / 86_400_000);
}

const DIAL: Record<Fit, number> = { xs: 72, s: 88, m: 112, l: 128 };

function hourIn(iso: string | Date, zone: string): number {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return get("hour") + get("minute") / 60;
}

function clockTime(iso: string, zone: string, hour12: boolean): string {
  return formatIn(iso, zone, { hour: "numeric", minute: "2-digit", hour12 }).replace(/\s?([ap])\.?m\.?$/i, (_, a) => ` ${a.toLowerCase()}m`);
}

function inMinutes(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `in ${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `in ${h} h ${r} min` : `in ${h} h`;
}

function className(c: TimetableClass): string {
  return c.unit ? `${c.unit}${c.kind ? ` ${c.kind}` : ""}` : c.title;
}

/** Today's classes on a line of hours, with where the day is now. Plain boxes, no drawing. */
function DayLine({ classes, now, zone, hour12 }: { classes: TimetableClass[]; now: Date; zone: string; hour12: boolean }) {
  const first = Math.min(...classes.map((c) => hourIn(c.start, zone)));
  const last = Math.max(...classes.map((c) => hourIn(c.end, zone)));
  const from = Math.max(0, Math.min(9, Math.floor(first)));
  const nowAt = hourIn(now, zone);
  const to = Math.min(24, Math.max(17, Math.ceil(last), Math.ceil(nowAt + 0.5)));
  const span = to - from;
  const at = (h: number) => `${((h - from) / span) * 100}%`;
  const nowH = nowAt;
  const nowMs = now.getTime();
  const step = span > 10 ? 3 : 2;
  const marks: number[] = [];
  for (let h = Math.ceil(from / step) * step; h <= to; h += step) marks.push(h);
  return (
    <div {...stylex.props(s.day)}>
      <div {...stylex.props(s.track)}>
        {classes.map((c) => {
          const a = hourIn(c.start, zone);
          const b = hourIn(c.end, zone);
          const live = Date.parse(c.start) <= nowMs && nowMs < Date.parse(c.end);
          const past = Date.parse(c.end) <= nowMs;
          return (
            <div
              key={c.id}
              title={`${className(c)} · ${clockTime(c.start, zone, hour12)}–${clockTime(c.end, zone, hour12)}${c.location ? ` · ${c.location}` : ""}`}
              {...stylex.props(s.block, past && s.blockPast, live && s.blockNow)}
              style={{ left: `calc(${at(a)} + 1px)`, width: `calc(${((b - a) / span) * 100}% - 2px)` }}
            >
              {c.unit ?? c.title}
            </div>
          );
        })}
        {nowH >= from && nowH <= to ? <div {...stylex.props(s.nowLine)} style={{ left: at(nowH) }} aria-hidden="true" /> : null}
      </div>
      <div {...stylex.props(s.hours)} aria-hidden="true">
        {marks.map((h) => (
          <span key={h} {...stylex.props(s.hour)} style={{ left: at(h) }}>
            {hour12 ? `${h % 12 || 12}${h < 12 || h === 24 ? "am" : "pm"}` : `${String(h).padStart(2, "0")}:00`}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * The time on this device, large, with the clock face beside it. When the student's study zone
 * (Settings) is somewhere else, its time sits underneath.
 */
export function ClockWidget({ zone, title, classes = [] }: { zone: string; title: string; classes?: TimetableClass[] }) {
  const [prefs, setPrefs] = usePrefs("clock", DEFAULTS);
  const fit = useFit();
  const now = useNow(prefs.seconds ? 1000 : 60_000);
  // The device's zone is only known in the browser; until then show the study zone's.
  const [device, setDevice] = useState<string | null>(null);
  useEffect(() => setDevice(deviceZone()), []);
  const here = device ?? zone;
  const t = pieces(now, prefs.hour12, here);
  const differs = device !== null && device !== zone && pieces(now, true, zone).h + pieces(now, true, zone).m !== pieces(now, true, here).h + pieces(now, true, here).m;
  const other = pieces(now, prefs.hour12, zone);
  const shift = differs ? dayShift(now, zone) : 0;
  const nowMs = now.getTime();
  const today = dayKey(now.toISOString(), zone);
  const todays = classes.filter((c) => dayKey(c.start, zone) === today).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const upcoming = classes.filter((c) => Date.parse(c.end) > nowMs).sort((a, b) => Date.parse(a.start) - Date.parse(b.start))[0] ?? null;
  const wide = fit === "l";
  const showNext = fit === "m" && upcoming !== null;
  // Full width with no classes left today: the next few instead of a day line.
  const soon = wide && todays.length === 0 ? classes.filter((c) => Date.parse(c.start) > nowMs).sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).slice(0, 3) : [];

  return (
    <>
      <div {...stylex.props(w.head)}>
        <div {...stylex.props(w.titleRow)}>
          <h2 {...stylex.props(w.title)}>{title}</h2>
          {differs ? <span {...stylex.props(w.meta)}>{cityOf(here)}</span> : null}
        </div>
        <WidgetSettings title="Clock options">
          <SettingChoice
            label="Face"
            value={prefs.face}
            options={[
              { value: "analog", label: "Dial" },
              { value: "digital", label: "Digits" },
            ]}
            onChange={(face) => setPrefs({ face })}
          />
          <SettingChoice
            label="Hours"
            value={prefs.hour12 ? "12" : "24"}
            options={[
              { value: "12", label: "12-hour" },
              { value: "24", label: "24-hour" },
            ]}
            onChange={(v) => setPrefs({ hour12: v === "12" })}
          />
          <SettingSwitch label="Seconds" checked={prefs.seconds} onChange={(seconds) => setPrefs({ seconds })} />
          <SettingSep />
          <SettingSwitch
            label={`${cityOf(zone)} time`}
            hint="When this device is elsewhere"
            checked={prefs.studyZone}
            onChange={(studyZone) => setPrefs({ studyZone })}
          />
        </WidgetSettings>
      </div>
      <div {...stylex.props(w.body, g.body)}>
        <div {...stylex.props(wide ? s.wide : s.clock)}>
          <div {...stylex.props(s.clock)}>
            {prefs.face === "analog" ? (
              <div {...stylex.props(s.face)} aria-hidden="true">
                <Clock
                  value={now}
                  size={DIAL[fit]}
                  renderNumbers={false}
                  renderSecondHand={prefs.seconds}
                  hourMarksLength={12}
                  hourMarksWidth={1.5}
                  minuteMarksLength={5}
                  minuteMarksWidth={1}
                  hourHandLength={50}
                  hourHandOppositeLength={8}
                  hourHandWidth={3}
                  minuteHandLength={72}
                  minuteHandOppositeLength={8}
                  minuteHandWidth={2}
                  secondHandLength={80}
                  secondHandOppositeLength={14}
                  secondHandWidth={1}
                />
              </div>
            ) : null}
            <div {...stylex.props(g.readout)}>
              <p {...stylex.props(g.big, s.time, (fit === "m" || wide) && s.bigM)}>
                <time dateTime={now.toISOString()}>
                  {t.h}
                  <span {...stylex.props(s.colon)}>:</span>
                  {t.m}
                </time>
                {prefs.seconds ? <span {...stylex.props(s.seconds)}>:{t.s}</span> : null}
                {t.half ? <span {...stylex.props(g.bigUnit, s.half)}>{t.half}</span> : null}
              </p>
              <p {...stylex.props(g.line)}>
                {new Intl.DateTimeFormat("en-AU", {
                  ...(device ? {} : { timeZone: zone }),
                  weekday: fit === "xs" ? "short" : "long",
                  day: "numeric",
                  month: fit === "xs" ? "short" : "long",
                }).format(now)}
              </p>
              {differs && prefs.studyZone ? (
                <p {...stylex.props(g.meta, s.other)}>
                  <span>{cityOf(zone)}</span>
                  <span {...stylex.props(s.otherTime)}>
                    {other.h}:{other.m}
                    {other.half ? ` ${other.half}` : ""}
                  </span>
                  {shift !== 0 ? <span>{shift > 0 ? "tomorrow" : "yesterday"}</span> : null}
                </p>
              ) : null}
              {showNext && upcoming ? (
                <p {...stylex.props(g.meta, s.next)}>
                  <span {...stylex.props(s.nextWhat)}>{className(upcoming)}</span>
                  <span>
                    {Date.parse(upcoming.start) <= nowMs
                      ? `until ${clockTime(upcoming.end, zone, prefs.hour12)}`
                      : dayKey(upcoming.start, zone) === today
                        ? inMinutes(Date.parse(upcoming.start) - nowMs)
                        : formatIn(upcoming.start, zone, { weekday: "short", hour: "numeric", minute: "2-digit", hour12: prefs.hour12 })}
                  </span>
                </p>
              ) : null}
            </div>
          </div>
          {wide && todays.length > 0 ? <DayLine classes={todays} now={now} zone={zone} hour12={prefs.hour12} /> : null}
          {soon.length ? (
            <ul {...stylex.props(s.soon)} aria-label="Next classes">
              {soon.map((c) => (
                <li key={c.id} {...stylex.props(s.soonRow)}>
                  <span {...stylex.props(s.nextWhat)}>{className(c)}</span>
                  <span {...stylex.props(g.meta)}>
                    {formatIn(c.start, zone, { weekday: "short", hour: "numeric", minute: "2-digit", hour12: prefs.hour12 })}
                    {c.location ? ` · ${c.location}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    </>
  );
}
