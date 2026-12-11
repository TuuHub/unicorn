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

/** Measures `children`'s box and tells the widget inside which tier it is in. */
export function WidgetFit({ initial, children }: { initial: Fit; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [fit, setFit] = useState<Fit>(initial);
  useLayoutEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    // offsetWidth, not getBoundingClientRect: while a resized widget animates into place its
    // box is scaled back to the old size, and the observer does not fire again when that ends.
    const measure = () => setFit(fitFor((el as HTMLElement).offsetWidth));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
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

/** True when the widget has at least `min` room. */
export function atLeast(fit: Fit, min: Fit): boolean {
  const order: Fit[] = ["xs", "s", "m", "l"];
  return order.indexOf(fit) >= order.indexOf(min);
}

/** For a widget rendered inline by its page: hands it the tier it is in. */
export function FitSwitch({ children }: { children: (fit: Fit) => React.ReactNode }) {
  return <>{children(useFit())}</>;
}
