import * as stylex from "@stylexjs/stylex";

const DARK = "@media (prefers-color-scheme: dark)";

export const colors = stylex.defineVars({
  bg: { default: "#f2f2f5", [DARK]: "#08080b" },
  rail: { default: "#ededf1", [DARK]: "#0b0b0f" },
  surface: { default: "#ffffff", [DARK]: "#121217" },
  surface2: { default: "#f6f6f8", [DARK]: "#18181f" },
  surface3: { default: "#ececf0", [DARK]: "#202028" },
  control: { default: "#ebebef", [DARK]: "#22222b" },
  controlHover: { default: "#e0e0e7", [DARK]: "#2c2c37" },
  fg: { default: "#17161c", [DARK]: "#f4f3f7" },
  fg2: { default: "#3c3b44", [DARK]: "#d3d2db" },
  muted: { default: "#6b6a75", [DARK]: "#9a99a6" },
  faint: { default: "#a3a2ad", [DARK]: "#686776" },
  border: { default: "#e3e2e8", [DARK]: "#23222b" },
  separator: { default: "#e8e7ed", [DARK]: "#1e1e26" },
  accent: { default: "#17161c", [DARK]: "#f4f3f7" },
  accentFg: { default: "#ffffff", [DARK]: "#121217" },
  accentHover: { default: "#2c2b35", [DARK]: "#dcdbe4" },
  opal: { default: "#14a3a8", [DARK]: "#46d1d3" },
  opalSoft: { default: "#dcf3f3", [DARK]: "#10302f" },
  opalText: { default: "#0a7175", [DARK]: "#6fe0e1" },
  success: { default: "#3aa76a", [DARK]: "#4cc38a" },
  successSoft: { default: "#e1f3e8", [DARK]: "#13291c" },
  successText: { default: "#2a7048", [DARK]: "#6fd39a" },
  warning: { default: "#e8a23a", [DARK]: "#f0b44c" },
  warningSoft: { default: "#fbefd9", [DARK]: "#2e2312" },
  warningText: { default: "#94590a", [DARK]: "#f5b961" },
  danger: { default: "#e5484d", [DARK]: "#f2555a" },
  dangerSoft: { default: "#fce5e5", [DARK]: "#33161a" },
  dangerText: { default: "#c4262c", [DARK]: "#ff7a7e" },
  shadowCard: { default: "0 0 0 1px #e3e2e8", [DARK]: "0 0 0 1px #23222b" },
  shadowFloat: {
    default: "0 0 0 1px #e3e2e8, 0 14px 32px -12px rgba(23,22,28,0.18)",
    [DARK]: "0 0 0 1px #2a2934, 0 18px 42px rgba(0,0,0,0.62)",
  },
  backdrop: { default: "rgba(8,8,11,0.28)", [DARK]: "rgba(0,0,0,0.58)" },
  glassBar: { default: "rgba(255,255,255,0.82)", [DARK]: "rgba(18,18,23,0.82)" },
  segActive: { default: "#ffffff", [DARK]: "#34343f" },
});

export const radii = stylex.defineVars({
  sm: "6px",
  md: "10px",
  lg: "12px",
  xl: "16px",
  pill: "999px",
});

export const fonts = stylex.defineVars({
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", Arial, sans-serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
});
