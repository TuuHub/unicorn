"use client";

import React from "react";

export type TaskStatusKind = "overdue" | "soon" | "upcoming" | "done";
export type EventGlyphKind = "deadline.changed" | "grade.changed" | "notice.posted" | "item.added" | "brief" | "default";

/**
 * Linear-inspired crisp 14px vector status rings — gives every row unmistakable structure
 * without noisy colored dots or pill badges.
 */
/** Overdue, due within 48 hours, later, or handed in. */
export function dueStatus(dueAt: string | null, handedIn: boolean, nowMs: number): TaskStatusKind {
  if (handedIn) return "done";
  if (!dueAt) return "upcoming";
  const diffMs = Date.parse(dueAt) - nowMs;
  if (diffMs < 0) return "overdue";
  if (diffMs <= 48 * 3_600_000) return "soon";
  return "upcoming";
}

export function StatusRing({ status, size = 14 }: { status: TaskStatusKind; size?: number }) {
  if (status === "overdue") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }} aria-hidden="true">
        <circle cx="8" cy="8" r="6.25" stroke="#dc2626" strokeWidth="1.5" fill="rgba(220,38,38,0.10)" />
        <path d="M8 4.8v3.6" stroke="#dc2626" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="8" cy="11.1" r="0.85" fill="#dc2626" />
      </svg>
    );
  }
  if (status === "done") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }} aria-hidden="true">
        <circle cx="8" cy="8" r="6.5" fill="#16a34a" />
        <path d="M5.2 8.2 7.1 10.1 10.9 6.1" stroke="#ffffff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (status === "soon") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }} aria-hidden="true">
        <circle cx="8" cy="8" r="6.25" stroke="#ea580c" strokeWidth="1.4" />
        <path d="M8 3.6A4.4 4.4 0 0 1 12.4 8 4.4 4.4 0 0 1 8 12.4Z" fill="#ea580c" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }} aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" stroke="#9ca3af" strokeWidth="1.4" strokeDasharray="2.4 2.2" />
    </svg>
  );
}

/** Crisp 14px event icon for Inbox & Changes feeds. */
export function EventGlyph({ type, size = 14 }: { type: string; size?: number }) {
  if (type === "grade.changed") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }} aria-hidden="true">
        <circle cx="8" cy="8" r="6.25" stroke="#16a34a" strokeWidth="1.4" fill="rgba(22,163,74,0.08)" />
        <path d="M5.4 8.2 7.1 9.9 10.7 6.3" stroke="#16a34a" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (type === "deadline.changed") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }} aria-hidden="true">
        <circle cx="8" cy="8" r="6.25" stroke="#ea580c" strokeWidth="1.4" fill="rgba(234,88,12,0.08)" />
        <path d="M8 4.8v3.3l2.2 1.3" stroke="#ea580c" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (type === "notice.posted") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }} aria-hidden="true">
        <rect x="2.2" y="2.8" width="11.6" height="9" rx="2.4" stroke="#5e6ad2" strokeWidth="1.35" fill="rgba(94,106,210,0.08)" />
        <path d="M5.2 6.5h5.6M5.2 9h3.4" stroke="#5e6ad2" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }
  if (type === "brief") {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }} aria-hidden="true">
        <path d="M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6Z" stroke="#5e6ad2" strokeWidth="1.35" strokeLinejoin="round" fill="rgba(94,106,210,0.10)" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }} aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" stroke="#858a96" strokeWidth="1.35" />
      <circle cx="8" cy="8" r="2.1" fill="#858a96" />
    </svg>
  );
}
