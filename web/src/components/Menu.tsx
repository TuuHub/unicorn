"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { colors, fonts, radii, text, leading } from "@/styles/tokens.stylex";

const s = stylex.create({
  positioner: {
    zIndex: 60,
    outline: "none",
  },
  popup: {
    minWidth: 180,
    paddingTop: 4,
    paddingBottom: 4,
    paddingLeft: 4,
    paddingRight: 4,
    borderRadius: radii.md,
    backgroundColor: colors.float,
    boxShadow: colors.shadowFloat,
    outline: "none",
    transformOrigin: "var(--transform-origin)",
    transitionProperty: "opacity, transform",
    transitionDuration: "140ms",
    transitionTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
  },
  // Base UI marks the first and last frames; scaling from 0.96 keeps the popup anchored to its trigger.
  popupHidden: {
    opacity: 0,
    transform: "scale(0.96)",
  },
  item: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minHeight: 30,
    paddingTop: 4,
    paddingBottom: 4,
    paddingLeft: 8,
    paddingRight: 10,
    borderRadius: radii.sm,
    fontFamily: fonts.sans,
    fontSize: text.small,
    color: colors.fg,
    cursor: "default",
    userSelect: "none",
    outline: "none",
  },
  note: {
    paddingTop: 6,
    paddingBottom: 8,
    paddingLeft: 8,
    paddingRight: 10,
    marginBottom: 4,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.separator,
    fontFamily: fonts.sans,
    fontSize: text.caption,
    lineHeight: leading.caption,
    color: colors.muted,
    maxWidth: 260,
  },
  itemHighlighted: {
    backgroundColor: colors.control,
  },
  separator: {
    height: 1,
    marginBlock: 4,
    marginInline: 4,
    backgroundColor: colors.separator,
  },
});

export const Menu = BaseMenu.Root;

export function MenuTrigger(props: React.ComponentProps<typeof BaseMenu.Trigger>) {
  return <BaseMenu.Trigger {...props} />;
}

export function MenuPopup({
  children,
  align = "start",
  side = "bottom",
}: {
  children: React.ReactNode;
  align?: "start" | "center" | "end";
  side?: "top" | "bottom" | "left" | "right";
}) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner align={align} side={side} sideOffset={6} {...stylex.props(s.positioner)}>
        <BaseMenu.Popup
          className={(state) =>
            stylex.props(s.popup, (state.transitionStatus === "starting" || state.transitionStatus === "ending") && s.popupHidden)
              .className ?? ""
          }
        >
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

export function MenuItem({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <BaseMenu.Item
      onClick={onClick}
      className={(state) => stylex.props(s.item, state.highlighted && s.itemHighlighted).className ?? ""}
    >
      {children}
    </BaseMenu.Item>
  );
}

export function MenuSeparator() {
  return <BaseMenu.Separator {...stylex.props(s.separator)} />;
}

/** A line of context at the top of a menu, such as where its data came from. Not an item. */
export function MenuNote({ children }: { children: React.ReactNode }) {
  return (
    <div role="presentation" {...stylex.props(s.note)}>
      {children}
    </div>
  );
}
