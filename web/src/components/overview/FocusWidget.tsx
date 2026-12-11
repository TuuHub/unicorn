"use client";

import React, { useCallback, useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Pause, Play, RotateCcw } from "lucide-react";
import { Progress } from "@base-ui/react/progress";
import { formatIn } from "@/lib/date";
import { glance as g } from "@/styles/glance";
import { ui } from "@/styles/primitives";
import { colors, radii } from "@/styles/tokens.stylex";
import { widget as w } from "@/styles/widget";
import { atLeast, useFit } from "@/lib/widget-fit";
import { SettingChoice, SettingSep, SettingSwitch, WidgetSettings, usePrefs } from "./WidgetSettings";

// A study timer: a focus block, then a short break. It lives in this browser (localStorage), so
// it keeps running across reloads and other tabs see the same timer.

const KEY = "unicorn.focus.v1";
const LENGTHS = [25, 50] as const;
type Length = (typeof LENGTHS)[number];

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
    flexDirection: "column",
    justifyContent: "space-between",
    gap: 14,
  },
  top: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 12,
  },
  count: {
    fontSize: 34,
    lineHeight: "38px",
    letterSpacing: "-0.03em",
  },
  countM: {
    fontSize: 44,
    lineHeight: "48px",
    letterSpacing: "-0.045em",
  },
  countL: {
    fontSize: 56,
    lineHeight: "60px",
    letterSpacing: "-0.05em",
  },
  // The daily goal as one mark per block, filled as blocks finish.
  dots: {
    display: "flex",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 2,
    boxShadow: `inset 0 0 0 1px ${colors.border}`,
  },
  dotDone: {
    backgroundColor: colors.fg,
    boxShadow: "none",
  },
  track: {
    position: "relative",
    height: 6,
    borderRadius: 999,
    backgroundColor: colors.control,
    overflow: "hidden",
  },
  indicator: {
    width: "100%",
    height: "100%",
    borderRadius: 999,
    backgroundColor: colors.fg,
    transformOrigin: "left center",
    transitionProperty: "transform",
    transitionDuration: "950ms",
    transitionTimingFunction: "linear",
  },
  indicatorBreak: {
    backgroundColor: colors.muted,
  },
  foot: {
    display: "flex",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 8,
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: 4,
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

function blockMs(t: Timer, breakMin: number): number {
  return (t.phase === "focus" ? t.length : breakMin) * 60_000;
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

type FocusPrefs = { breakMin: number; autoBreak: boolean; goal: number };
const DEFAULTS: FocusPrefs = { breakMin: 5, autoBreak: false, goal: 0 };

/** A focus timer: 25 or 50 minutes, then a short break, counting the blocks finished today. */
export function FocusWidget({ zone, title }: { zone: string; title: string }) {
  const [prefs, setPrefs] = usePrefs("focus", DEFAULTS);
  const fit = useFit();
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
    let id: ReturnType<typeof setInterval> | null = null;
    const startTick = () => {
      if (id !== null || document.hidden) return;
      setNow(Date.now());
      id = setInterval(() => setNow(Date.now()), 1000);
    };
    const stopTick = () => {
      if (id !== null) {
        clearInterval(id);
        id = null;
      }
    };
    const onVis = () => {
      if (document.hidden) stopTick();
      else startTick();
    };
    startTick();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopTick();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [running]);

  // A block ran out: a focus block counts and turns into a break (started at once if the student
  // asked for that); a break ends the round.
  useEffect(() => {
    if (!timer?.endsAt || now < timer.endsAt) return;
    if (timer.phase === "focus") {
      notify("Focus block done. Take a break.");
      const endsAt = prefs.autoBreak ? timer.endsAt + prefs.breakMin * 60_000 : null;
      update({ ...timer, phase: "break", endsAt: endsAt && endsAt > now ? endsAt : null, left: null, done: timer.done + 1 });
    } else {
      notify("Break over.");
      update({ ...timer, phase: "focus", endsAt: null, left: null });
    }
  }, [now, timer, update, prefs.autoBreak, prefs.breakMin]);

  const t = timer ?? fresh();
  const total = blockMs(t, prefs.breakMin);
  const left = t.endsAt ? Math.max(0, t.endsAt - now) : (t.left ?? total);
  const idle = !t.endsAt && t.left === null;
  const fraction = Math.min(1, Math.max(0, 1 - left / total));

  const start = () => update({ ...t, endsAt: Date.now() + left, left: null });
  const pause = () => update({ ...t, endsAt: null, left });
  const reset = () => update({ ...t, phase: "focus", endsAt: null, left: null });

  let label = t.phase === "focus" ? "Ready to focus" : "Break";
  let line = t.phase === "focus" ? `Then a ${prefs.breakMin}-minute break` : "Stand up, look away from the screen";
  if (t.endsAt) {
    label = t.phase === "focus" ? "Focusing" : "On a break";
    line = `Until ${formatIn(new Date(t.endsAt).toISOString(), zone, { hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase()}`;
  } else if (!idle) {
    label = "Paused";
    line = `${Math.round(fraction * 100)}% through`;
  }
  // Nothing to count yet and no goal: the header says nothing rather than "none".
  const tally = prefs.goal ? `${t.done} of ${prefs.goal} today` : t.done ? `${t.done} done today` : null;
  const goalDots = prefs.goal > 0 && atLeast(fit, "m");

  return (
    <>
      <div {...stylex.props(w.head)}>
        <div {...stylex.props(w.titleRow)}>
          <h2 {...stylex.props(w.title)}>{title}</h2>
          {tally && !goalDots ? <span {...stylex.props(w.meta)}>{tally}</span> : null}
        </div>
        <div {...stylex.props(g.headTools)}>
          {idle && t.phase === "focus" ? (
            <div
              role="radiogroup"
              aria-label="Focus length"
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  e.preventDefault();
                  const next = t.length === LENGTHS[0] ? LENGTHS[1] : LENGTHS[0];
                  update({ ...t, length: next });
                }
              }}
              {...stylex.props(s.seg)}
            >
              {LENGTHS.map((n) => (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={t.length === n}
                  tabIndex={t.length === n ? 0 : -1}
                  onClick={() => update({ ...t, length: n })}
                  {...stylex.props(s.segBtn, t.length === n && s.segOn)}
                >
                  {n}m
                </button>
              ))}
            </div>
          ) : null}
          <WidgetSettings title="Focus options">
            <SettingChoice
              label="Break"
              value={prefs.breakMin}
              options={[5, 10, 15].map((n) => ({ value: n, label: `${n}m` }))}
              onChange={(breakMin) => setPrefs({ breakMin })}
            />
            <SettingSwitch label="Start breaks by themselves" checked={prefs.autoBreak} onChange={(autoBreak) => setPrefs({ autoBreak })} />
            <SettingSep />
            <SettingChoice
              label="Daily goal"
              value={prefs.goal}
              options={[0, 4, 6, 8].map((n) => ({ value: n, label: n ? String(n) : "Off" }))}
              onChange={(goal) => setPrefs({ goal })}
            />
          </WidgetSettings>
        </div>
      </div>
      <div {...stylex.props(w.body, g.body)}>
        <div {...stylex.props(s.wrap)}>
          <div {...stylex.props(g.readout)}>
            <p {...stylex.props(g.line)} style={{ fontWeight: 500 }}>
              {label}
            </p>
            <div {...stylex.props(s.top)}>
              <span role="timer" aria-label={`${clock(left)} left`} {...stylex.props(g.big, s.count, fit === "m" && s.countM, fit === "l" && s.countL)}>
                {clock(left)}
              </span>
              <div {...stylex.props(s.actions)}>
                {!idle || t.phase === "break" ? (
                  <button
                    type="button"
                    onClick={reset}
                    aria-label={t.phase === "break" ? "Skip the break" : "Reset"}
                    title={t.phase === "break" ? "Skip the break" : "Reset"}
                    {...stylex.props(g.iconBtn)}
                  >
                    <RotateCcw size={14} strokeWidth={1.8} />
                  </button>
                ) : null}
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
              </div>
            </div>
          </div>
          <div>
            <Progress.Root value={Math.round(fraction * 1000)} max={1000} aria-label={t.phase === "focus" ? "Focus block" : "Break"}>
              <Progress.Track {...stylex.props(s.track)}>
                <div
                  {...stylex.props(s.indicator, t.phase === "break" && s.indicatorBreak)}
                  style={{ transform: `scaleX(${fraction})` }}
                />
              </Progress.Track>
            </Progress.Root>
            <div {...stylex.props(s.foot)}>
              <span {...stylex.props(g.meta)}>{line}</span>
              {goalDots ? (
                <span {...stylex.props(s.dots)} role="img" aria-label={tally ?? ""} title={tally ?? ""}>
                  {Array.from({ length: Math.max(prefs.goal, t.done) }, (_, i) => (
                    <span key={i} {...stylex.props(s.dot, i < t.done && s.dotDone)} />
                  ))}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
