import React from "react";
import { formatIn } from "@/lib/date";
import type { SerializedChange } from "@/types";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T/;

// One short, human phrase per change. Raw field values (ISO timestamps, JSON bodies) never reach
// the reader: a moved deadline shows both dates, a grade shows the new mark, an edit says "Edited".
export function describeChange(ch: SerializedChange, zone: string): React.ReactNode {
  const show = (v: unknown): string | null => {
    if (v == null) return null;
    if (typeof v === "number") return String(v);
    if (typeof v === "string") {
      if (ISO_DATE.test(v)) return formatIn(v, zone, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
      return v.length > 40 || v.startsWith("{") ? null : v;
    }
    if (typeof v === "object") {
      const obj = v as Record<string, unknown>;
      const picked = obj.grade ?? obj.dueAt ?? obj.state;
      return picked == null ? null : show(picked);
    }
    return null;
  };
  const before = show(ch.before);
  const after = show(ch.after);
  switch (ch.type) {
    case "deadline.changed": {
      // The new date is what matters; the old one stays one hover away.
      const short = (v: unknown) =>
        typeof v === "string" && ISO_DATE.test(v) ? formatIn(v, zone, { weekday: "short", day: "numeric", month: "short" }) : null;
      const to = short(ch.after) ?? short((ch.after as { dueAt?: unknown } | null)?.dueAt);
      return to ? <span title={before ? `Was ${before}` : undefined}>Moved to {to}</span> : "Deadline moved";
    }
    case "grade.changed":
      return after ? `Graded ${after}` : "Grade updated";
    case "notice.posted":
      return "New post";
    case "item.added":
      return `New ${ch.kind}`;
    case "item.archived":
      return "Removed";
    case "state.changed":
      return after ? after.charAt(0).toUpperCase() + after.slice(1) : "Status changed";
    case "content.changed":
      return "Edited";
    default:
      return null;
  }
}

/** The newest change to each item: a thread that was posted and then answered shows once. */
export function latestPerItem(changes: SerializedChange[]): SerializedChange[] {
  const seen = new Set<string>();
  return changes.filter((change) => {
    const key = `${change.source}:${change.itemId}`;
    return !seen.has(key) && seen.add(key);
  });
}
