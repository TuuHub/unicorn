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
  // Inside a pane the edge is the container, so the header needs no rule under it.
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    minHeight: 32,
    marginBottom: 4,
  },
  titleRow: {
    display: "flex",
    alignItems: "baseline",
    gap: 8,
    minWidth: 0,
  },
  title: {
    margin: 0,
    fontSize: 14,
    lineHeight: "20px",
    fontWeight: 620,
    letterSpacing: "-0.012em",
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
