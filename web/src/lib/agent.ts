import type { AgentAction, AgentActMode, AgentLogEntry } from "@/types";

export const SITE_NAMES: Record<string, string> = { moodle: "Moodle", ed: "Ed", ontrack: "OnTrack" };

/** What each action does, in the student's words, for the permissions page. */
export const ACTION_COPY: Record<AgentAction, { label: string; about: string; site: string }> = {
  submit: { label: "Hand in work", about: "Submit a Moodle assignment, an OnTrack task or an Ed quiz. Saving a Moodle draft doesn't count.", site: "Moodle, OnTrack, Ed" },
  post: { label: "Start an Ed thread", about: "A new question or post in a unit's forum, as you.", site: "Ed" },
  reply: { label: "Reply on Ed", about: "An answer or comment on someone's thread, as you.", site: "Ed" },
  comment: { label: "Message your tutor", about: "A comment on an OnTrack task.", site: "OnTrack" },
  answer: { label: "Answer quiz questions", about: "Save choices on an Ed quiz slide, without submitting.", site: "Ed" },
  set_status: { label: "Change task status", about: "Mark an OnTrack task as working on it or need help.", site: "OnTrack" },
  mark_read: { label: "Mark lessons read", about: "Tick Ed lessons and slides as read.", site: "Ed" },
};

export const MODE_OPTIONS: Array<{ value: AgentActMode; label: string; about: string }> = [
  { value: "allow", label: "Without asking", about: "It happens at once. You see it in Activity." },
  { value: "approve", label: "Ask me first", about: "You get a question in your chat, or here if your chat can't show one." },
  { value: "block", label: "Never", about: "The agent is told to leave it to you." },
];

function where(entry: AgentLogEntry): string {
  const site = entry.source ? SITE_NAMES[entry.source] ?? entry.source : null;
  return [site ? `on ${site}` : null, entry.unit ? `in ${entry.unit}` : null].filter(Boolean).join(" ");
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** A path in the student's words: "FIT2004's grades", "the 5.1P task sheet in FIT2004". */
export function describePath(path: string | null): string {
  if (!path || path === "/") return "your units";
  const parts = path.split("/").filter(Boolean);
  const unit = /^[A-Z]{3,4}\d{4}$/.test(parts[0] ?? "") ? parts.shift()! : null;
  const site = parts[0] && SITE_NAMES[parts[0]] ? SITE_NAMES[parts.shift()!] : null;
  const rest = parts.join("/");
  const inUnit = unit ? ` in ${unit}` : "";
  if (path.startsWith("/panel/notes/")) return "a note on your panel";
  if (path === "/panel/notes") return "your notes";
  if (path.startsWith("/panel/plans")) return "your plan";
  if (path === "/panel") return "your panel";
  if (path.startsWith("/files/")) return "a stored file";
  if (!site && !rest) return unit ?? path;
  if (!site && rest === "grades") return `${unit}'s grades`;
  if (!site) return `${rest.replace(/\//g, " ")}${inUnit}`;
  if (site === "OnTrack" && parts.length >= 1) {
    const [task, part] = parts;
    if (!task) return `OnTrack${inUnit}`;
    if (task === "chats") return `OnTrack messages${inUnit}`;
    return `${part === "sheet" ? "the task sheet of " : part === "chat" ? "the tutor chat on " : part === "files" ? "the files of " : "task "}${task}${inUnit}`;
  }
  if (site === "Ed") {
    if (parts[0] === "threads") return parts[1] ? `an Ed thread${inUnit}` : `Ed threads${inUnit}`;
    if (parts[0] === "lessons") return parts[1] ? `an Ed lesson${inUnit}` : `Ed lessons${inUnit}`;
    if (parts[0] === "slides") return "an Ed quiz slide";
    return `Ed${inUnit}`;
  }
  if (site === "Moodle") {
    if (parts[0] === "items") return parts[1] ? "a Moodle page" : `Moodle${inUnit}`;
    if (parts[0] === "discussions") return "a Moodle forum post";
    return `Moodle${inUnit}`;
  }
  return `${site}${inUnit}`;
}

/** What the agent did, after its name: "replied on Ed in FIT2004". */
export function says(entry: AgentLogEntry): string {
  const place = where(entry);
  if (entry.kind === "wake") {
    const items = Array.isArray(entry.args?.items) ? entry.args.items.length : 0;
    return items > 1 ? `woke your agent for ${items} assessment changes` : entry.tool === "assignment.new" ? "woke your agent for a new assessment" : "woke your agent for an assessment change";
  }
  if (entry.kind === "act") {
    const action = entry.action ?? entry.tool;
    const panel = entry.path?.startsWith("/panel");
    if (panel) {
      if (entry.path!.startsWith("/panel/plans")) return entry.status === "preview" ? "drafted a plan for your panel" : "wrote your plan on the panel";
      if (action === "reply") return "answered your note";
      return entry.status === "preview" ? "drafted a note for your panel" : "put a note on your panel";
    }
    const verb = (VERB[action] ?? [action, action]) as [string, string];
    const what = `${place}`.trim();
    if (entry.status === "pending") return `wants to ${verb[0]} ${what}`.trim();
    if (entry.status === "preview") return `drafted: ${verb[0]} ${what}`.trim();
    if (entry.status === "blocked" || entry.status === "rejected") return `wanted to ${verb[0]} ${what}`.trim();
    if (entry.status === "error" || entry.status === "failed") return `tried to ${verb[0]} ${what}`.trim();
    return `${verb[1]} ${what}`.trim();
  }
  if (entry.tool === "search") return `searched for “${str(entry.args?.query) ?? "…"}”${entry.args?.unit ? ` in ${String(entry.args.unit)}` : ""}`;
  if (entry.tool === "changes") return "checked what changed";
  if (entry.tool === "file") return "opened a file";
  if (entry.tool === "fetch") return `read ${describePath(entry.path)}`;
  return `read ${entry.tool.replace(/^(moodle|ed|ontrack)_/, "").replace(/_/g, " ")} ${place}`.trim();
}

const VERB: Record<string, [string, string]> = {
  submit: ["hand in work", "handed in work"],
  post: ["post a thread", "posted a thread"],
  reply: ["reply", "replied"],
  comment: ["message the tutor", "messaged the tutor"],
  answer: ["answer a quiz question", "answered a quiz question"],
  set_status: ["change a task's status", "changed a task's status"],
  mark_read: ["mark lessons read", "marked lessons read"],
};

/** Who did it, for the bold name at the start of a line. */
export function actorName(entry: AgentLogEntry): string {
  if (entry.kind === "wake") return "Unicorn";
  return entry.actor ?? "Your agent";
}

/** The one line a log row reads as (used where there is no separate name). */
export function sentence(entry: AgentLogEntry): string {
  const text = `${actorName(entry)} ${says(entry)}`;
  return text;
}

/** The words the agent wrote, if any: what the student most wants to see before approving. */
export function writtenText(entry: AgentLogEntry): { title: string | null; body: string | null; files: Array<{ name: string; bytes: number }> } {
  const args = entry.args ?? {};
  const sent = Array.isArray(args.uploads) ? args.uploads : args.attachments;
  const files = Array.isArray(sent)
    ? (sent as Array<{ name?: unknown; bytes?: unknown }>).map((file) => ({ name: String(file.name ?? "file"), bytes: Number(file.bytes ?? 0) }))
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
  const skip = new Set(["title", "body", "message", "text", "comment", "attachments", "uploads", "files", "items", "since", "dry_run"]);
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
