"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover } from "@base-ui/react/popover";
import { Switch } from "@base-ui/react/switch";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { Settings2 } from "lucide-react";
import { usePanelActions, usePanelSelector } from "@/store/PanelProvider";
import { glance as g } from "@/styles/glance";
import { colors, fonts, radii } from "@/styles/tokens.stylex";
import type { WidgetId } from "@/types";

export type PrefValue = string | number | boolean;

/**
 * One widget's options, kept with the board on the server so they follow the student between
 * devices. Changes show at once and save in the background.
 */
export function usePrefs<T extends Record<string, PrefValue>>(id: WidgetId, defaults: T): [T, (patch: Partial<T>) => void] {
  const saved = usePanelSelector((st) => st.data?.overview.widgets?.prefs?.[id]);
  const { saveWidgets } = usePanelActions();
  const [local, setLocal] = useState<Partial<T> | null>(null);
  useEffect(() => setLocal(null), [saved]);
  const current = useMemo(() => ({ ...defaults, ...(saved as Partial<T> | undefined), ...(local ?? {}) }) as T, [defaults, saved, local]);
  const currentRef = useRef(current);
  currentRef.current = current;
  const defaultsRef = useRef(defaults);
  defaultsRef.current = defaults;
  const set = useCallback(
    (patch: Partial<T>) => {
      const next = { ...currentRef.current, ...patch };
      currentRef.current = next;
      setLocal(next);
      const defs = defaultsRef.current;
      const stored = Object.fromEntries(Object.entries(next).filter(([k, v]) => defs[k] !== v));
      void saveWidgets({ prefsFor: id, prefs: JSON.stringify(stored) });
    },
    [id, saveWidgets],
  );
  return [current, set];
}

const s = stylex.create({
  positioner: {
    zIndex: 60,
    outline: "none",
  },
  popup: {
    width: 260,
    display: "flex",
    flexDirection: "column",
    gap: 2,
    paddingTop: 10,
    paddingBottom: 8,
    paddingLeft: 8,
    paddingRight: 8,
    borderRadius: radii.lg,
    backgroundColor: colors.float,
    boxShadow: colors.shadowFloat,
    fontFamily: fonts.sans,
    outline: "none",
    transformOrigin: "var(--transform-origin)",
    transitionProperty: "opacity, transform",
    transitionDuration: "140ms",
    transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
  },
  popupHidden: {
    opacity: 0,
    transform: "scale(0.96)",
  },
  title: {
    margin: 0,
    paddingLeft: 6,
    paddingRight: 6,
    paddingBottom: 6,
    fontSize: 12,
    fontWeight: 500,
    color: colors.muted,
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 36,
    paddingLeft: 6,
    paddingRight: 4,
    fontSize: 13,
    color: colors.fg,
  },
  rowLabel: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  rowHint: {
    fontSize: 12,
    color: colors.muted,
  },
  seg: {
    display: "inline-flex",
    flexShrink: 0,
    padding: 2,
    gap: 2,
    borderRadius: radii.sm,
    backgroundColor: colors.control,
  },
  segBtn: {
    height: 24,
    minWidth: 32,
    paddingLeft: 8,
    paddingRight: 8,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: "transparent",
    color: { default: colors.muted, ":hover": colors.fg },
    fontFamily: fonts.sans,
    fontSize: 12,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
  },
  segOn: {
    backgroundColor: colors.segActive,
    color: colors.fg,
    boxShadow: "0 1px 2px rgba(0,0,0,0.08)",
  },
  switch: {
    position: "relative",
    flexShrink: 0,
    width: 30,
    height: 18,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.pill,
    backgroundColor: colors.surface3,
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: "140ms",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.fg}` },
    outlineOffset: 2,
  },
  switchOn: {
    backgroundColor: colors.fg,
  },
  thumb: {
    position: "absolute",
    top: 2,
    left: 2,
    width: 14,
    height: 14,
    borderRadius: radii.pill,
    backgroundColor: colors.inset,
    boxShadow: "0 1px 2px rgba(0,0,0,0.2)",
    transitionProperty: "transform",
    transitionDuration: "160ms",
    transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
  },
  thumbOn: {
    transform: "translateX(12px)",
  },
  sep: {
    height: 1,
    marginTop: 4,
    marginBottom: 4,
    marginLeft: 6,
    marginRight: 6,
    backgroundColor: colors.separator,
  },
});

/** The options button in a widget's header and the small panel it opens. */
export function WidgetSettings({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger aria-label={title} title={title} {...stylex.props(g.iconBtn)}>
        <Settings2 size={14} strokeWidth={1.8} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={6} {...stylex.props(s.positioner)}>
          <Popover.Popup
            className={(state) =>
              stylex.props(s.popup, (state.transitionStatus === "starting" || state.transitionStatus === "ending") && s.popupHidden).className ?? ""
            }
          >
            <Popover.Title {...stylex.props(s.title)}>{title}</Popover.Title>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function SettingSep() {
  return <div role="separator" {...stylex.props(s.sep)} />;
}

/** A choice between a few values, as a segmented control. */
export function SettingChoice<V extends string | number>({
  label,
  hint,
  value,
  options,
  onChange,
}: {
  label: string;
  hint?: string;
  value: V;
  options: Array<{ value: V; label: string }>;
  onChange: (value: V) => void;
}) {
  return (
    <div {...stylex.props(s.row)}>
      <span {...stylex.props(s.rowLabel)}>
        {label}
        {hint ? <span {...stylex.props(s.rowHint)}>{hint}</span> : null}
      </span>
      <ToggleGroup
        aria-label={label}
        value={[String(value)]}
        onValueChange={(next) => {
          const picked = options.find((o) => String(o.value) === next[0]);
          if (picked) onChange(picked.value);
        }}
        {...stylex.props(s.seg)}
      >
        {options.map((o) => (
          <Toggle key={String(o.value)} value={String(o.value)} {...stylex.props(s.segBtn, String(o.value) === String(value) && s.segOn)}>
            {o.label}
          </Toggle>
        ))}
      </ToggleGroup>
    </div>
  );
}

/** An on/off option. */
export function SettingSwitch({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label {...stylex.props(s.row)}>
      <span {...stylex.props(s.rowLabel)}>
        {label}
        {hint ? <span {...stylex.props(s.rowHint)}>{hint}</span> : null}
      </span>
      <Switch.Root checked={checked} onCheckedChange={(v) => onChange(v)} {...stylex.props(s.switch, checked && s.switchOn)}>
        <Switch.Thumb {...stylex.props(s.thumb, checked && s.thumbOn)} />
      </Switch.Root>
    </label>
  );
}
