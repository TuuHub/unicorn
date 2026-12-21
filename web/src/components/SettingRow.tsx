import React from "react";
import * as stylex from "@stylexjs/stylex";
import { ui } from "@/styles/primitives";
import { colors, leading, text } from "@/styles/tokens.stylex";

const NARROW = "@media (max-width: 720px)";

const s = stylex.create({
  row: {
    display: "flex",
    alignItems: { default: "center", [NARROW]: "stretch" },
    flexDirection: { default: "row", [NARROW]: "column" },
    justifyContent: "space-between",
    gap: { default: 24, [NARROW]: 10 },
    paddingTop: 14,
    paddingBottom: 14,
  },
  /** A switch stays beside its text on a phone: it needs no width of its own. */
  inline: { flexDirection: "row", alignItems: "center", gap: 24 },
  words: { minWidth: 0, flex: 1 },
  label: { fontSize: text.body, lineHeight: leading.body, fontWeight: 500, color: colors.fg },
  hint: { margin: 0, marginTop: 2, fontSize: text.small, lineHeight: leading.small, color: colors.muted, textWrap: "pretty" },
  control: { display: "flex", alignItems: "center", gap: 8, flexShrink: 0, flexWrap: "wrap" },
});

/** One setting: what it is on the left, the control on the right. */
export function SettingRow({ label, hint, first, inline, children }: { label: string; hint?: React.ReactNode; first?: boolean; inline?: boolean; children: React.ReactNode }) {
  return (
    <div {...stylex.props(s.row, inline && s.inline, !first && ui.sepTop)}>
      <div {...stylex.props(s.words)}>
        <div {...stylex.props(s.label)}>{label}</div>
        {hint ? <div {...stylex.props(s.hint)}>{hint}</div> : null}
      </div>
      <div {...stylex.props(s.control)}>{children}</div>
    </div>
  );
}
