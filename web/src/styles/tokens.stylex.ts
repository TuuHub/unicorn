import * as stylex from "@stylexjs/stylex";

const DARK = "@media (prefers-color-scheme: dark)";

/**
 * unicorn's palette, shared with the landing page and the Tailwind tokens in globals.css:
 * ink on warm paper, one neutral ramp, semantic colours only where they carry meaning.
 */
export const colors = stylex.defineVars({
  bg: { default: "#f6f5f1", [DARK]: "#0d0d0c" },
  rail: { default: "#efeee9", [DARK]: "#0a0a09" },
  surface: { default: "#fdfcfa", [DARK]: "#141413" },
  surface2: { default: "#f1f0eb", [DARK]: "#1a1a18" },
  surface3: { default: "#e8e7e0", [DARK]: "#242422" },
  control: { default: "#ebeae4", [DARK]: "#1f1f1d" },
  controlHover: { default: "#e2e1da", [DARK]: "#292927" },
  fg: { default: "#161614", [DARK]: "#f3f2ed" },
  fg2: { default: "#3d3c38", [DARK]: "#c9c7be" },
  muted: { default: "#6b6963", [DARK]: "#9b998f" },
  faint: { default: "#a3a198", [DARK]: "#5c5b55" },
  border: { default: "#e2e0d8", [DARK]: "#262624" },
  separator: { default: "#ebe9e2", [DARK]: "#1d1d1b" },
  accent: { default: "#161614", [DARK]: "#f3f2ed" },
  accentFg: { default: "#f6f5f1", [DARK]: "#121211" },
  accentHover: { default: "#2c2c29", [DARK]: "#dcdbd4" },
  brand: { default: "#5b5bd6", [DARK]: "#8b8bf0" },
  brandSoft: { default: "rgba(91,91,214,0.09)", [DARK]: "rgba(139,139,240,0.14)" },
  opal: { default: "#2f7fc1", [DARK]: "#4baeed" },
  opalSoft: { default: "rgba(47,127,193,0.09)", [DARK]: "rgba(75,174,237,0.12)" },
  opalText: { default: "#1f6aa8", [DARK]: "#7cc4f2" },
  success: { default: "#2f8a50", [DARK]: "#4fbf72" },
  successSoft: { default: "rgba(47,138,80,0.09)", [DARK]: "rgba(79,191,114,0.12)" },
  successText: { default: "#287d46", [DARK]: "#7ad497" },
  warning: { default: "#c27a12", [DARK]: "#e8a33d" },
  warningSoft: { default: "rgba(194,122,18,0.10)", [DARK]: "rgba(232,163,61,0.12)" },
  warningText: { default: "#9a5c06", [DARK]: "#f0bd6b" },
  danger: { default: "#c4323b", [DARK]: "#e5484d" },
  dangerSoft: { default: "rgba(196,50,59,0.08)", [DARK]: "rgba(229,72,77,0.12)" },
  dangerText: { default: "#b4232b", [DARK]: "#f2797e" },
  shadowCard: { default: "0 1px 2px rgba(22,22,20,0.04), 0 0 0 1px #e2e0d8", [DARK]: "0 1px 2px rgba(0,0,0,0.3), 0 0 0 1px #262624" },
  shadowFloat: { default: "0 0 0 1px rgba(22,22,20,0.08), 0 16px 40px -12px rgba(22,22,20,0.18)", [DARK]: "0 0 0 1px #2e2e2b, 0 22px 52px rgba(0,0,0,0.7)" },
  backdrop: { default: "rgba(22,22,20,0.24)", [DARK]: "rgba(0,0,0,0.6)" },
  glassBar: { default: "rgba(246,245,241,0.86)", [DARK]: "rgba(13,13,12,0.86)" },
  segActive: { default: "#ffffff", [DARK]: "#2a2a27" },
});

export const radii = stylex.defineVars({
  xs: "4px",
  sm: "6px",
  md: "8px",
  lg: "10px",
  xl: "14px",
  pill: "999px",
});

export const fonts = stylex.defineVars({
  sans: 'var(--font-geist-sans), -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  mono: 'var(--font-paper-mono), ui-monospace, SFMono-Regular, Menlo, monospace',
});
