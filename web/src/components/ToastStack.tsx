"use client";

import React from "react";
import * as stylex from "@stylexjs/stylex";
import { AlertCircle, Check } from "lucide-react";
import { usePanelToasts } from "@/store/PanelProvider";
import { colors, radii, text, leading } from "@/styles/tokens.stylex";

const s = stylex.create({
  host: {
    position: "fixed",
    right: "max(20px, env(safe-area-inset-right))",
    bottom: "max(20px, env(safe-area-inset-bottom))",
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
    animationName: "unicorn-toast-in",
    animationDuration: "180ms",
    animationTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)",
    animationFillMode: "both",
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
  const { toasts, dismissToast } = usePanelToasts();
  return (
    <div {...stylex.props(s.host)} aria-live="polite" role="status">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role={toast.tone === "error" ? "alert" : undefined}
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
        </div>
      ))}
    </div>
  );
}
