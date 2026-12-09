import * as stylex from "@stylexjs/stylex";
import { colors } from "./tokens.stylex";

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
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    minHeight: 44,
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 16,
    paddingRight: 14,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
  },
  titleRow: {
    display: "flex",
    alignItems: "baseline",
    gap: 8,
    minWidth: 0,
  },
  title: {
    margin: 0,
    fontSize: 13.5,
    lineHeight: "18px",
    fontWeight: 600,
    letterSpacing: "-0.01em",
    color: colors.fg,
  },
  meta: {
    fontSize: 12,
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
