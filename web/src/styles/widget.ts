import * as stylex from "@stylexjs/stylex";
import { colors, radii, text, leading } from "./tokens.stylex";

/** The header strip every Overview widget shares, so a widget that lives in its own file still lines up. */
export const widget = stylex.create({
  root: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  dim: {
    opacity: 0.45,
    pointerEvents: "none",
  },
  // The title row sits on the frame's grey tray; the content sits in the white inset below it.
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    minHeight: 40,
    paddingTop: 2,
    paddingBottom: 4,
    paddingLeft: 12,
    paddingRight: 4,
  },
  body: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    paddingTop: 4,
    paddingBottom: 6,
    paddingLeft: 14,
    paddingRight: 14,
    borderRadius: radii.lg,
    backgroundColor: colors.inset,
    boxShadow: colors.shadowCard,
  },
  titleRow: {
    display: "flex",
    alignItems: "baseline",
    gap: 8,
    minWidth: 0,
  },
  title: {
    margin: 0,
    fontSize: text.body,
    lineHeight: leading.body,
    fontWeight: 500,
    letterSpacing: "-0.011em",
    color: colors.fg,
  },
  meta: {
    fontSize: text.small,
    color: colors.muted,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  num: {
    fontVariantNumeric: "tabular-nums",
    color: colors.fg2,
  },
});
