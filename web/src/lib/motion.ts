// Shared Linear-grade spring & easing presets adhering strictly to DESIGN.md in unicorn-internal (<300ms).

export const EASE_OUT = [0.23, 1, 0.32, 1] as const;

export const SPRING_SNAPPY = {
  type: "spring" as const,
  stiffness: 520,
  damping: 36,
  mass: 0.75,
};

export const SPRING_GENTLE = {
  type: "spring" as const,
  stiffness: 380,
  damping: 32,
  mass: 0.85,
};

export const SPRING_CHECK = {
  type: "spring" as const,
  stiffness: 620,
  damping: 26,
  mass: 0.65,
};

export const TRANSITION_VIEW = {
  duration: 0.14,
  ease: EASE_OUT,
};
