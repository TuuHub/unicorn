"use client";

import React, { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { motion } from "motion/react";
import { EASE_OUT } from "@/lib/motion";
import { colors, radii, text } from "@/styles/tokens.stylex";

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
  },
  stack: {
    flex: 1,
    width: "min(22px, 58%)",
    display: "flex",
    flexDirection: "column",
    justifyContent: "flex-end",
    marginBottom: 6,
    transformOrigin: "bottom",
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

export function ActivityChart({
  days,
  compact = false,
}: {
  days: Array<{ day: string; calls: number; errors: number }>;
  compact?: boolean;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const peak = Math.max(...days.map((d) => d.calls), 1);
  const step = niceStep(peak);
  const top = Math.max(step * 4, step * Math.ceil(peak / step));
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => top - i * step);

  return (
    <div {...stylex.props(s.chart, compact && s.compact)} role="img" aria-label="Agent calls last 7 days">
      <div {...stylex.props(s.yAxis)}>
        {ticks.map((t) => (
          <span key={t}>{t}</span>
        ))}
      </div>
      <div {...stylex.props(s.plot)}>
        <div {...stylex.props(s.grid)}>
          {ticks.map((t) => (
            <div key={t} {...stylex.props(s.gridLine)} />
          ))}
        </div>
        <div {...stylex.props(s.bars)}>
          {days.map((day, idx) => {
            const isToday = idx === days.length - 1;
            const ok = Math.max(0, day.calls - day.errors);
            const label = SHORT_FMT.format(new Date(`${day.day}T12:00:00Z`));
            return (
              <div
                key={day.day}
                onMouseEnter={() => setHovered(idx)}
                onMouseLeave={() => setHovered(null)}
                {...stylex.props(s.col)}
              >
                {hovered === idx ? (
                  <div {...stylex.props(s.tip)}>
                    {day.calls} call{day.calls === 1 ? "" : "s"}
                    {day.errors ? ` · ${day.errors} err` : ""}
                  </div>
                ) : null}
                <motion.div
                  initial={{ scaleY: 0 }}
                  animate={{ scaleY: 1 }}
                  transition={{ duration: 0.34, delay: idx * 0.03, ease: EASE_OUT }}
                  {...stylex.props(s.stack)}
                >
                  {day.errors > 0 ? <span {...stylex.props(s.barErr)} style={{ height: `${(day.errors / top) * 100}%` }} /> : null}
                  {ok > 0 ? (
                    <span
                      {...stylex.props(s.barOk, (isToday || hovered === idx) && s.barOkActive)}
                      style={{ height: `${(ok / top) * 100}%` }}
                    />
                  ) : null}
                </motion.div>
                <span {...stylex.props(s.label, isToday && s.labelToday)}>{label}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
