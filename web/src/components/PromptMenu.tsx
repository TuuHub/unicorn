"use client";

import React, { useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Check, ChevronDown, ChevronRight, Copy, Sparkles } from "lucide-react";
import { ClientLogo } from "@/components/ClientLogo";
import { ASK_APPS, askApp, copyText, openInApp, openedNote } from "@/lib/ask-apps";
import { usePanelActions, usePanelSelector } from "@/store/PanelProvider";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii, text } from "@/styles/tokens.stylex";
import type { AskClient } from "@/types";

// One way to hand a prompt to the student's chat app, everywhere in the panel. The button opens
// the app they chose as their default in one click; with no default, or from the chevron, a menu
// offers ChatGPT, Claude, Gemini and Copy, and lets them make one the default.

const s = stylex.create({
  wrap: {
    display: "inline-flex",
    alignItems: "stretch",
    maxWidth: "100%",
    gap: 1,
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    height: 28,
    paddingLeft: 9,
    paddingRight: 9,
    borderWidth: 0,
    borderTopLeftRadius: radii.sm,
    borderBottomLeftRadius: radii.sm,
    borderTopRightRadius: 0,
    borderBottomRightRadius: 0,
    backgroundColor: { default: colors.control, ":hover": colors.controlHover },
    color: colors.fg2,
    fontFamily: fonts.sans,
    fontSize: text.caption,
    fontWeight: 500,
    cursor: "pointer",
    transitionProperty: "background-color, color",
    transitionDuration: "120ms",
  },
  chipMore: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 24,
    height: 28,
    padding: 0,
    borderWidth: 0,
    borderTopRightRadius: radii.sm,
    borderBottomRightRadius: radii.sm,
    backgroundColor: { default: colors.control, ":hover": colors.controlHover },
    color: colors.muted,
    cursor: "pointer",
  },
  btnMain: {
    borderTopRightRadius: 0,
    borderBottomRightRadius: 0,
  },
  btnMore: {
    width: 32,
    paddingLeft: 0,
    paddingRight: 0,
    justifyContent: "center",
    borderTopLeftRadius: 0,
    borderBottomLeftRadius: 0,
  },
  label: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  icon: {
    flexShrink: 0,
    color: colors.muted,
  },
  positioner: {
    zIndex: 60,
    outline: "none",
  },
  popup: {
    minWidth: 220,
    padding: 4,
    borderRadius: radii.md,
    backgroundColor: colors.float,
    boxShadow: colors.shadowFloat,
    outline: "none",
  },
  item: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    minHeight: 30,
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
  itemOn: {
    backgroundColor: colors.control,
  },
  grow: {
    flex: 1,
  },
  hint: {
    fontSize: text.caption,
    color: colors.muted,
  },
  separator: {
    height: 1,
    marginBlock: 4,
    marginInline: 4,
    backgroundColor: colors.separator,
  },
  groupLabel: {
    paddingTop: 4,
    paddingBottom: 2,
    paddingLeft: 8,
    fontSize: text.caption,
    color: colors.muted,
  },
});

const itemClass = (state: { highlighted: boolean }) => stylex.props(s.item, state.highlighted && s.itemOn).className ?? "";

/** A line with no prompt of its own still goes out naming the connector, so the app uses it. */
function wrapLine(line: string, pass: boolean): string {
  const connector = pass
    ? "Use my Unicorn connector (Moodle, Ed and OnTrack in one place: changes, fetch, search, act)."
    : "Use my Unicorn connector (it has my synced units, deadlines, forum posts, plans and memory).";
  return `${line}\n\n${connector} Use only what Unicorn shows; if something is missing or unclear, say so instead of guessing.`;
}

/** The whole prompt behind a chip's line, from the panel's prompt library. */
export function usePromptFor(line: string, prompt?: string): string {
  const libraryPrompt = usePanelSelector((st) => st.data?.meta.prompts?.[line]);
  const pass = usePanelSelector((st) => Boolean(st.data?.meta.pass));
  return prompt ?? libraryPrompt ?? wrapLine(line, pass);
}

export function PromptButton({
  label,
  prompt,
  variant = "chip",
  icon,
  onOpened,
}: {
  label: React.ReactNode;
  prompt: string;
  variant?: "chip" | "button";
  /** The button's own icon; the default app's logo by default. */
  icon?: React.ReactNode;
  onOpened?: (note: string) => void;
}) {
  const askClient = usePanelSelector((st) => st.data?.meta.askClient ?? null);
  const { pushToast, saveAskClient } = usePanelActions();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const current = askApp(askClient);
  // The onboarding button always names an app; a chip with no default asks which.
  const direct = current ?? (variant === "button" ? ASK_APPS[0]! : null);

  const say = (note: string) => (onOpened ? onOpened(note) : pushToast(note));
  const go = (app: (typeof ASK_APPS)[number]) => {
    openInApp(app, prompt);
    say(openedNote(app));
  };
  const copy = async () => {
    if (await copyText(prompt)) say("Prompt copied. Paste it into a new chat in any app and send.");
  };
  const setDefault = (id: AskClient | null) => void saveAskClient(id);

  const main =
    variant === "chip" ? (
      <button
        type="button"
        onClick={() => (direct ? go(direct) : setOpen(true))}
        title={direct ? `Open in ${direct.label}` : "Ask your agent this in ChatGPT, Claude or Gemini, or copy it"}
        {...stylex.props(s.chip)}
      >
        {direct ? <ClientLogo actorId={direct.id} size={13} /> : <Sparkles size={12} strokeWidth={1.7} {...stylex.props(s.icon)} />}
        <span {...stylex.props(s.label)}>{label}</span>
      </button>
    ) : (
      <button type="button" onClick={() => go(direct!)} title={`Opens ${direct!.label} in a new tab with the prompt${direct!.prefills ? "" : " copied"}`} {...stylex.props(ui.btn, ui.btnSecondary, s.btnMain)}>
        {icon ?? <ClientLogo actorId={direct!.id} size={15} />}
        {label ?? `Open in ${direct!.label}`}
      </button>
    );

  return (
    <div ref={anchor} {...stylex.props(s.wrap)}>
      {main}
      <BaseMenu.Root open={open} onOpenChange={setOpen}>
        <BaseMenu.Trigger aria-label="Other apps, copy, or your default app" title="Other apps, copy, or your default app" {...stylex.props(variant === "chip" ? s.chipMore : [ui.btn, ui.btnSecondary, s.btnMore])}>
          <ChevronDown size={variant === "chip" ? 13 : 14} aria-hidden />
        </BaseMenu.Trigger>
        <BaseMenu.Portal>
          <BaseMenu.Positioner anchor={anchor} align="start" sideOffset={6} {...stylex.props(s.positioner)}>
            <BaseMenu.Popup {...stylex.props(s.popup)}>
              {ASK_APPS.map((app) => (
                <BaseMenu.Item key={app.id} onClick={() => go(app)} className={itemClass}>
                  <ClientLogo actorId={app.id} size={14} />
                  <span {...stylex.props(s.grow)}>Open in {app.label}</span>
                  {current?.id === app.id ? <span {...stylex.props(s.hint)}>Default</span> : null}
                </BaseMenu.Item>
              ))}
              <BaseMenu.Item onClick={() => void copy()} className={itemClass}>
                <Copy size={14} aria-hidden {...stylex.props(s.icon)} />
                <span {...stylex.props(s.grow)}>Copy prompt</span>
              </BaseMenu.Item>
              <BaseMenu.Separator {...stylex.props(s.separator)} />
              <BaseMenu.SubmenuRoot>
                <BaseMenu.SubmenuTrigger className={itemClass}>
                  <span {...stylex.props(s.grow)}>Open in one click</span>
                  <span {...stylex.props(s.hint)}>{current ? current.label : "Ask each time"}</span>
                  <ChevronRight size={13} aria-hidden {...stylex.props(s.icon)} />
                </BaseMenu.SubmenuTrigger>
                <BaseMenu.Portal>
                  <BaseMenu.Positioner alignOffset={-4} sideOffset={4} {...stylex.props(s.positioner)}>
                    <BaseMenu.Popup {...stylex.props(s.popup)}>
                      <div {...stylex.props(s.groupLabel)}>Your prompts open in</div>
                      <BaseMenu.RadioGroup value={current?.id ?? "ask"} onValueChange={(v: string) => setDefault(v === "ask" ? null : (v as AskClient))}>
                        {[{ id: "ask", label: "Ask each time" }, ...ASK_APPS].map((opt) => (
                          <BaseMenu.RadioItem key={opt.id} value={opt.id} closeOnClick className={itemClass}>
                            {opt.id === "ask" ? <span style={{ width: 14 }} /> : <ClientLogo actorId={opt.id} size={14} />}
                            <span {...stylex.props(s.grow)}>{opt.label}</span>
                            <BaseMenu.RadioItemIndicator>
                              <Check size={13} aria-hidden />
                            </BaseMenu.RadioItemIndicator>
                          </BaseMenu.RadioItem>
                        ))}
                      </BaseMenu.RadioGroup>
                    </BaseMenu.Popup>
                  </BaseMenu.Positioner>
                </BaseMenu.Portal>
              </BaseMenu.SubmenuRoot>
            </BaseMenu.Popup>
          </BaseMenu.Positioner>
        </BaseMenu.Portal>
      </BaseMenu.Root>
    </div>
  );
}
