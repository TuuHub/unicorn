#!/usr/bin/env node
// SessionStart hook: pulls unread briefs from the unicorn door and surfaces their titles as
// additionalContext, so a session starts already knowing what changed. Silent (exit 0, no
// stdout) on any error or missing config: a slow or misconfigured Worker must look exactly like
// "nothing to report", never like a hang or a broken session.

import { callDoorTool, emitContext } from "./door-rpc.mjs";

const TIMEOUT_MS = 3000;
const MAX_TITLES = 5;

async function main() {
  const result = await callDoorTool("get_briefs", { unreadOnly: true, limit: MAX_TITLES, summaryOnly: true }, TIMEOUT_MS);
  const briefs = result?.structuredContent?.briefs;
  if (!Array.isArray(briefs) || briefs.length === 0) return;

  const titles = briefs.slice(0, MAX_TITLES).map((brief) => `- ${brief.title}`);
  emitContext("SessionStart", [`You have ${briefs.length} unread unicorn brief(s):`, ...titles, "Call get_briefs for details."].join("\n"));
}

main().catch(() => {
  // Never let an unhandled rejection surface as a Claude Code error.
});
