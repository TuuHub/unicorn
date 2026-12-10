"use client";

import React, { useEffect, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { AnimatePresence, motion } from "motion/react";
import { Check, Copy, Sparkles } from "lucide-react";
import { ClientLogo } from "@/components/BrandMark";
import { EASE_OUT } from "@/lib/motion";
import { colors, fx, radii } from "@/styles/tokens.stylex";

const s = stylex.create({
  wrap: {
    position: "relative",
    display: "inline-flex",
    maxWidth: "100%",
  },
  // Quiet Linear ghost trigger (6px crisp corners, no puffy pill clutter)
  trigger: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    height: 28,
    paddingLeft: 9,
    paddingRight: 10,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: {
      default: colors.surface,
      ":hover": colors.segActive,
    },
    boxShadow: `${colors.shadowCard}, inset 0 1px 0 ${colors.edge}`,
    color: colors.fg2,
    fontSize: 12,
    fontWeight: 480,
    cursor: "pointer",
    maxWidth: "100%",
    transitionProperty: "background-color, border-color, color, transform",
    transitionDuration: "130ms",
    transform: {
      default: "none",
      ":active": "scale(0.98)",
    },
  },
  triggerOpen: {
    backgroundColor: colors.segActive,
    color: colors.fg,
  },
  label: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  menu: {
    position: "absolute",
    top: "calc(100% + 5px)",
    left: 0,
    zIndex: 40,
    minWidth: 192,
    padding: 4,
    borderRadius: radii.md,
    backgroundColor: colors.float,
    backdropFilter: fx.blurFloat,
    boxShadow: colors.shadowFloat,
    display: "flex",
    flexDirection: "column",
    gap: 1,
  },
  item: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    width: "100%",
    height: 30,
    paddingLeft: 8,
    paddingRight: 8,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.control,
    },
    color: colors.fg,
    fontSize: 12.5,
    textAlign: "left",
    cursor: "pointer",
    transitionProperty: "background-color",
    transitionDuration: "100ms",
  },
  iconMuted: {
    color: colors.muted,
    flexShrink: 0,
  },
});

export function AskChip({ line, align = "left" }: { line: string; align?: "left" | "center" }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const q = encodeURIComponent(line);
  const copy = () => {
    navigator.clipboard?.writeText(line).then(() => {
      setCopied(true);
      setTimeout(() => {
        setCopied(false);
        setOpen(false);
      }, 900);
    });
  };

  return (
    <div ref={ref} {...stylex.props(s.wrap)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        title="Ask your agent this in Claude or ChatGPT, or copy it"
        {...stylex.props(s.trigger, open && s.triggerOpen)}
      >
        <Sparkles size={12} strokeWidth={1.7} {...stylex.props(s.iconMuted)} />
        <span {...stylex.props(s.label)}>{line}</span>
      </button>
      <AnimatePresence>
        {open ? (
          <motion.div
            initial={{ opacity: 0, scale: 0.97, y: -3 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: -3 }}
            transition={{ duration: 0.12, ease: EASE_OUT }}
            role="menu"
            style={align === "center" ? { left: "50%", transform: "translateX(-50%)" } : undefined}
            {...stylex.props(s.menu)}
          >
            <a href={`https://claude.ai/new?q=${q}`} target="_blank" rel="noopener noreferrer" role="menuitem" onClick={() => setOpen(false)} {...stylex.props(s.item)}>
              <ClientLogo actorId="claude" size={13} />
              <span>Ask in Claude</span>
            </a>
            <a href={`https://chatgpt.com/?q=${q}`} target="_blank" rel="noopener noreferrer" role="menuitem" onClick={() => setOpen(false)} {...stylex.props(s.item)}>
              <ClientLogo actorId="chatgpt" size={13} />
              <span>Ask in ChatGPT</span>
            </a>
            <button type="button" role="menuitem" onClick={copy} {...stylex.props(s.item)}>
              {copied ? <Check size={12.5} {...stylex.props(s.iconMuted)} /> : <Copy size={12.5} {...stylex.props(s.iconMuted)} />}
              <span>{copied ? "Copied" : "Copy prompt"}</span>
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
