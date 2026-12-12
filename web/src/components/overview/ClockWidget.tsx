"use client";

import React, { useEffect, useMemo, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { cachedFormatter, dayKey, formatIn } from "@/lib/date";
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
  face: {
    flexShrink: 0,
    color: colors.fg,
    lineHeight: 0,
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

const DIAL_TICKS = Array.from({ length: 12 }, (_, i) => i * 30);

/** Lightweight pure SVG analog clock dial — replaces react-clock (~65 DOM divs + global CSS). */
const AnalogDial = React.memo(function AnalogDial({
  hours,
  minutes,
  seconds,
  size,
  showSeconds,
}: {
  hours: number;
  minutes: number;
  seconds: number;
  size: number;
  showSeconds: boolean;
}) {
  const hourAngle = ((hours % 12) + minutes / 60) * 30;
  const minAngle = (minutes + (showSeconds ? seconds / 60 : 0)) * 6;
  const secAngle = seconds * 6;
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden="true" style={{ display: "block" }}>
      <circle cx="50" cy="50" r="48.5" fill="currentColor" fillOpacity="0.03" stroke="currentColor" strokeOpacity="0.14" strokeWidth="1.2" />
      {DIAL_TICKS.map((deg) => (
        <line
          key={deg}
          x1="50"
          y1="6.5"
          x2="50"
          y2={deg % 90 === 0 ? "13.5" : "11"}
          stroke="currentColor"
          strokeOpacity={deg % 90 === 0 ? "0.72" : "0.34"}
          strokeWidth={deg % 90 === 0 ? "1.8" : "1.2"}
          strokeLinecap="round"
          transform={`rotate(${deg} 50 50)`}
        />
      ))}
      <line x1="50" y1="54" x2="50" y2="25" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" transform={`rotate(${hourAngle} 50 50)`} />
      <line x1="50" y1="55" x2="50" y2="15" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" transform={`rotate(${minAngle} 50 50)`} />
      {showSeconds ? (
        <line x1="50" y1="58" x2="50" y2="12" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.2" strokeLinecap="round" transform={`rotate(${secAngle} 50 50)`} />
      ) : null}
      <circle cx="50" cy="50" r="3" fill="currentColor" />
    </svg>
  );
});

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

function pieces(date: Date, hour12: boolean, zone?: string): { h: string; m: string; s: string; h24: number; mNum: number; sNum: number; half: string | null } {
  const parts = cachedFormatter("en-AU", {
    ...(zone ? { timeZone: zone } : {}),
    hour: hour12 ? "numeric" : "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: hour12 ? "h12" : "h23",
  }).formatToParts(date);
  let h = "";
  let m = "";
  let sStr = "";
  let half = "";
  for (const p of parts) {
    if (p.type === "hour") h = p.value;
    else if (p.type === "minute") m = p.value;
    else if (p.type === "second") sStr = p.value;
    else if (p.type === "dayPeriod") half = p.value.toLowerCase();
  }
  const rawH = Number(h) || 0;
  const h24 = hour12 ? (half.startsWith("p") ? (rawH % 12) + 12 : rawH % 12) : rawH;
  return { h, m, s: sStr, h24, mNum: Number(m) || 0, sNum: Number(sStr) || 0, half: hour12 ? half || null : null };
}

function dayShift(date: Date, zone: string): number {
  const key = (z?: string) =>
    cachedFormatter("en-CA", { ...(z ? { timeZone: z } : {}), year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  const a = Date.parse(key(zone));
  const b = Date.parse(key());
  return Math.round((a - b) / 86_400_000);
}

const DIAL: Record<Fit, number> = { xs: 72, s: 88, m: 112, l: 128 };

function hourIn(iso: string | Date, zone: string): number {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const parts = cachedFormatter("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  let hh = 0;
  let mm = 0;
  for (const p of parts) {
    if (p.type === "hour") hh = Number(p.value) || 0;
    else if (p.type === "minute") mm = Number(p.value) || 0;
  }
  return hh + mm / 60;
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

interface ParsedClass {
  cls: TimetableClass;
  startMs: number;
  endMs: number;
  startHour: number;
  endHour: number;
  day: string;
}

const DayLine = React.memo(function DayLine({
  classes,
  nowMs,
  nowAt,
  zone,
  hour12,
}: {
  classes: ParsedClass[];
  nowMs: number;
  nowAt: number;
  zone: string;
  hour12: boolean;
}) {
  const layout = useMemo(() => {
    let first = 24;
    let last = 0;
    for (const c of classes) {
      if (c.startHour < first) first = c.startHour;
      if (c.endHour > last) last = c.endHour;
    }
    const from = Math.max(0, Math.min(9, Math.floor(first)));
    const to = Math.min(24, Math.max(17, Math.ceil(last), Math.ceil(nowAt + 0.5)));
    const span = Math.max(1, to - from);
    const step = span > 10 ? 3 : 2;
    const marks: number[] = [];
    for (let h = Math.ceil(from / step) * step; h <= to; h += step) marks.push(h);
    return { from, to, span, marks };
  }, [classes, nowAt]);

  const at = (h: number) => `${((h - layout.from) / layout.span) * 100}%`;

  return (
    <div {...stylex.props(s.day)}>
      <div {...stylex.props(s.track)}>
        {classes.map((item) => {
          const { cls: c, startMs, endMs, startHour, endHour } = item;
          const live = startMs <= nowMs && nowMs < endMs;
          const past = endMs <= nowMs;
          return (
            <div
              key={c.id}
              title={`${className(c)} · ${clockTime(c.start, zone, hour12)}–${clockTime(c.end, zone, hour12)}${c.location ? ` · ${c.location}` : ""}`}
              {...stylex.props(s.block, past && s.blockPast, live && s.blockNow)}
              style={{ left: `calc(${at(startHour)} + 1px)`, width: `calc(${((endHour - startHour) / layout.span) * 100}% - 2px)` }}
            >
              {c.unit ?? c.title}
            </div>
          );
        })}
        {nowAt >= layout.from && nowAt <= layout.to ? <div {...stylex.props(s.nowLine)} style={{ left: at(nowAt) }} aria-hidden="true" /> : null}
      </div>
      <div {...stylex.props(s.hours)} aria-hidden="true">
        {layout.marks.map((h) => (
          <span key={h} {...stylex.props(s.hour)} style={{ left: at(h) }}>
            {hour12 ? `${h % 12 || 12}${h < 12 || h === 24 ? "am" : "pm"}` : `${String(h).padStart(2, "0")}:00`}
          </span>
        ))}
      </div>
    </div>
  );
});

export const ClockWidget = React.memo(function ClockWidget({
  zone,
  title,
  classes = [],
}: {
  zone: string;
  title: string;
  classes?: TimetableClass[];
}) {
  const [prefs, setPrefs] = usePrefs("clock", DEFAULTS);
  const fit = useFit();
  const now = useNow(prefs.seconds ? 1000 : 60_000);
  const [device, setDevice] = useState<string | null>(null);
  useEffect(() => setDevice(deviceZone()), []);

  const here = device ?? zone;
  const t = pieces(now, prefs.hour12, here);
  const other = pieces(now, prefs.hour12, zone);
  const differs = device !== null && device !== zone && (other.h24 !== t.h24 || other.mNum !== t.mNum);
  const shift = differs ? dayShift(now, zone) : 0;
  const nowMs = now.getTime();
  // Bucket timetable recalculation to the current minute so 1s clock ticks never re-scan classes.
  const minuteBucket = Math.floor(nowMs / 60_000);

  const parsedClasses = useMemo<ParsedClass[]>(() => {
    const out = classes.map((cls) => ({
      cls,
      startMs: Date.parse(cls.start),
      endMs: Date.parse(cls.end),
      startHour: hourIn(cls.start, zone),
      endHour: hourIn(cls.end, zone),
      day: dayKey(cls.start, zone),
    }));
    out.sort((a, b) => a.startMs - b.startMs);
    return out;
  }, [classes, zone]);

  const { today, todays, upcoming, soon, nowAt, dateLabel } = useMemo(() => {
    const snap = new Date(minuteBucket * 60_000);
    const snapMs = snap.getTime();
    const todayStr = dayKey(snap.toISOString(), zone);
    const todayList = parsedClasses.filter((c) => c.day === todayStr);
    const nextCls = parsedClasses.find((c) => c.endMs > snapMs) ?? null;
    const soonList = todayList.length === 0 ? parsedClasses.filter((c) => c.startMs > snapMs).slice(0, 3) : [];
    const dateStr = cachedFormatter("en-AU", {
      ...(device ? {} : { timeZone: zone }),
      weekday: fit === "xs" ? "short" : "long",
      day: "numeric",
      month: fit === "xs" ? "short" : "long",
    }).format(snap);
    return {
      today: todayStr,
      todays: todayList,
      upcoming: nextCls,
      soon: soonList,
      nowAt: hourIn(snap, zone),
      dateLabel: dateStr,
    };
  }, [parsedClasses, minuteBucket, zone, device, fit]);

  const wide = fit === "l";
  const showNext = fit === "m" && upcoming !== null;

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
                <AnalogDial hours={t.h24} minutes={t.mNum} seconds={t.sNum} size={DIAL[fit]} showSeconds={prefs.seconds} />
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
              <p {...stylex.props(g.line)}>{dateLabel}</p>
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
                  <span {...stylex.props(s.nextWhat)}>{className(upcoming.cls)}</span>
                  <span>
                    {upcoming.startMs <= nowMs
                      ? `until ${clockTime(upcoming.cls.end, zone, prefs.hour12)}`
                      : upcoming.day === today
                        ? inMinutes(upcoming.startMs - nowMs)
                        : formatIn(upcoming.cls.start, zone, { weekday: "short", hour: "numeric", minute: "2-digit", hour12: prefs.hour12 })}
                  </span>
                </p>
              ) : null}
            </div>
          </div>
          {wide && todays.length > 0 ? <DayLine classes={todays} nowMs={nowMs} nowAt={nowAt} zone={zone} hour12={prefs.hour12} /> : null}
          {wide && soon.length > 0 ? (
            <ul {...stylex.props(s.soon)} aria-label="Next classes">
              {soon.map(({ cls: c }) => (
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
});
