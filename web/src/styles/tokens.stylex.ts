import * as stylex from "@stylexjs/stylex";

const DARK = "@media (prefers-color-scheme: dark)";

/**
 * Glass over aurora. The page is a cool neutral base with a soft, fixed wash of the brand's
 * iridescent hues (`aurora`). Everything the student reads sits on a translucent material:
 * `rail` (sidebar), `sheet` (a page's content), `pane` (an Overview widget) and `float`
 * (menus, dialogs, toasts). Neutrals inside a material are ink at low alpha, so hovers,
 * hairlines and fills pick up whatever is behind the glass instead of painting a flat patch.
 * Generated together with themes.ts; change both from the same table.
 */
export const colors = stylex.defineVars({
  bg: { default: "#eff1f6", [DARK]: "#090a0f" },
  aurora: { default: "radial-gradient(60% 50% at 6% -6%, rgba(118,124,255,0.34), transparent 70%), radial-gradient(46% 44% at 98% 2%, rgba(80,196,238,0.28), transparent 70%), radial-gradient(54% 50% at 88% 106%, rgba(200,132,246,0.26), transparent 70%), radial-gradient(42% 42% at 10% 104%, rgba(255,160,192,0.18), transparent 70%), radial-gradient(36% 30% at 52% 46%, rgba(140,150,255,0.10), transparent 75%)", [DARK]: "radial-gradient(60% 50% at 6% -6%, rgba(92,96,235,0.40), transparent 70%), radial-gradient(46% 44% at 98% 2%, rgba(40,150,205,0.24), transparent 70%), radial-gradient(54% 50% at 88% 106%, rgba(165,84,215,0.26), transparent 70%), radial-gradient(42% 42% at 10% 104%, rgba(215,90,140,0.14), transparent 70%), radial-gradient(36% 30% at 52% 46%, rgba(100,110,240,0.08), transparent 75%)" },
  rail: { default: "rgba(255,255,255,0.46)", [DARK]: "rgba(255,255,255,0.035)" },
  pane: { default: "rgba(255,255,255,0.44)", [DARK]: "rgba(255,255,255,0.04)" },
  sheet: { default: "rgba(255,255,255,0.52)", [DARK]: "rgba(255,255,255,0.04)" },
  sheen: { default: "linear-gradient(140deg, rgba(255,255,255,0.62) 0%, rgba(255,255,255,0.22) 55%, rgba(255,255,255,0.40) 100%)", [DARK]: "linear-gradient(140deg, rgba(255,255,255,0.07) 0%, rgba(255,255,255,0) 55%, rgba(255,255,255,0.035) 100%)" },
  float: { default: "rgba(252,252,255,0.86)", [DARK]: "rgba(26,27,38,0.86)" },
  surface: { default: "rgba(255,255,255,0.78)", [DARK]: "rgba(255,255,255,0.065)" },
  surface2: { default: "rgba(22,26,56,0.04)", [DARK]: "rgba(255,255,255,0.045)" },
  surface3: { default: "rgba(22,26,56,0.08)", [DARK]: "rgba(255,255,255,0.09)" },
  control: { default: "rgba(22,26,56,0.055)", [DARK]: "rgba(255,255,255,0.07)" },
  controlHover: { default: "rgba(22,26,56,0.095)", [DARK]: "rgba(255,255,255,0.115)" },
  fg: { default: "#14151b", [DARK]: "#f2f3f8" },
  fg2: { default: "#383a47", [DARK]: "#c9cbd8" },
  muted: { default: "#626575", [DARK]: "#9a9cac" },
  faint: { default: "#9799a8", [DARK]: "#5f6274" },
  border: { default: "rgba(22,26,56,0.11)", [DARK]: "rgba(255,255,255,0.12)" },
  separator: { default: "rgba(22,26,56,0.075)", [DARK]: "rgba(255,255,255,0.075)" },
  accent: { default: "#14151b", [DARK]: "#f2f3f8" },
  accentFg: { default: "#ffffff", [DARK]: "#111219" },
  accentHover: { default: "#2c2e3a", [DARK]: "#d9dbe6" },
  brand: { default: "#5b5bd6", [DARK]: "#9a9af5" },
  brandSoft: { default: "rgba(91,91,214,0.10)", [DARK]: "rgba(139,139,240,0.16)" },
  iris: { default: "linear-gradient(120deg, #6e6bf0 0%, #5aa9ee 48%, #b47cf0 100%)", [DARK]: "linear-gradient(120deg, #8f8cf8 0%, #6fbdf5 48%, #c99af8 100%)" },
  opal: { default: "#2f7fc1", [DARK]: "#4baeed" },
  opalSoft: { default: "rgba(47,127,193,0.10)", [DARK]: "rgba(75,174,237,0.14)" },
  opalText: { default: "#1f6aa8", [DARK]: "#7cc4f2" },
  success: { default: "#2f8a50", [DARK]: "#4fbf72" },
  successSoft: { default: "rgba(47,138,80,0.10)", [DARK]: "rgba(79,191,114,0.14)" },
  successText: { default: "#24753f", [DARK]: "#7ad497" },
  warning: { default: "#c27a12", [DARK]: "#e8a33d" },
  warningSoft: { default: "rgba(194,122,18,0.11)", [DARK]: "rgba(232,163,61,0.14)" },
  warningText: { default: "#8f5505", [DARK]: "#f0bd6b" },
  danger: { default: "#c4323b", [DARK]: "#e5484d" },
  dangerSoft: { default: "rgba(196,50,59,0.09)", [DARK]: "rgba(229,72,77,0.14)" },
  dangerText: { default: "#b4232b", [DARK]: "#f58a8e" },
  edge: { default: "rgba(255,255,255,0.75)", [DARK]: "rgba(255,255,255,0.09)" },
  shadowCard: { default: "0 0 0 1px rgba(22,26,56,0.07), 0 1px 2px rgba(22,26,56,0.05)", [DARK]: "0 0 0 1px rgba(255,255,255,0.09)" },
  shadowPane: { default: "0 0 0 1px rgba(22,26,56,0.055), 0 1px 1px rgba(22,26,56,0.03), 0 14px 34px -18px rgba(30,34,80,0.20)", [DARK]: "0 0 0 1px rgba(255,255,255,0.075), 0 18px 44px -22px rgba(0,0,0,0.7)" },
  shadowFloat: { default: "0 0 0 1px rgba(22,26,56,0.08), 0 2px 6px rgba(22,26,56,0.05), 0 24px 56px -16px rgba(30,34,80,0.30)", [DARK]: "0 0 0 1px rgba(255,255,255,0.11), 0 28px 64px -12px rgba(0,0,0,0.75)" },
  backdrop: { default: "rgba(30,34,60,0.22)", [DARK]: "rgba(4,5,10,0.55)" },
  glassBar: { default: "rgba(244,245,250,0.72)", [DARK]: "rgba(14,15,22,0.70)" },
  segActive: { default: "#ffffff", [DARK]: "rgba(255,255,255,0.14)" },
  grain: { default: "0.05", [DARK]: "0.07" },
});

export const radii = stylex.defineVars({
  xs: "5px",
  sm: "7px",
  md: "10px",
  lg: "14px",
  xl: "18px",
  pill: "999px",
});

/** Backdrop filters for the three depths of glass. Stronger blur for what floats higher. */
export const fx = stylex.defineVars({
  blurRail: "blur(30px) saturate(170%)",
  blurPane: "blur(26px) saturate(165%)",
  blurFloat: "blur(34px) saturate(180%)",
});

export const fonts = stylex.defineVars({
  sans: 'var(--font-geist-sans), -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  mono: 'var(--font-paper-mono), ui-monospace, SFMono-Regular, Menlo, monospace',
});
