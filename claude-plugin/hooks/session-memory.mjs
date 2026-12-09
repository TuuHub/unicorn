#!/usr/bin/env node
// SessionStart hook: puts the unicorn memory snapshot (the user's local time, profile, standing
// rules, units and the most relevant notes) into the session's context.
//
// The door already sends the snapshot at the end of its MCP server instructions, but Claude Code
// keeps only the first 2,048 characters of those, and SOUL.md alone is longer: without this hook
// a Claude Code session would start knowing nothing about the user. Silent on any failure, like
// every hook in this plugin.

import { callDoorTool, emitContext } from "./door-rpc.mjs";

const TIMEOUT_MS = 3000;

async function main() {
  const result = await callDoorTool("get_memory", { snapshot: true }, TIMEOUT_MS);
  const text = Array.isArray(result?.content) ? result.content.find((part) => part?.type === "text")?.text : null;
  if (typeof text !== "string" || !text.includes("# Memory snapshot")) return;
  emitContext("SessionStart", `unicorn memory for this user (from the unicorn MCP server; already loaded, no need to call get_memory):\n\n${text}`);
}

main().catch(() => {
  // Never let an unhandled rejection surface as a Claude Code error.
});
