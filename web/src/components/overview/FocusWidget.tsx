"use client";

import React, { useCallback, useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Pause, Play, RotateCcw } from "lucide-react";
import { formatIn } from "@/lib/date";
import { glance as g } from "@/styles/glance";
import { ui } from "@/styles/primitives";
import { colors, radii } from "@/styles/tokens.stylex";
import { widget as w } from "@/styles/widget";

// A study timer: a focus block, then a short break. It lives in this browser (localStorage), so
// it keeps running across reloads and other tabs see the same timer.

const KEY = "unicorn.focus.v1";
const LENGTHS = [25, 50] as const;
type Length = (typeof LENGTHS)[number];
const BREAK: Record<Length, number> = { 25: 5, 50: 10 };

interface Timer {
  length: Length;
  phase: "focus" | "break";
  /** When the running block ends (ms); null while paused or idle. */
  endsAt: number | null;
  /** Time left while paused (ms); null when idle. */
  left: number | null;
  /** Focus blocks finished on `day`. */
  done: number;
  day: string;
}

const s = stylex.create({
  wrap: {
    flex: 1,
    display: "flex",
    alignItems: "center",
    gap: 18,
  },
  ring: {
    position: "relative",
    flexShrink: 0,
    width: 92,
    height: 92,
  },
  svg: {
    display: "block",
    transform: "rotate(-90deg)",
  },
  track: {
    color: colors.control,
  },
  arc: {
    color: colors.fg,
    transitionProperty: "stroke-dashoffset",
    transitionDuration: "1s",
    transitionTimingFunction: "linear",
  },
  arcBreak: {
    color: colors.muted,
  },
  center: {
    position: "absolute",
    inset: 0,
    display: "grid",
    placeItems: "center",
    fontSize: 20,
    fontWeight: 600,
    letterSpacing: "-0.03em",
    fontVariantNumeric: "tabular-nums",
    color: colors.fg,
  },
  side: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    minWidth: 0,
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: 6,
  },
  play: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
  },
  seg: {
    display: "inline-flex",
    padding: 2,
    gap: 2,
    borderRadius: radii.sm,
    backgroundColor: colors.control,
  },
  segBtn: {
    height: 22,
    paddingLeft: 8,
    paddingRight: 8,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: "transparent",
    color: { default: colors.muted, ":hover": colors.fg },
    fontSize: 12,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
  },
  segOn: {
    backgroundColor: colors.segActive,
    color: colors.fg,
    boxShadow: "0 1px 2px rgba(0,0,0,0.08)",
  },
});

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function fresh(length: Length = 25): Timer {
  return { length, phase: "focus", endsAt: null, left: null, done: 0, day: today() };
}

function read(): Timer {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Timer> | null;
    if (!raw || !LENGTHS.includes(raw.length as Length)) return fresh();
    const t: Timer = {
      length: raw.length as Length,
      phase: raw.phase === "break" ? "break" : "focus",
      endsAt: typeof raw.endsAt === "number" ? raw.endsAt : null,
      left: typeof raw.left === "number" ? raw.left : null,
      done: typeof raw.done === "number" ? raw.done : 0,
      day: typeof raw.day === "string" ? raw.day : today(),
    };
    return t.day === today() ? t : { ...t, done: 0, day: today() };
  } catch {
    return fresh();
  }
}

function write(t: Timer) {
  try {
    localStorage.setItem(KEY, JSON.stringify(t));
  } catch {
    // Private mode: the timer still runs in this tab.
  }
}

function blockMs(t: Timer): number {
  return (t.phase === "focus" ? t.length : BREAK[t.length]) * 60_000;
}

function clock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function notify(text: string) {
  try {
    if (typeof Notification !== "undefined" && Notification.permission === "granted" && document.visibilityState !== "visible") {
      new Notification("Unicorn", { body: text, tag: "unicorn-focus" });
    }
  } catch {
    // Some browsers only notify from a service worker; the widget still shows it.
  }
}

/** A focus timer: 25 or 50 minutes, then a short break, counting the blocks finished today. */
export function FocusWidget({ zone, title }: { zone: string; title: string }) {
  const [timer, setTimer] = useState<Timer | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setTimer(read());
    const sync = (e: StorageEvent) => e.key === KEY && setTimer(read());
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  const update = useCallback((next: Timer) => {
    write(next);
    setTimer(next);
  }, []);

  const running = Boolean(timer?.endsAt);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    setNow(Date.now());
    return () => clearInterval(id);
  }, [running]);

  // A block ran out: a focus block counts and turns into a break; a break ends the round.
  useEffect(() => {
    if (!timer?.endsAt || now < timer.endsAt) return;
    if (timer.phase === "focus") {
      notify("Focus block done. Take a break.");
      update({ ...timer, phase: "break", endsAt: null, left: null, done: timer.done + 1 });
    } else {
      notify("Break over.");
      update({ ...timer, phase: "focus", endsAt: null, left: null });
    }
  }, [now, timer, update]);

  const t = timer ?? fresh();
  const total = blockMs(t);
  const left = t.endsAt ? Math.max(0, t.endsAt - now) : (t.left ?? total);
  const idle = !t.endsAt && t.left === null;
  const fraction = Math.min(1, Math.max(0, 1 - left / total));
  const R = 42;
  const C = 2 * Math.PI * R;

  const start = () => update({ ...t, endsAt: Date.now() + left, left: null });
  const pause = () => update({ ...t, endsAt: null, left });
  const reset = () => update({ ...t, phase: "focus", endsAt: null, left: null });

  let label = t.phase === "focus" ? "Ready to focus" : "Break";
  let line = t.phase === "focus" ? `${t.length} minutes, then a ${BREAK[t.length]}-minute break` : `${BREAK[t.length]} minutes to stretch and look away`;
  if (t.endsAt) {
    label = t.phase === "focus" ? "Focusing" : "On a break";
    line = `Until ${formatIn(new Date(t.endsAt).toISOString(), zone, { hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase()}`;
  } else if (!idle) {
    label = "Paused";
    line = `${clock(left)} left`;
  }

  return (
    <>
      <div {...stylex.props(w.head)}>
        <div {...stylex.props(w.titleRow)}>
          <h2 {...stylex.props(w.title)}>{title}</h2>
          <span {...stylex.props(w.meta)}>{t.done ? `${t.done} done today` : "None yet today"}</span>
        </div>
        {idle && t.phase === "focus" ? (
          <div role="radiogroup" aria-label="Focus length" {...stylex.props(s.seg)}>
            {LENGTHS.map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={t.length === n}
                onClick={() => update({ ...t, length: n })}
                {...stylex.props(s.segBtn, t.length === n && s.segOn)}
              >
                {n}m
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div {...stylex.props(w.body, g.body)}>
        <div {...stylex.props(s.wrap)}>
          <div {...stylex.props(s.ring)}>
            <svg width="92" height="92" viewBox="0 0 100 100" aria-hidden="true" {...stylex.props(s.svg)}>
              <circle cx="50" cy="50" r={R} fill="none" stroke="currentColor" strokeWidth="6" {...stylex.props(s.track)} />
              <circle
                cx="50"
                cy="50"
                r={R}
                fill="none"
                stroke="currentColor"
                strokeWidth="6"
                strokeLinecap="round"
                strokeDasharray={C}
                strokeDashoffset={C * (1 - fraction)}
                {...stylex.props(s.arc, t.phase === "break" && s.arcBreak)}
              />
            </svg>
            <span {...stylex.props(s.center)} role="timer" aria-label={`${clock(left)} left`}>
              {clock(left)}
            </span>
          </div>
          <div {...stylex.props(s.side)}>
            <div {...stylex.props(g.readout)}>
              <p {...stylex.props(g.line)} style={{ fontWeight: 500, color: "inherit" }}>
                {label}
              </p>
              <p {...stylex.props(g.meta)}>{line}</p>
            </div>
            <div {...stylex.props(s.actions)}>
              {t.endsAt ? (
                <button type="button" onClick={pause} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm, s.play)}>
                  <Pause size={13} strokeWidth={2} />
                  Pause
                </button>
              ) : (
                <button type="button" onClick={start} {...stylex.props(ui.btn, ui.btnSm, s.play)}>
                  <Play size={13} strokeWidth={2} />
                  {idle ? (t.phase === "focus" ? "Start" : "Start break") : "Resume"}
                </button>
              )}
              {!idle || t.phase === "break" ? (
                <button type="button" onClick={reset} aria-label={t.phase === "break" ? "Skip the break" : "Reset"} title={t.phase === "break" ? "Skip the break" : "Reset"} {...stylex.props(g.iconBtn)}>
                  <RotateCcw size={14} strokeWidth={1.8} />
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
