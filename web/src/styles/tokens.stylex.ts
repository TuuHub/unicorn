import * as stylex from "@stylexjs/stylex";

const DARK = "@media (prefers-color-scheme: dark)";

/**
 * Unicorn Warm Paper & True Night tokens (aligned with unicorn-landing-page/src/app/globals.css)
 * paired with Linear's flat, hairline-structured workspace geometry.
 */
export const colors = stylex.defineVars({
  bg: { default: "#ffffff", [DARK]: "#09090b" },
  rail: { default: "#f5f4ef", [DARK]: "#030304" },
  surface: { default: "#ffffff", [DARK]: "#101013" },
  surface2: { default: "#f5f4ef", [DARK]: "#141418" },
  surface3: { default: "#ecebe4", [DARK]: "#1a1a20" },
  control: { default: "#ecebe4", [DARK]: "#18181d" },
  controlHover: { default: "#e3e1d9", [DARK]: "#222229" },

  // Ink on Paper / Paper on Night
  fg: { default: "#121212", [DARK]: "#f5f4ef" },
  fg2: { default: "#45433e", [DARK]: "#b8b6ae" },
  muted: { default: "#6e6c65", [DARK]: "#828078" },
  faint: { default: "#9b988f", [DARK]: "#56554f" },

  // Hairline rules
  border: { default: "#dddbd2", [DARK]: "#212127" },
  separator: { default: "#eeede7", [DARK]: "#17171c" },

  // Ink is the sole primary accent
  accent: { default: "#121212", [DARK]: "#f5f4ef" },
  accentFg: { default: "#f5f4ef", [DARK]: "#030304" },
  accentHover: { default: "#2b2b29", [DARK]: "#e4e3dc" },

  // Signal colors — scarce, desaturated, strictly semantic
  opal: { default: "#0e9398", [DARK]: "#3cc5c8" },
  opalSoft: { default: "rgba(14,147,152,0.09)", [DARK]: "rgba(60,197,200,0.12)" },
  opalText: { default: "#0a7276", [DARK]: "#6cd8da" },

  success: { default: "#2e9a5e", [DARK]: "#42b878" },
  successSoft: { default: "rgba(46,154,94,0.09)", [DARK]: "rgba(66,184,120,0.12)" },
  successText: { default: "#247649", [DARK]: "#68cf97" },

  warning: { default: "#d4881c", [DARK]: "#e5a33e" },
  warningSoft: { default: "rgba(212,136,28,0.10)", [DARK]: "rgba(229,163,62,0.13)" },
  warningText: { default: "#995f0d", [DARK]: "#edb45e" },

  danger: { default: "#dc3e42", [DARK]: "#eb5357" },
  dangerSoft: { default: "rgba(220,62,66,0.09)", [DARK]: "rgba(235,83,87,0.13)" },
  dangerText: { default: "#b9282c", [DARK]: "#f47b7e" },

  shadowCard: { default: "0 0 0 1px #dddbd2", [DARK]: "0 0 0 1px #212127" },
  shadowFloat: {
    default: "0 0 0 1px rgba(18,18,18,0.09), 0 14px 36px -10px rgba(18,18,18,0.14)",
    [DARK]: "0 0 0 1px #27272f, 0 20px 48px rgba(0,0,0,0.72)",
  },
  backdrop: { default: "rgba(18,18,18,0.22)", [DARK]: "rgba(0,0,0,0.65)" },
  glassBar: { default: "rgba(245,244,239,0.88)", [DARK]: "rgba(3,3,4,0.88)" },
  segActive: { default: "#ffffff", [DARK]: "#24242c" },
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
  sans: 'var(--font-geist-sans), -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  mono: 'var(--font-paper-mono), ui-monospace, SFMono-Regular, Menlo, monospace',
});
