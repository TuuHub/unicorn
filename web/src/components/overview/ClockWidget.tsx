"use client";

import React, { useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import Clock from "react-clock";
import { useNow } from "@/lib/use-now";
import { glance as g } from "@/styles/glance";
import { colors } from "@/styles/tokens.stylex";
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
    fontSize: 15,
    fontWeight: 500,
    letterSpacing: "-0.01em",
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
  otherTime: {
    fontSize: 13,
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

function zoneLabel(date: Date, zone?: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-AU", { ...(zone ? { timeZone: zone } : {}), timeZoneName: "short" }).formatToParts(date);
    return parts.find((p) => p.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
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

/**
 * The time on this device, large, with the clock face beside it. When the student's study zone
 * (Settings) is somewhere else, its time sits underneath.
 */
export function ClockWidget({ zone, title }: { zone: string; title: string }) {
  const [prefs, setPrefs] = usePrefs("clock", DEFAULTS);
  const now = useNow(prefs.seconds ? 1000 : 60_000);
  // The device's zone is only known in the browser; until then show the study zone's.
  const [device, setDevice] = useState<string | null>(null);
  useEffect(() => setDevice(deviceZone()), []);
  const here = device ?? zone;
  const t = pieces(now, prefs.hour12, here);
  const differs = device !== null && device !== zone && pieces(now, true, zone).h + pieces(now, true, zone).m !== pieces(now, true, here).h + pieces(now, true, here).m;
  const other = pieces(now, prefs.hour12, zone);
  const shift = differs ? dayShift(now, zone) : 0;

  return (
    <>
      <div {...stylex.props(w.head)}>
        <div {...stylex.props(w.titleRow)}>
          <h2 {...stylex.props(w.title)}>{title}</h2>
          <span {...stylex.props(w.meta)}>{cityOf(here)}</span>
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
        <div {...stylex.props(s.clock)}>
          {prefs.face === "analog" ? (
            <div {...stylex.props(s.face)} aria-hidden="true">
              <Clock
                value={now}
                size={88}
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
            <p {...stylex.props(g.big, s.time)}>
              <time dateTime={now.toISOString()}>
                {t.h}
                <span {...stylex.props(s.colon)}>:</span>
                {t.m}
              </time>
              {prefs.seconds ? <span {...stylex.props(s.seconds)}>:{t.s}</span> : null}
              {t.half ? <span {...stylex.props(g.bigUnit, s.half)}>{t.half}</span> : null}
            </p>
            <p {...stylex.props(g.line)}>
              {new Intl.DateTimeFormat("en-AU", { ...(device ? {} : { timeZone: zone }), weekday: "long", day: "numeric", month: "long" }).format(now)}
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
            ) : (
              <p {...stylex.props(g.meta)}>{zoneLabel(now, device ?? zone)}</p>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
