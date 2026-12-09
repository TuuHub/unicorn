import * as stylex from "@stylexjs/stylex";
import { colors, fonts, radii } from "./tokens.stylex";

export const ui = stylex.create({
  // Restrained architectural panel — flat surface with crisp 1px border, never puffy drop shadows
  card: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    minWidth: 0,
  },
  cardHead: {
    paddingTop: 14,
    paddingBottom: 0,
    paddingLeft: 16,
    paddingRight: 16,
  },
  cardHeadRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 42,
    paddingTop: 10,
    paddingBottom: 10,
    paddingLeft: 16,
    paddingRight: 16,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  cardBody: {
    paddingTop: 12,
    paddingBottom: 14,
    paddingLeft: 16,
    paddingRight: 16,
  },
  cardTitle: {
    margin: 0,
    fontSize: 13.5,
    lineHeight: "20px",
    fontWeight: 560,
    letterSpacing: "-0.008em",
    color: colors.fg,
  },
  cardSub: {
    marginTop: 2,
    marginBottom: 0,
    fontSize: 12,
    lineHeight: "17px",
    color: colors.muted,
  },

  // Crisp Linear-geometry buttons (6px radius, never pill bloat)
  btn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 30,
    paddingLeft: 11,
    paddingRight: 11,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: radii.sm,
    backgroundColor: {
      default: colors.accent,
      ":hover": colors.accentHover,
    },
    color: colors.accentFg,
    fontSize: 12.5,
    fontWeight: 500,
    whiteSpace: "nowrap",
    cursor: "pointer",
    userSelect: "none",
    transitionProperty: "background-color, border-color, color, transform, opacity",
    transitionDuration: "140ms",
    transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
    transform: {
      default: "none",
      ":active": "scale(0.97)",
    },
  },
  btnSecondary: {
    backgroundColor: {
      default: colors.surface,
      ":hover": colors.surface2,
    },
    borderColor: colors.border,
    color: colors.fg,
  },
  btnGhost: {
    backgroundColor: {
      default: "transparent",
      ":hover": colors.control,
    },
    borderColor: "transparent",
    color: colors.muted,
  },
  btnDanger: {
    backgroundColor: {
      default: "transparent",
      ":hover": colors.dangerSoft,
    },
    borderColor: "transparent",
    color: colors.dangerText,
  },
  btnSm: {
    height: 26,
    paddingLeft: 9,
    paddingRight: 9,
    fontSize: 12,
  },
  btnIcon: {
    width: 28,
    height: 28,
    paddingLeft: 0,
    paddingRight: 0,
  },

  // Restraint-first micro-tags: 4px crisp corners, low visual weight
  badge: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    height: 20,
    paddingLeft: 6,
    paddingRight: 6,
    borderRadius: radii.xs,
    fontSize: 11.5,
    fontWeight: 500,
    lineHeight: 1,
    whiteSpace: "nowrap",
    backgroundColor: colors.surface2,
    color: colors.fg2,
    flexShrink: 0,
  },
  // Course codes: clean sans-serif tabular identifier (Linear issue-key style, never monospace)
  badgeCourse: {
    backgroundColor: colors.surface2,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    paddingLeft: 6,
    paddingRight: 6,
    height: 20,
    borderRadius: radii.xs,
    color: {
      default: colors.fg2,
      ":hover": colors.fg,
    },
    fontSize: 11.5,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    letterSpacing: "0.01em",
  },
  badgeOk: {
    backgroundColor: colors.successSoft,
    color: colors.successText,
  },
  badgeWarn: {
    backgroundColor: colors.warningSoft,
    color: colors.warningText,
  },
  badgeDanger: {
    backgroundColor: colors.dangerSoft,
    color: colors.dangerText,
  },
  badgeOpal: {
    backgroundColor: colors.opalSoft,
    color: colors.opalText,
  },

  // Precision inputs (6px radius, crisp hairline focus)
  input: {
    width: "100%",
    height: 32,
    paddingLeft: 10,
    paddingRight: 10,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":focus": colors.fg,
    },
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
    color: colors.fg,
    outline: "none",
    fontSize: 13,
    transitionProperty: "border-color, background-color",
    transitionDuration: "140ms",
  },
  inputInset: {
    backgroundColor: colors.surface2,
    borderColor: {
      default: "transparent",
      ":focus": colors.fg,
    },
  },
  textarea: {
    width: "100%",
    minHeight: 76,
    paddingTop: 9,
    paddingBottom: 9,
    paddingLeft: 11,
    paddingRight: 11,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":focus": colors.fg,
    },
    borderRadius: radii.sm,
    backgroundColor: colors.surface2,
    color: colors.fg,
    outline: "none",
    fontSize: 13,
    lineHeight: 1.55,
    resize: "vertical",
  },

  // Typography utilities
  muted: {
    color: colors.muted,
  },
  fgText: {
    color: colors.fg,
  },
  dangerText: {
    color: colors.dangerText,
  },
  successText: {
    color: colors.success,
  },
  tabular: {
    fontVariantNumeric: "tabular-nums",
  },
  sepTop: {
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.separator,
  },
  small: {
    fontSize: 12,
  },
  mono: {
    fontFamily: fonts.mono,
  },
  truncate: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },

  // Quiet inline action link
  moreLink: {
    display: "inline-flex",
    alignItems: "center",
    gap: 3,
    height: 24,
    paddingLeft: 6,
    paddingRight: 6,
    borderRadius: radii.xs,
    fontSize: 12,
    fontWeight: 500,
    color: {
      default: colors.muted,
      ":hover": colors.fg,
    },
    backgroundColor: {
      default: "transparent",
      ":hover": colors.control,
    },
    transitionProperty: "background-color, color",
    transitionDuration: "120ms",
    whiteSpace: "nowrap",
  },

  empty: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    textAlign: "center",
    gap: 8,
    paddingTop: 28,
    paddingBottom: 28,
    paddingLeft: 12,
    paddingRight: 12,
    color: colors.muted,
    fontSize: 13,
  },

  // Hairline precision progress bar (3px Linear-style)
  progressTrack: {
    height: 3,
    backgroundColor: colors.control,
    borderRadius: radii.pill,
    overflow: "hidden",
  },
  progressFill: {
    display: "block",
    height: "100%",
    backgroundColor: colors.fg,
    borderRadius: radii.pill,
  },
  progressFillDone: {
    backgroundColor: colors.success,
  },

  kbd: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 18,
    height: 18,
    paddingLeft: 4,
    paddingRight: 4,
    borderRadius: radii.xs,
    backgroundColor: colors.surface2,
    color: colors.muted,
    fontFamily: fonts.sans,
    fontSize: 10.5,
    fontWeight: 500,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    lineHeight: 1,
  },
});
