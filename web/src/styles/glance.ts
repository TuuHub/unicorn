import * as stylex from "@stylexjs/stylex";
import { colors, radii } from "./tokens.stylex";

/** What the Overview's small widgets (clock, week, classes, focus, calendar, notes) share. */
export const glance = stylex.create({
  body: {
    paddingTop: 14,
    paddingBottom: 14,
  },
  headTools: {
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
  },
  readout: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
    minWidth: 0,
  },
  big: {
    margin: 0,
    display: "flex",
    alignItems: "baseline",
    gap: 6,
    fontSize: 28,
    lineHeight: "32px",
    fontWeight: 600,
    letterSpacing: "-0.04em",
    color: colors.fg,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  bigWrap: {
    whiteSpace: "normal",
    fontSize: 22,
    lineHeight: "28px",
    letterSpacing: "-0.03em",
  },
  bigUnit: {
    fontSize: 15,
    fontWeight: 500,
    letterSpacing: "-0.02em",
    color: colors.muted,
  },
  line: {
    margin: 0,
    fontSize: 13,
    lineHeight: "18px",
    color: colors.fg2,
    fontVariantNumeric: "tabular-nums",
  },
  meta: {
    margin: 0,
    fontSize: 12,
    lineHeight: "16px",
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  prompt: {
    margin: 0,
    fontSize: 13,
    lineHeight: "19px",
    color: colors.fg2,
    textWrap: "pretty",
  },
  form: {
    flex: 1,
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
    gap: 10,
    alignContent: "start",
  },
  field: {
    display: "flex",
    flexDirection: "column",
    gap: 5,
    minWidth: 0,
  },
  fieldWide: {
    gridColumn: "1 / -1",
  },
  label: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 6,
    fontSize: 12,
    fontWeight: 500,
    color: colors.fg2,
  },
  hint: {
    fontSize: 12,
    fontWeight: 400,
    color: colors.muted,
    whiteSpace: "nowrap",
  },
  // A select drawn like the other fields, with its own chevron instead of the platform's.
  select: {
    appearance: "none",
    WebkitAppearance: "none",
    paddingRight: 30,
    backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E")`,
    backgroundRepeat: "no-repeat",
    backgroundPosition: "right 11px center",
    cursor: "pointer",
  },
  formActions: {
    gridColumn: "1 / -1",
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 2,
  },
  push: {
    marginLeft: "auto",
  },
  iconBtn: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: 26,
    height: 26,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.control },
    color: { default: colors.muted, ":hover": colors.fg },
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
  },
  linkBtn: {
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.fg,
    fontSize: 12,
    fontWeight: 500,
    textDecorationLine: "underline",
    textDecorationColor: colors.border,
    textUnderlineOffset: 3,
    cursor: "pointer",
    ":hover": { textDecorationColor: "currentColor" },
  },
  error: {
    margin: 0,
    fontSize: 12,
    lineHeight: "17px",
    color: colors.dangerText,
  },
});

const SHORT_DAY_FMT = new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });

/** "Mon 5 Oct" for a YYYY-MM-DD day. */
export function shortDay(day: string): string {
  return SHORT_DAY_FMT.format(new Date(`${day}T12:00:00Z`));
}
