"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { AnimatePresence, motion } from "motion/react";
import { AlertCircle, Check } from "lucide-react";
import { EASE_OUT } from "@/lib/motion";
import { usePanel } from "@/store/PanelProvider";
import { colors, radii, text, leading } from "@/styles/tokens.stylex";

const s = stylex.create({
  host: {
    position: "fixed",
    right: 20,
    bottom: 20,
    zIndex: 95,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: 8,
    pointerEvents: "none",
  },
  toast: {
    pointerEvents: "auto",
    display: "flex",
    alignItems: "center",
    gap: 9,
    maxWidth: "min(400px, calc(100vw - 32px))",
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 10,
    paddingRight: 12,
    borderRadius: radii.md,
    backgroundColor: colors.float,
    color: colors.fg,
    boxShadow: colors.shadowFloat,
    fontSize: text.small,
    fontWeight: 500,
    lineHeight: leading.small,
  },
  toastError: {
    backgroundColor: colors.dangerSoft,
    color: colors.dangerText,
  },
  dot: {
    display: "grid",
    placeItems: "center",
    width: 18,
    height: 18,
    borderRadius: radii.pill,
    backgroundColor: colors.fg,
    color: colors.surface,
    flexShrink: 0,
  },
  dotSuccess: {
    backgroundColor: colors.success,
    color: "#ffffff",
  },
  dotError: {
    backgroundColor: colors.danger,
    color: "#ffffff",
  },
  action: {
    height: 22,
    paddingLeft: 8,
    paddingRight: 8,
    marginLeft: 2,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: {
      default: colors.control,
      ":hover": colors.controlHover,
    },
    color: colors.fg,
    fontSize: text.caption,
    fontWeight: 500,
    cursor: "pointer",
  },
});

export function ToastStack() {
  const { toasts, dismissToast } = usePanel();
  return (
    <div {...stylex.props(s.host)} aria-live="polite" role="status">
      <AnimatePresence mode="popLayout">
        {toasts.map((toast) => (
          <motion.div
            key={toast.id}
            layout
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.96 }}
            transition={{ duration: 0.2, ease: EASE_OUT }}
            {...stylex.props(s.toast, toast.tone === "error" && s.toastError)}
          >
            <span
              {...stylex.props(
                s.dot,
                toast.tone === "success" && s.dotSuccess,
                toast.tone === "error" && s.dotError,
              )}
              aria-hidden="true"
            >
              {toast.tone === "error" ? <AlertCircle size={11} strokeWidth={2.2} /> : <Check size={11} strokeWidth={2.4} />}
            </span>
            <span>{toast.message}</span>
            {toast.actionLabel && toast.onAction ? (
              <button
                type="button"
                onClick={() => {
                  dismissToast(toast.id);
                  toast.onAction?.();
                }}
                {...stylex.props(s.action)}
              >
                {toast.actionLabel}
              </button>
            ) : null}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
