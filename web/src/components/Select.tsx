"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronsUpDown } from "lucide-react";
import { colors, fonts, radii } from "@/styles/tokens.stylex";

const s = stylex.create({
  trigger: {
    display: "inline-flex",
    alignItems: "center",
    lineHeight: 1,
    gap: 6,
    height: 32,
    paddingLeft: 11,
    paddingRight: 8,
    borderWidth: 0,
    borderRadius: radii.md,
    backgroundColor: {
      default: colors.control,
      ":hover": colors.controlHover,
    },
    color: colors.fg,
    fontFamily: fonts.sans,
    fontSize: 13,
    fontWeight: 500,
    whiteSpace: "nowrap",
    cursor: "pointer",
    userSelect: "none",
    outline: "none",
    transitionProperty: "background-color",
    transitionDuration: "140ms",
    opacity: {
      default: 1,
      ":disabled": 0.5,
    },
  },
  // Every child is a 16px flex box centred on the 32px trigger, so text and icon share one middle
  // instead of the icon riding the text baseline.
  part: { display: "inline-flex", alignItems: "center", height: 16, lineHeight: "16px" },
  prefix: { color: colors.muted, fontWeight: 400 },
  chevron: { display: "inline-flex", alignItems: "center", justifyContent: "center", width: 14, height: 16, color: colors.muted, flexShrink: 0 },
  chevronSvg: { display: "block" },
  positioner: { zIndex: 60, outline: "none" },
  popup: {
    minWidth: "var(--anchor-width)",
    maxHeight: "min(var(--available-height), 320px)",
    overflowY: "auto",
    padding: 4,
    borderRadius: radii.md,
    backgroundColor: colors.float,
    boxShadow: colors.shadowFloat,
    outline: "none",
    transformOrigin: "var(--transform-origin)",
    transitionProperty: "opacity, transform",
    transitionDuration: "140ms",
    transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
  },
  popupHidden: { opacity: 0, transform: "scale(0.96)" },
  item: {
    display: "grid",
    gridTemplateColumns: "16px 1fr",
    columnGap: 6,
    alignItems: "start",
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 6,
    paddingRight: 10,
    borderRadius: radii.sm,
    fontFamily: fonts.sans,
    fontSize: 13,
    color: colors.fg,
    cursor: "default",
    userSelect: "none",
    outline: "none",
  },
  itemHighlighted: { backgroundColor: colors.control },
  check: { gridColumn: 1, gridRow: 1, display: "flex", alignItems: "center", height: 18, color: colors.fg },
  label: { gridColumn: 2, gridRow: 1, fontWeight: 500, lineHeight: "18px" },
  about: { gridColumn: 2, gridRow: 2, marginTop: 2, maxWidth: 300, fontSize: 12, lineHeight: "16px", color: colors.muted },
});

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /** One quiet line under the label in the list; the trigger shows the label only. */
  about?: string;
}

/** A Base UI select styled as a grey chip, with the list as a float like Menu's. */
export function Select<T extends string>({
  value,
  onChange,
  options,
  prefix,
  ariaLabel,
  disabled,
}: {
  value: T;
  onChange: (next: T) => void;
  options: SelectOption<T>[];
  /** Muted text before the value inside the trigger, e.g. "Start after". */
  prefix?: string;
  ariaLabel: string;
  disabled?: boolean;
}) {
  const labels = Object.fromEntries(options.map((option) => [option.value, option.label]));
  return (
    <BaseSelect.Root items={labels} value={value} onValueChange={(next) => next !== null && onChange(next as T)} disabled={disabled}>
      <BaseSelect.Trigger aria-label={ariaLabel} {...stylex.props(s.trigger)}>
        {prefix ? <span {...stylex.props(s.part, s.prefix)}>{prefix}</span> : null}
        <BaseSelect.Value {...stylex.props(s.part)} />
        <BaseSelect.Icon {...stylex.props(s.chevron)}>
          <ChevronsUpDown size={13} strokeWidth={2} {...stylex.props(s.chevronSvg)} />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner alignItemWithTrigger={false} align="start" sideOffset={6} {...stylex.props(s.positioner)}>
          <BaseSelect.Popup
            className={(state) => stylex.props(s.popup, (state.transitionStatus === "starting" || state.transitionStatus === "ending") && s.popupHidden).className ?? ""}
          >
            {options.map((option) => (
              <BaseSelect.Item
                key={option.value}
                value={option.value}
                className={(state) => stylex.props(s.item, state.highlighted && s.itemHighlighted).className ?? ""}
              >
                <BaseSelect.ItemIndicator {...stylex.props(s.check)}>
                  <Check size={13} />
                </BaseSelect.ItemIndicator>
                <BaseSelect.ItemText {...stylex.props(s.label)}>
                  {option.label}
                </BaseSelect.ItemText>
                {option.about ? <span {...stylex.props(s.about)}>{option.about}</span> : null}
              </BaseSelect.Item>
            ))}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
