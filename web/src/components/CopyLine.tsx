"use client";

import React, { useEffect, useRef, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { ui } from "@/styles/primitives";
import { colors, fonts, radii, text } from "@/styles/tokens.stylex";

const s = stylex.create({
  line: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    paddingTop: 5,
    paddingBottom: 5,
    paddingLeft: 14,
    paddingRight: 5,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
    marginTop: 8,
    marginBottom: 8,
  },
  code: {
    flex: 1,
    minWidth: 0,
    fontFamily: fonts.mono,
    fontSize: text.small,
    overflowX: "auto",
    whiteSpace: "nowrap",
    scrollbarWidth: "none",
  },
  prefix: { opacity: 0.5 },
});

export function CopyButton({ value, label = "Copy", what }: { value: string; label?: string; what?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => window.clearTimeout(timer.current ?? undefined), []);
  const copy = () =>
    void navigator.clipboard?.writeText(value).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current ?? undefined);
      timer.current = window.setTimeout(() => setCopied(false), 1400);
    });
  return (
    <button type="button" onClick={copy} aria-label={what ? `Copy ${what}` : undefined} {...stylex.props(ui.btn, ui.btnSecondary, ui.btnSm)}>
      {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      <span>{copied ? "Copied" : label}</span>
    </button>
  );
}

/** Something to copy. A secret stays hidden until asked for, so it never ends up in a screenshot. */
export function CopyLine({ value, prefix, secret = false, what }: { value: string; prefix?: string; secret?: boolean; what: string }) {
  const [shown, setShown] = useState(!secret);
  return (
    <div {...stylex.props(s.line)}>
      <code {...stylex.props(s.code)} aria-label={what}>
        {prefix ? <span {...stylex.props(s.prefix)}>{prefix}</span> : null}
        {shown ? value : "•".repeat(28)}
      </code>
      {secret ? (
        <button type="button" onClick={() => setShown((v) => !v)} aria-pressed={shown} {...stylex.props(ui.btn, ui.btnGhost, ui.btnSm)}>
          {shown ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
          <span>{shown ? "Hide" : "Show"}</span>
        </button>
      ) : null}
      <CopyButton value={value} what={what} />
    </div>
  );
}
