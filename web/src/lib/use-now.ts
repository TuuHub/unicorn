"use client";

import { useEffect, useState } from "react";

/**
 * The current time, ticking every `step` ms on the boundary (a minute by default). A laptop
 * waking from sleep has a stale time until the next tick, so it catches up when the tab shows.
 */
export function useNow(step = 60_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const d = new Date();
      setNow(d);
      timer = setTimeout(tick, step - (d.getTime() % step) + 20);
    };
    tick();
    const wake = () => document.visibilityState === "visible" && setNow(new Date());
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [step]);
  return now;
}
