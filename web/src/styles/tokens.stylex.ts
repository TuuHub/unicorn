import * as stylex from "@stylexjs/stylex";

const DARK = "@media (prefers-color-scheme: dark)";

/**
 * Linear-grade neutral-cool design system — zero yellow/cream, crisp architectural contrast.
 */
export const colors = stylex.defineVars({
  bg: { default: "#f9fafb", [DARK]: "#0f1013" },
  rail: { default: "#f3f4f6", [DARK]: "#0a0b0e" },
  surface: { default: "#ffffff", [DARK]: "#14161b" },
  surface2: { default: "#f4f5f7", [DARK]: "#1a1c23" },
  surface3: { default: "#ecedf0", [DARK]: "#22252e" },
  control: { default: "#ebedf0", [DARK]: "#1d2028" },
  controlHover: { default: "#e1e4e8", [DARK]: "#262934" },

  // Crisp cool-slate ink hierarchy
  fg: { default: "#111318", [DARK]: "#f2f3f5" },
  fg2: { default: "#3e434d", [DARK]: "#c2c5ce" },
  muted: { default: "#6b7280", [DARK]: "#858a96" },
  faint: { default: "#9ca3af", [DARK]: "#555a66" },

  // Razor-crisp borders & hairlines
  border: { default: "#e4e6eb", [DARK]: "#22252e" },
  separator: { default: "#eef0f3", [DARK]: "#1b1e25" },

  // Primary ink action & subtle Linear indigo focus/selection accent
  accent: { default: "#111318", [DARK]: "#f2f3f5" },
  accentFg: { default: "#ffffff", [DARK]: "#0f1013" },
  accentHover: { default: "#272b35", [DARK]: "#dfe1e6" },
  brand: { default: "#5e6ad2", [DARK]: "#717ce1" },
  brandSoft: { default: "rgba(94,106,210,0.09)", [DARK]: "rgba(113,124,225,0.14)" },

  // Restrained semantic signal tones (zero muddy yellow)
  opal: { default: "#0891b2", [DARK]: "#38bdf8" },
  opalSoft: { default: "rgba(8,145,178,0.09)", [DARK]: "rgba(56,189,248,0.12)" },
  opalText: { default: "#0e7490", [DARK]: "#7dd3fc" },

  success: { default: "#16a34a", [DARK]: "#4ade80" },
  successSoft: { default: "rgba(22,163,74,0.09)", [DARK]: "rgba(74,222,128,0.12)" },
  successText: { default: "#15803d", [DARK]: "#86efac" },

  warning: { default: "#ea580c", [DARK]: "#fb923c" },
  warningSoft: { default: "rgba(234,88,12,0.09)", [DARK]: "rgba(251,146,60,0.12)" },
  warningText: { default: "#c2410c", [DARK]: "#fdba74" },

  danger: { default: "#dc2626", [DARK]: "#f87171" },
  dangerSoft: { default: "rgba(220,38,38,0.08)", [DARK]: "rgba(248,113,113,0.12)" },
  dangerText: { default: "#b91c1c", [DARK]: "#fca5a5" },

  shadowCard: {
    default: "0 1px 2px rgba(17,19,24,0.03), 0 0 0 1px #e4e6eb",
    [DARK]: "0 1px 2px rgba(0,0,0,0.28), 0 0 0 1px #22252e",
  },
  shadowFloat: {
    default: "0 0 0 1px rgba(17,19,24,0.08), 0 14px 36px -10px rgba(17,19,24,0.14)",
    [DARK]: "0 0 0 1px #2b2f3b, 0 22px 52px rgba(0,0,0,0.72)",
  },
  backdrop: { default: "rgba(17,19,24,0.22)", [DARK]: "rgba(0,0,0,0.64)" },
  glassBar: { default: "rgba(249,250,251,0.88)", [DARK]: "rgba(15,16,19,0.88)" },
  segActive: { default: "#ffffff", [DARK]: "#252834" },
});

export const radii = stylex.defineVars({
  xs: "4px",
  sm: "6px",
  md: "8px",
  lg: "10px",
  xl: "12px",
  pill: "999px",
});

export const fonts = stylex.defineVars({
  sans: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
});
