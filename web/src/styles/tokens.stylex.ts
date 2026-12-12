import * as stylex from "@stylexjs/stylex";

const DARK = "@media (prefers-color-scheme: dark)";

/**
 * Ink on white, nothing else. One neutral ramp with no hue: white page, near-black ink, greys
 * for what is secondary. Colour appears only where it reports a state (late, due soon, done,
 * new). Depth comes from three things, never from tinted backgrounds:
 *  - a panel (`rail`, `sheet`, `float`) is the page colour lifted by a soft shadow;
 *  - a frame (`frame`) is a grey tray that holds a white `inset`;
 *  - neutrals inside either are ink at low alpha (`control`, `surface2`, `border`, `separator`).
 * Values mirror themes.ts; change both.
 */
export const colors = stylex.defineVars({
  bg: { default: "#ffffff", [DARK]: "#0a0a0a" },
  rail: { default: "#ffffff", [DARK]: "#141414" },
  sheet: { default: "#ffffff", [DARK]: "#141414" },
  frame: { default: "rgba(0,0,0,0.04)", [DARK]: "rgba(255,255,255,0.055)" },
  inset: { default: "#ffffff", [DARK]: "#0d0d0d" },
  float: { default: "#ffffff", [DARK]: "#1a1a1a" },
  surface: { default: "#ffffff", [DARK]: "#1c1c1c" },
  surface2: { default: "rgba(0,0,0,0.03)", [DARK]: "rgba(255,255,255,0.04)" },
  surface3: { default: "rgba(0,0,0,0.07)", [DARK]: "rgba(255,255,255,0.09)" },
  control: { default: "rgba(0,0,0,0.055)", [DARK]: "rgba(255,255,255,0.07)" },
  controlHover: { default: "rgba(0,0,0,0.09)", [DARK]: "rgba(255,255,255,0.12)" },
  fg: { default: "#0a0a0a", [DARK]: "#fafafa" },
  fg2: { default: "#404040", [DARK]: "#d4d4d4" },
  muted: { default: "#6e6e6e", [DARK]: "#a1a1a1" },
  faint: { default: "#a1a1a1", [DARK]: "#5e5e5e" },
  border: { default: "rgba(0,0,0,0.12)", [DARK]: "rgba(255,255,255,0.13)" },
  separator: { default: "rgba(0,0,0,0.07)", [DARK]: "rgba(255,255,255,0.08)" },
  accent: { default: "#0a0a0a", [DARK]: "#fafafa" },
  accentFg: { default: "#fafafa", [DARK]: "#171717" },
  accentHover: { default: "#2a2a2a", [DARK]: "#d4d4d4" },
  brand: { default: "#0a0a0a", [DARK]: "#fafafa" },
  brandSoft: { default: "rgba(0,0,0,0.08)", [DARK]: "rgba(255,255,255,0.12)" },
  opal: { default: "#2563eb", [DARK]: "#60a5fa" },
  opalSoft: { default: "rgba(37,99,235,0.08)", [DARK]: "rgba(96,165,250,0.14)" },
  opalText: { default: "#1d4fc4", [DARK]: "#93c5fd" },
  success: { default: "#16a34a", [DARK]: "#4ade80" },
  successSoft: { default: "rgba(22,163,74,0.10)", [DARK]: "rgba(74,222,128,0.13)" },
  successText: { default: "#15803d", [DARK]: "#86efac" },
  warning: { default: "#d97706", [DARK]: "#f59e0b" },
  warningSoft: { default: "rgba(217,119,6,0.11)", [DARK]: "rgba(245,158,11,0.14)" },
  warningText: { default: "#a15808", [DARK]: "#fbbf24" },
  danger: { default: "#e40014", [DARK]: "#ff6568" },
  dangerSoft: { default: "rgba(228,0,20,0.07)", [DARK]: "rgba(255,101,104,0.14)" },
  dangerText: { default: "#c40012", [DARK]: "#ff8a8c" },
  shadowCard: { default: "0 0 0 1px rgba(0,0,0,0.08), 0 1px 2px rgba(0,0,0,0.04)", [DARK]: "0 0 0 1px rgba(255,255,255,0.10)" },
  shadowPane: { default: "0 0 0 1px rgba(0,0,0,0.05), 0 1px 2px rgba(0,0,0,0.04), 0 10px 28px -10px rgba(0,0,0,0.10)", [DARK]: "0 0 0 1px rgba(255,255,255,0.08), 0 12px 32px -10px rgba(0,0,0,0.5)" },
  shadowFloat: { default: "0 0 0 1px rgba(0,0,0,0.07), 0 1px 2px rgba(0,0,0,0.04), 0 14px 36px -12px rgba(0,0,0,0.16)", [DARK]: "0 0 0 1px rgba(255,255,255,0.12), inset 0 1px 0 rgba(255,255,255,0.04), 0 16px 40px -12px rgba(0,0,0,0.65)" },
  backdrop: { default: "rgba(0,0,0,0.28)", [DARK]: "rgba(0,0,0,0.6)" },
  glassBar: { default: "rgba(255,255,255,0.82)", [DARK]: "rgba(10,10,10,0.82)" },
  segActive: { default: "#ffffff", [DARK]: "#2e2e2e" },
});

/**
 * Concentric: a frame (xl) holds an inset (lg minus the gap), which holds controls (md), which
 * hold segments (sm) and chips (xs).
 */
export const radii = stylex.defineVars({
  xs: "6px",
  sm: "8px",
  md: "10px",
  lg: "12px",
  xl: "18px",
  pill: "999px",
});

export const fonts = stylex.defineVars({
  sans: 'var(--font-sans), -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  mono: 'var(--font-paper-mono), ui-monospace, SFMono-Regular, Menlo, monospace',
});

const PHONE = "@media (max-width: 780px)";

/**
 * The type scale. Six text sizes and one display size, nothing in between (after Vercel Geist
 * and Linear: a 13px UI base, 14px for reading, a few steps up for titles). Pick by role, not by
 * eye:
 *  - caption 12: meta, timestamps, counts, badges, chart axes, column labels;
 *  - small 13: controls, buttons, tabs, menu items, secondary rows;
 *  - body 14: text, nav, row titles, fields on a desktop;
 *  - title 16: the title of a section, widget, dialog or panel;
 *  - heading 20: the title of what is open (a note, a brief) and a figure in a row;
 *  - page 28 (24 on a phone): the page title and a headline figure;
 *  - display 40: a widget's hero figure (clock, focus timer) once the widget is Wide or Full;
 *    narrower widgets show it at `page`. Numerals only.
 * Each size has its line height in `leading` and its tracking in `tracking`; use them together.
 * Fields on touch screens are 16px regardless (globals.css), so iOS does not zoom.
 */
export const text = stylex.defineVars({
  caption: "12px",
  small: "13px",
  body: "14px",
  title: "16px",
  heading: "20px",
  page: { default: "28px", [PHONE]: "24px" },
  display: "40px",
});

export const leading = stylex.defineVars({
  caption: "16px",
  small: "18px",
  body: "20px",
  // Paragraphs you read rather than scan (a brief, a forum reply, a memory entry) get more air.
  prose: "22px",
  title: "24px",
  heading: "28px",
  page: { default: "34px", [PHONE]: "30px" },
  display: "44px",
});

/** Body text carries `body` from globals.css; larger sizes tighten, uppercase labels open up. */
export const tracking = stylex.defineVars({
  body: "-0.006em",
  title: "-0.02em",
  page: "-0.035em",
  display: "-0.045em",
  caps: "0.02em",
});
