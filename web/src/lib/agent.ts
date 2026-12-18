import type { AgentAction, AgentActMode, AgentLogEntry } from "@/types";

export const SITE_NAMES: Record<string, string> = { moodle: "Moodle", ed: "Ed", ontrack: "OnTrack" };

/** What each action does, in the student's words, for the permissions page. */
export const ACTION_COPY: Record<AgentAction, { label: string; about: string; site: string }> = {
  submit: { label: "Hand in work", about: "Submit a Moodle assignment, an OnTrack task or an Ed quiz.", site: "Moodle, OnTrack, Ed" },
  post: { label: "Start an Ed thread", about: "A new question or post in a unit's forum, as you.", site: "Ed" },
  reply: { label: "Reply on Ed", about: "An answer or comment on someone's thread, as you.", site: "Ed" },
  comment: { label: "Message your tutor", about: "A comment on an OnTrack task.", site: "OnTrack" },
  answer: { label: "Answer quiz questions", about: "Save choices on an Ed quiz slide, without submitting.", site: "Ed" },
  set_status: { label: "Change task status", about: "Mark an OnTrack task as working on it or need help.", site: "OnTrack" },
  mark_read: { label: "Mark lessons read", about: "Tick Ed lessons and slides as read.", site: "Ed" },
};

export const MODE_OPTIONS: Array<{ value: AgentActMode; label: string; about: string }> = [
  { value: "allow", label: "After you say yes in chat", about: "The agent shows you a preview and asks first." },
  { value: "approve", label: "Only after you approve here", about: "It waits on this panel until you approve it." },
  { value: "block", label: "Never", about: "The agent is told to leave it to you." },
];

const DONE: Record<string, string> = {
  submit: "Handed in",
  post: "Posted a thread",
  reply: "Replied",
  comment: "Messaged the tutor",
  answer: "Answered a quiz question",
  set_status: "Changed a task's status",
  mark_read: "Marked lessons read",
};

const WANTS: Record<string, string> = {
  submit: "Hand in",
  post: "Post a thread",
  reply: "Reply",
  comment: "Message the tutor",
  answer: "Answer a quiz question",
  set_status: "Change a task's status",
  mark_read: "Mark lessons read",
};

function where(entry: AgentLogEntry): string {
  const site = entry.source ? SITE_NAMES[entry.source] ?? entry.source : null;
  return [site ? `on ${site}` : null, entry.unit ? `in ${entry.unit}` : null].filter(Boolean).join(" ");
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The one line a log row reads as. */
export function sentence(entry: AgentLogEntry): string {
  const place = where(entry);
  if (entry.kind === "wake") {
    const items = Array.isArray(entry.args?.items) ? entry.args.items.length : 0;
    const what = entry.tool === "assignment.new" ? "a new assessment" : "an assessment change";
    return items > 1 ? `Woke your agent for ${items} assessment changes` : `Woke your agent for ${what}`;
  }
  if (entry.kind === "act") {
    const action = entry.action ?? entry.tool;
    if (entry.status === "pending") return `Wants to ${(WANTS[action] ?? action).toLowerCase()} ${place}`.trim();
    if (entry.status === "preview") return `Drafted: ${(WANTS[action] ?? action).toLowerCase()} ${place}`.trim();
    if (entry.status === "blocked") return `Tried to ${(WANTS[action] ?? action).toLowerCase()} ${place}`.trim();
    if (entry.status === "rejected") return `You said no: ${(WANTS[action] ?? action).toLowerCase()} ${place}`.trim();
    if (entry.status === "error" || entry.status === "failed") return `Couldn't ${(WANTS[action] ?? action).toLowerCase()} ${place}`.trim();
    return `${DONE[action] ?? action} ${place}`.trim();
  }
  if (entry.tool === "search") return `Searched for “${str(entry.args?.query) ?? "…"}”${entry.args?.unit ? ` in ${String(entry.args.unit)}` : ""}`;
  if (entry.tool === "changes") return "Checked what changed";
  if (entry.tool === "file") return "Opened a file";
  if (entry.tool === "fetch") return entry.path === "/" ? "Looked at your units" : `Read ${entry.path ?? "a page"}`;
  return `Read ${entry.tool.replace(/^(moodle|ed|ontrack)_/, "").replace(/_/g, " ")} ${place}`.trim();
}

/** The words the agent wrote, if any: what the student most wants to see before approving. */
export function writtenText(entry: AgentLogEntry): { title: string | null; body: string | null; files: Array<{ name: string; bytes: number }> } {
  const args = entry.args ?? {};
  const files = Array.isArray(args.attachments)
    ? (args.attachments as Array<{ name?: unknown; bytes?: unknown }>).map((file) => ({ name: String(file.name ?? "file"), bytes: Number(file.bytes ?? 0) }))
    : Array.isArray(args.files)
      ? (args.files as unknown[]).map((name) => ({ name: String(name), bytes: 0 }))
      : [];
  return {
    title: str(args.title),
    body: str(args.body) ?? str(args.message) ?? str(args.text) ?? str(args.comment),
    files,
  };
}

/** The other fields, for the detail view. */
export function otherFields(entry: AgentLogEntry): Array<[string, string]> {
  const skip = new Set(["title", "body", "message", "text", "comment", "attachments", "files", "confirm", "items", "since", "dry_run"]);
  return Object.entries(entry.args ?? {})
    .filter(([key, value]) => !skip.has(key) && value !== null && value !== undefined && value !== "")
    .map(([key, value]) => [key.replace(/_/g, " "), typeof value === "string" ? value : JSON.stringify(value)]);
}

export function bytes(n: number): string {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Where a path opens on the panel, for paths that have a page here. */
export function panelHref(path: string | null): string | null {
  if (!path) return null;
  const unit = path.match(/^\/([A-Za-z]{3,4}\d{4})(?:\/|$)/);
  if (unit) return `/panel/units/?code=${encodeURIComponent(unit[1].toUpperCase())}`;
  const thread = path.match(/^\/ed\/threads\/(\d+)/);
  if (thread) return `/panel/ed/?id=${thread[1]}`;
  return null;
}

export const URL_PATTERN = /https?:\/\/[^\s)<>"'\]]+/g;

export async function postAgent<T>(path: string, fields: Record<string, string>): Promise<T & { ok: boolean; error?: string }> {
  try {
    const res = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-unicorn-ajax": "1", accept: "application/json" },
      body: new URLSearchParams(fields).toString(),
    });
    return (await res.json()) as T & { ok: boolean; error?: string };
  } catch {
    return { ok: false, error: "Couldn't reach Unicorn. Check your connection and try again." } as T & { ok: boolean; error?: string };
  }
}
