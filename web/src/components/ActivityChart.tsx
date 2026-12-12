"use client";

import React, { useMemo, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { colors, radii, text } from "@/styles/tokens.stylex";

const barGrow = stylex.keyframes({
  from: { transform: "scaleY(0)" },
  to: { transform: "scaleY(1)" },
});

const s = stylex.create({
  chart: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    gap: 8,
    minHeight: 148,
    position: "relative",
  },
  compact: {
    minHeight: 118,
  },
  yAxis: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "space-between",
    fontSize: text.caption,
    color: colors.muted,
    textAlign: "right",
    paddingBottom: 22,
    fontVariantNumeric: "tabular-nums",
  },
  plot: {
    position: "relative",
    minWidth: 0,
  },
  grid: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 22,
    display: "flex",
    flexDirection: "column",
    justifyContent: "space-between",
    pointerEvents: "none",
  },
  gridLine: {
    height: 1,
    backgroundColor: colors.separator,
  },
  bars: {
    position: "absolute",
    inset: 0,
    display: "grid",
    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
  },
  col: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    minWidth: 0,
    position: "relative",
    borderRadius: radii.sm,
    outlineOffset: 1,
  },
  stack: {
    flex: 1,
    width: "min(22px, 58%)",
    display: "flex",
    flexDirection: "column",
    justifyContent: "flex-end",
    marginBottom: 6,
    transformOrigin: "bottom",
    animationName: barGrow,
    animationDuration: "300ms",
    animationTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
    animationFillMode: "both",
  },
  barOk: {
    width: "100%",
    backgroundColor: colors.faint,
    borderTopLeftRadius: 5,
    borderTopRightRadius: 5,
    transitionProperty: "background-color",
    transitionDuration: "140ms",
  },
  barOkActive: {
    backgroundColor: colors.fg,
  },
  barErr: {
    width: "100%",
    backgroundColor: colors.danger,
    borderTopLeftRadius: 5,
    borderTopRightRadius: 5,
  },
  label: {
    height: 16,
    fontSize: text.caption,
    color: colors.muted,
  },
  labelToday: {
    color: colors.fg,
    fontWeight: 600,
  },
  tip: {
    position: "absolute",
    top: -28,
    paddingTop: 3,
    paddingBottom: 3,
    paddingLeft: 7,
    paddingRight: 7,
    borderRadius: radii.sm,
    backgroundColor: colors.fg,
    color: colors.surface,
    fontSize: text.caption,
    fontWeight: 500,
    whiteSpace: "nowrap",
    pointerEvents: "none",
    zIndex: 10,
    fontVariantNumeric: "tabular-nums",
  },
});

const SHORT_FMT = new Intl.DateTimeFormat("en-AU", { weekday: "short", timeZone: "UTC" });

function niceStep(peak: number): number {
  const raw = peak / 4;
  const power = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  const unit = raw / power;
  return Math.max(1, (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power);
}

export const ActivityChart = React.memo(function ActivityChart({
  days,
  compact = false,
}: {
  days: Array<{ day: string; calls: number; errors: number }>;
  compact?: boolean;
}) {
  const [active, setActive] = useState<number | null>(null);

  const computed = useMemo(() => {
    let peak = 1;
    let totalCalls = 0;
    let totalErrors = 0;
    const rows = days.map((d) => {
      if (d.calls > peak) peak = d.calls;
      totalCalls += d.calls;
      totalErrors += d.errors;
      return {
        ...d,
        ok: Math.max(0, d.calls - d.errors),
        label: SHORT_FMT.format(new Date(`${d.day}T12:00:00Z`)),
      };
    });
    const step = niceStep(peak);
    const top = Math.max(step * 4, step * Math.ceil(peak / step));
    const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => top - i * step);
    const summary = `Agent calls last ${days.length} days: ${totalCalls} total${totalErrors ? `, ${totalErrors} failed` : ""}`;
    return { rows, top, ticks, summary };
  }, [days]);

  return (
    <div {...stylex.props(s.chart, compact && s.compact)} role="img" aria-label={computed.summary}>
      <div {...stylex.props(s.yAxis)} aria-hidden="true">
        {computed.ticks.map((t) => (
          <span key={t}>{t}</span>
        ))}
      </div>
      <div {...stylex.props(s.plot)}>
        <div {...stylex.props(s.grid)} aria-hidden="true">
          {computed.ticks.map((t) => (
            <div key={t} {...stylex.props(s.gridLine)} />
          ))}
        </div>
        <div {...stylex.props(s.bars)}>
          {computed.rows.map((day, idx) => {
            const isToday = idx === computed.rows.length - 1;
            const isActive = active === idx;
            return (
              <div
                key={day.day}
                tabIndex={0}
                aria-label={`${day.label}: ${day.calls} call${day.calls === 1 ? "" : "s"}${day.errors ? `, ${day.errors} failed` : ""}`}
                onMouseEnter={() => setActive(idx)}
                onMouseLeave={() => setActive(null)}
                onFocus={() => setActive(idx)}
                onBlur={() => setActive(null)}
                {...stylex.props(s.col)}
              >
                {isActive ? (
                  <div {...stylex.props(s.tip)} aria-hidden="true">
                    {day.calls} call{day.calls === 1 ? "" : "s"}
                    {day.errors ? ` · ${day.errors} err` : ""}
                  </div>
                ) : null}
                <div
                  {...stylex.props(s.stack)}
                  style={{ animationDelay: `${idx * 25}ms` }}
                  aria-hidden="true"
                >
                  {day.errors > 0 ? <span {...stylex.props(s.barErr)} style={{ height: `${(day.errors / computed.top) * 100}%` }} /> : null}
                  {day.ok > 0 ? (
                    <span
                      {...stylex.props(s.barOk, (isToday || isActive) && s.barOkActive)}
                      style={{ height: `${(day.ok / computed.top) * 100}%` }}
                    />
                  ) : null}
                </div>
                <span {...stylex.props(s.label, isToday && s.labelToday)} aria-hidden="true">
                  {day.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
});
