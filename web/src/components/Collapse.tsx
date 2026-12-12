"use client";

import React, { useRef } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { EASE_OUT } from "@/lib/motion";

// A disclosure body that opens and closes by height instead of appearing at once, so what sits below
// glides to its new place rather than jumping. The fade starts a beat after the height, so text is
// never squeezed while the space opens. Reduced motion makes this an instant swap under
// prefers-reduced-motion.
const OPEN = {
  height: { duration: 0.2, ease: EASE_OUT },
  opacity: { duration: 0.16, ease: EASE_OUT, delay: 0.03 },
};
const CLOSE = {
  height: { duration: 0.16, ease: EASE_OUT },
  opacity: { duration: 0.1, ease: EASE_OUT },
};

export function Collapse({ open, children, id }: { open: boolean; children: React.ReactNode; id?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  if (reduced) return open ? <div id={id}>{children}</div> : null;
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          ref={ref}
          id={id}
          key="collapse"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1, transition: OPEN }}
          exit={{ height: 0, opacity: 0, transition: CLOSE }}
          // Clip only while the height moves; an open body must not cut off focus rings or shadows.
          style={{ overflow: "hidden" }}
          onAnimationStart={() => ref.current?.style.setProperty("overflow", "hidden")}
          onAnimationComplete={() => {
            if (open) ref.current?.style.setProperty("overflow", "visible");
          }}
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
