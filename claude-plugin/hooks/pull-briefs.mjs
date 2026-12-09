#!/usr/bin/env node
// SessionStart hook: pulls unread briefs AND live agent memory from the unicorn
// door in parallel and surfaces them as additionalContext, so every session
// (including clients that drop MCP `instructions`, or sessions resumed/cleared
// without re-initializing MCP) starts knowing both what changed and who the
// student is.
//
// Must never add friction to `claude` startup: a single shared 3-second timeout
// across both requests, partial-failure resilience (if one RPC fails, the other
// still surfaces), and completely silent (exit 0, no stdout) on any error,
// missing config, or empty state.
//
// Talks to the door over MCP streamable HTTP with stateless JSON-RPC
// `tools/call` requests for `get_briefs` and `get_memory`. Handles both plain
// JSON bodies and SSE-framed replies.
//
// Config comes from the plugin's userConfig (url, token), exported to this
// process as CLAUDE_PLUGIN_OPTION_URL / CLAUDE_PLUGIN_OPTION_TOKEN.

const TIMEOUT_MS = 3000;
const MAX_TITLES = 5;
const MAX_MEMORY_CHARS = 6000;
const MEMORY_ORDER = ["user", "notes", "corrections", "term"];

async function main() {
  const url = process.env.CLAUDE_PLUGIN_OPTION_URL;
  const token = process.env.CLAUDE_PLUGIN_OPTION_TOKEN;
  if (!url || !token) return; // plugin not configured yet — stay silent

  const endpoint = `${url.replace(/\/+$/, "")}/mcp`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let briefsResult;
  let memoryResult;
  try {
    [briefsResult, memoryResult] = await Promise.allSettled([
      callDoorTool(endpoint, token, 1, "get_briefs", { unreadOnly: true, limit: MAX_TITLES }, controller.signal),
      callDoorTool(endpoint, token, 2, "get_memory", {}, controller.signal),
    ]);
  } finally {
    clearTimeout(timer);
  }

  const sections = [];
  if (briefsResult?.status === "fulfilled") {
    const briefsText = formatBriefsContext(briefsResult.value);
    if (briefsText) sections.push(briefsText);
  }
  if (memoryResult?.status === "fulfilled") {
    const memoryText = formatMemoryContext(memoryResult.value);
    if (memoryText) sections.push(memoryText);
  }

  if (sections.length === 0) return;

  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: sections.join("\n\n"),
      },
    }),
  );
}

async function callDoorTool(endpoint, token, id, name, args, signal) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    }),
    signal,
  });
  if (!response.ok) return null;
  const text = await response.text();
  return parseRpcResponse(response.headers.get("content-type") ?? "", text);
}

function formatBriefsContext(rpc) {
  const briefs = rpc?.result?.structuredContent?.briefs;
  if (!Array.isArray(briefs) || briefs.length === 0) return null;

  const titles = briefs.slice(0, MAX_TITLES).map((brief) => `- ${brief.title}`);
  return [
    `You have ${briefs.length} unread unicorn brief(s):`,
    ...titles,
    "Call get_briefs for details.",
  ].join("\n");
}

function formatMemoryContext(rpc) {
  const structured = rpc?.result?.structuredContent;
  const views = structured?.memory;
  const rejections = Array.isArray(structured?.undoneByUser) ? structured.undoneByUser : [];
  if (!Array.isArray(views) || views.length === 0) return null;

  const byTarget = new Map();
  for (const view of views) {
    if (view && typeof view.target === "string" && Array.isArray(view.entries)) {
      byTarget.set(view.target, view);
    }
  }

  // Only surface memory when at least one writable store (or panel undo log) has content,
  // so cold-start users stay quiet until onboarding completes (their unread brief surfaces instead).
  const hasPersonalMemory =
    ["user", "notes", "corrections"].some((target) => (byTarget.get(target)?.entries?.length ?? 0) > 0) ||
    rejections.length > 0;
  if (!hasPersonalMemory) return null;

  const blocks = ["# Unicorn memory (live at session start)"];
  for (const target of MEMORY_ORDER) {
    const view = byTarget.get(target);
    if (!view || view.entries.length === 0) continue;
    const title = typeof view.title === "string" && view.title ? view.title : target.toUpperCase();
    const lines = view.entries.map((entry) => `- ${String(entry).replace(/^-\s*/, "").replace(/\n/g, "\n  ")}`);
    blocks.push(`## ${title}\n${lines.join("\n")}`);
  }

  const undoneLines = rejections.flatMap((rej) => {
    const where = `${rej.target ?? "memory"}, ${String(rej.at ?? "").slice(0, 10)}`;
    const dropped = Array.isArray(rej.dropped) ? rej.dropped : [];
    const restored = Array.isArray(rej.restored) ? rej.restored : [];
    return [
      ...dropped.map((entry) => `- ${where}: an agent added "${clip(String(entry), 160)}"; the user took it out.`),
      ...restored.map((entry) => `- ${where}: an agent removed "${clip(String(entry), 160)}"; the user put it back.`),
    ];
  });
  if (undoneLines.length > 0) {
    blocks.push(`## UNDONE BY THE USER — do not re-apply without asking\n${undoneLines.slice(0, 8).join("\n")}`);
  }

  const rendered = blocks.join("\n\n");
  return rendered.length > MAX_MEMORY_CHARS ? `${rendered.slice(0, MAX_MEMORY_CHARS - 1)}…` : rendered;
}

function clip(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Parses either a plain JSON body or an SSE-framed one ("data: <json>" lines)
// into the JSON-RPC response object, or null if nothing usable was found.
function parseRpcResponse(contentType, text) {
  if (contentType.includes("text/event-stream")) {
    const dataLines = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim());
    for (const line of dataLines.reverse()) {
      try {
        return JSON.parse(line);
      } catch {
        // a keepalive comment or partial frame isn't JSON — keep looking
      }
    }
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

main().catch(() => {
  // Never let an unhandled rejection surface as a Claude Code error.
});
