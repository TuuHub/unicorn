"use client";

import React, { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import type { WidgetSize } from "@/types";

// How much room a widget has, read off its real width rather than the size it was given: on a
// tablet or phone every widget is one column wide whatever its size, and a Compact widget there
// has as much room as a Full one. Widgets lay themselves out for the tier they get.
//   xs  under 400px   one idea, stacked
//   s   under 560px   the same, with a little more beside it
//   m   under 860px   two columns
//   l   860px and up  a different view that uses the width (a week, a timeline)

export type Fit = WidgetSize;

const FitContext = createContext<Fit>("s");

export function fitFor(width: number): Fit {
  if (width < 400) return "xs";
  if (width < 560) return "s";
  if (width < 860) return "m";
  return "l";
}

// Single shared ResizeObserver across all widgets on Overview (replaces 15 observers + sync offsetWidth reads).
const OBSERVERS = new WeakMap<Element, (width: number) => void>();
let sharedObserver: ResizeObserver | null = null;

function getSharedObserver(): ResizeObserver | null {
  if (typeof ResizeObserver === "undefined") return null;
  if (!sharedObserver) {
    sharedObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const cb = OBSERVERS.get(entry.target);
        if (!cb) continue;
        // borderBoxSize / contentRect gives layout width unaffected by CSS transform scales.
        const box = Array.isArray(entry.borderBoxSize) ? entry.borderBoxSize[0] : entry.borderBoxSize;
        const width = box?.inlineSize ?? entry.contentRect.width;
        if (width > 0) cb(width);
      }
    });
  }
  return sharedObserver;
}

/** Measures `children`'s box and tells the widget inside which tier it is in. */
export function WidgetFit({ initial, children }: { initial: Fit; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [fit, setFit] = useState<Fit>(initial);
  useLayoutEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const ro = getSharedObserver();
    const update = (width: number) => {
      const next = fitFor(width);
      setFit((prev) => (prev === next ? prev : next));
    };
    if (ro) {
      OBSERVERS.set(el, update);
      ro.observe(el);
      return () => {
        OBSERVERS.delete(el);
        ro.unobserve(el);
      };
    }
    update((el as HTMLElement).offsetWidth);
    return undefined;
  }, []);
  return (
    <FitContext.Provider value={fit}>
      <div ref={ref} style={{ display: "contents" }} data-fit={fit}>
        {children}
      </div>
    </FitContext.Provider>
  );
}

export function useFit(): Fit {
  return useContext(FitContext);
}

const ORDER: Record<Fit, number> = { xs: 0, s: 1, m: 2, l: 3 };

/** True when the widget has at least `min` room. */
export function atLeast(fit: Fit, min: Fit): boolean {
  return ORDER[fit] >= ORDER[min];
}

/** For a widget rendered inline by its page: hands it the tier it is in. */
export function FitSwitch({ children }: { children: (fit: Fit) => React.ReactNode }) {
  return <>{children(useFit())}</>;
}
