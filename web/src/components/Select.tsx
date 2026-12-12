"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronsUpDown } from "lucide-react";
import { floatMotion } from "@/styles/float";
import { colors, fonts, leading, radii, text } from "@/styles/tokens.stylex";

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
    fontSize: text.small,
    fontWeight: 500,
    whiteSpace: "nowrap",
    userSelect: "none",
    outline: "none",
    transitionProperty: "background-color, border-color, box-shadow",
    transitionDuration: "140ms",
    opacity: {
      default: 1,
      ":disabled": 0.5,
    },
    cursor: {
      default: "pointer",
      ":disabled": "default",
    },
    boxShadow: {
      default: "none",
      ":focus-visible": `0 0 0 3px ${colors.brandSoft}`,
    },
  },
  // A row of chips in a dense list (an entry being reviewed).
  small: {
    height: 26,
    paddingLeft: 8,
    paddingRight: 6,
    gap: 4,
    borderRadius: radii.sm,
    fontSize: text.caption,
  },
  // In a form, beside text inputs: the input's white box and border, and the field's full width.
  field: {
    width: "100%",
    height: 34,
    justifyContent: "space-between",
    paddingLeft: 11,
    paddingRight: 9,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":focus-visible": colors.brand,
    },
    backgroundColor: colors.surface,
    fontWeight: 400,
  },
  // A setting's control on the right of its row: a field, sized to its value rather than the row.
  fieldInline: {
    width: "auto",
    height: 30,
    borderRadius: radii.sm,
    gap: 10,
  },
  // Every child is a 16px flex box centred on the trigger, so text and icon share one middle
  // instead of the icon riding the text baseline.
  part: { display: "inline-flex", alignItems: "center", height: 16, lineHeight: "16px", minWidth: 0 },
  value: { overflow: "hidden", textOverflow: "ellipsis" },
  prefix: { color: colors.muted, fontWeight: 400 },
  chevron: { display: "inline-flex", alignItems: "center", justifyContent: "center", width: 14, height: 16, color: colors.muted, flexShrink: 0 },
  chevronSvg: { display: "block" },
  positioner: { zIndex: 60, outline: "none" },
  popup: {
    minWidth: "var(--anchor-width)",
    maxHeight: "min(var(--available-height), 320px)",
    overflowY: "auto",
    overscrollBehavior: "contain",
    padding: 4,
    borderRadius: radii.md,
    backgroundColor: colors.float,
    boxShadow: colors.shadowFloat,
    outline: "none",
  },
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
    fontSize: text.small,
    color: colors.fg,
    cursor: "default",
    userSelect: "none",
    outline: "none",
  },
  itemHighlighted: { backgroundColor: colors.control },
  itemDisabled: { color: colors.faint },
  check: { gridColumn: 1, gridRow: 1, display: "flex", alignItems: "center", height: leading.small, color: colors.fg },
  label: { gridColumn: 2, gridRow: 1, fontWeight: 500, lineHeight: leading.small },
  about: { gridColumn: 2, gridRow: 2, marginTop: 2, maxWidth: 300, fontSize: text.caption, lineHeight: leading.caption, color: colors.muted },
});

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /** One quiet line under the label in the list; the trigger shows the label only. */
  about?: string;
  disabled?: boolean;
}

/**
 * A Base UI select, used everywhere the panel asks for one value from a list, in place of the
 * native <select>: the list is a float like Menu's and moves like it, and it looks the same in
 * every browser. `chip` is the grey control of a toolbar; `field` matches a text input in a form;
 * `inline` is a field sized to its value, for the right edge of a settings row.
 */
export function Select<T extends string>({
  value,
  onChange,
  options,
  prefix,
  ariaLabel,
  disabled,
  id,
  variant = "chip",
  size = "md",
}: {
  value: T;
  onChange: (next: T) => void;
  options: SelectOption<T>[];
  /** Muted text before the value inside the trigger, e.g. "Start after". */
  prefix?: string;
  ariaLabel?: string;
  disabled?: boolean;
  /** For a <label htmlFor>. */
  id?: string;
  variant?: "chip" | "field" | "inline";
  size?: "md" | "sm";
}) {
  const labels = Object.fromEntries(options.map((option) => [option.value, option.label]));
  return (
    <BaseSelect.Root items={labels} value={value} onValueChange={(next) => next !== null && onChange(next as T)} disabled={disabled}>
      <BaseSelect.Trigger
        id={id}
        aria-label={ariaLabel}
        {...stylex.props(s.trigger, size === "sm" && s.small, variant !== "chip" && s.field, variant === "inline" && s.fieldInline)}
      >
        {prefix ? <span {...stylex.props(s.part, s.prefix)}>{prefix}</span> : null}
        <BaseSelect.Value {...stylex.props(s.part, s.value)} />
        <BaseSelect.Icon {...stylex.props(s.chevron)}>
          <ChevronsUpDown size={13} strokeWidth={2} {...stylex.props(s.chevronSvg)} />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner alignItemWithTrigger={false} align="start" sideOffset={6} {...stylex.props(s.positioner)}>
          <BaseSelect.Popup className={(state) => stylex.props(s.popup, ...floatMotion(state.transitionStatus)).className ?? ""}>
            {options.map((option) => (
              <BaseSelect.Item
                key={option.value}
                value={option.value}
                disabled={option.disabled}
                className={(state) => stylex.props(s.item, state.highlighted && s.itemHighlighted, state.disabled && s.itemDisabled).className ?? ""}
              >
                <BaseSelect.ItemIndicator {...stylex.props(s.check)}>
                  <Check size={13} />
                </BaseSelect.ItemIndicator>
                <BaseSelect.ItemText {...stylex.props(s.label)}>{option.label}</BaseSelect.ItemText>
                {option.about ? <span {...stylex.props(s.about)}>{option.about}</span> : null}
              </BaseSelect.Item>
            ))}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
