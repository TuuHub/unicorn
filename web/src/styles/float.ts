import * as stylex from "@stylexjs/stylex";

// How everything that floats (menus, selects, popovers) enters and leaves, so they all move alike.
// It grows from its trigger (Base UI sets --transform-origin there) and fades; it leaves faster
// than it came, since the student has already chosen. Under prefers-reduced-motion globals.css
// cuts the duration, so it simply appears.
export const float = stylex.create({
  motion: {
    transformOrigin: "var(--transform-origin)",
    transitionProperty: "opacity, transform",
    transitionDuration: "160ms",
    transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
  },
  starting: {
    opacity: 0,
    transform: "scale(0.97)",
  },
  ending: {
    opacity: 0,
    transform: "scale(0.98)",
    transitionDuration: "100ms",
  },
});

type Status = "starting" | "ending" | "idle" | undefined;

/** The motion styles for a Base UI popup's `transitionStatus`. */
export function floatMotion(status: Status) {
  return [float.motion, status === "starting" && float.starting, status === "ending" && float.ending] as const;
}
