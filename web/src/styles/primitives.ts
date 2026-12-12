import * as stylex from "@stylexjs/stylex";
import { colors, fonts, radii, text, leading, tracking } from "./tokens.stylex";

export const ui = stylex.create({
  // A frame is a grey tray. It holds a title row and one white inset, and nothing else.
  frame: {
    minWidth: 0,
    borderRadius: radii.xl,
    backgroundColor: colors.frame,
  },
  // The white sheet inside a frame; its radius is the frame's minus the 6px gap.
  inset: {
    minWidth: 0,
    borderRadius: radii.lg,
    backgroundColor: colors.inset,
    boxShadow: colors.shadowCard,
  },
  // What floats above the page (menus, dialogs, toasts): the page colour and a deeper shadow.
  float: {
    backgroundColor: colors.float,
    boxShadow: colors.shadowFloat,
  },
  // Inside a sheet, a section is a heading, a hairline and its content. The sheet is the
  // container; sections do not get boxes of their own.
  card: {
    minWidth: 0,
  },
  cardHead: {
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  cardHeadRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 32,
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  cardBody: {
    paddingTop: 4,
  },
  cardTitle: {
    margin: 0,
    fontSize: text.title,
    lineHeight: leading.title,
    fontWeight: 600,
    letterSpacing: tracking.title,
    color: colors.fg,
  },
  cardSub: {
    marginTop: 2,
    marginBottom: 0,
    fontSize: text.caption,
    lineHeight: leading.caption,
    color: colors.muted,
  },

  btn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 32,
    paddingLeft: 13,
    paddingRight: 13,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: {
      default: colors.accent,
      ":hover": colors.accentHover,
    },
    color: colors.accentFg,
    fontSize: text.small,
    fontWeight: 500,
    whiteSpace: "nowrap",
    cursor: "pointer",
    userSelect: "none",
    transitionProperty: "background-color, box-shadow, color, transform, opacity",
    transitionDuration: "140ms",
    transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
    transform: {
      default: "none",
      ":active": "scale(0.96)",
    },
    opacity: {
      default: 1,
      ":disabled": 0.5,
    },
  },
  // A grey chip: the standard button for anything that is not the page's one filled action.
  btnSecondary: {
    backgroundColor: {
      default: colors.control,
      ":hover": colors.controlHover,
    },
    color: colors.fg,
  },
  btnGhost: {
    backgroundColor: {
      default: "transparent",
      ":hover": colors.control,
    },
    color: {
      default: colors.fg2,
      ":hover": colors.fg,
    },
  },
  btnDanger: {
    backgroundColor: {
      default: "transparent",
      ":hover": colors.dangerSoft,
    },
    color: colors.dangerText,
  },
  btnSm: {
    height: 28,
    paddingLeft: 10,
    paddingRight: 10,
    borderRadius: radii.sm,
    fontSize: text.small,
  },
  btnIcon: {
    width: 28,
    height: 28,
    flexShrink: 0,
    paddingLeft: 0,
    paddingRight: 0,
  },

  badge: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    height: 20,
    paddingLeft: 8,
    paddingRight: 8,
    borderRadius: radii.pill,
    fontSize: text.caption,
    fontWeight: 500,
    lineHeight: 1,
    whiteSpace: "nowrap",
    backgroundColor: colors.surface2,
    color: colors.fg2,
    flexShrink: 0,
  },
  // Unit codes are labels, not buttons: plain muted text with tabular figures. A chip on every
  // row competes with the title it annotates.
  badgeCourse: {
    backgroundColor: "transparent",
    paddingLeft: 0,
    paddingRight: 0,
    color: colors.muted,
    fontSize: text.caption,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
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

  // Fields are white with a hairline; focus darkens the line and adds a soft ring.
  input: {
    width: "100%",
    height: 34,
    paddingLeft: 11,
    paddingRight: 11,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":focus": colors.brand,
    },
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    color: colors.fg,
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${colors.fg}`,
    },
    outlineOffset: -1,
    boxShadow: {
      default: "none",
      ":focus": `0 0 0 3px ${colors.brandSoft}`,
    },
    fontSize: text.small,
    transitionProperty: "border-color, background-color, box-shadow",
    transitionDuration: "140ms",
  },
  inputInset: {
    backgroundColor: colors.surface2,
    borderColor: {
      default: "transparent",
      ":focus": colors.brand,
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
      ":focus": colors.brand,
    },
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    color: colors.fg,
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${colors.fg}`,
    },
    outlineOffset: -1,
    boxShadow: {
      default: "none",
      ":focus": `0 0 0 3px ${colors.brandSoft}`,
    },
    fontSize: text.small,
    lineHeight: 1.55,
    resize: "vertical",
    transitionProperty: "border-color, box-shadow",
    transitionDuration: "140ms",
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
    fontSize: text.caption,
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
    fontSize: text.caption,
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
    fontSize: text.small,
  },

  progressTrack: {
    height: 4,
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
    fontSize: text.caption,
    fontWeight: 500,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    lineHeight: 1,
  },
});
