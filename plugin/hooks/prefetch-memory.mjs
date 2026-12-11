#!/usr/bin/env node
// UserPromptSubmit hook: when the user's message names a unit code, prefetches matching memories
// from the unicorn door, so the agent starts the turn already holding that unit's rules and
// MAY BE STALE alerts without relying on it remembering to call memory_search first.
//
// What leaves this machine: nothing, unless the message names a unit code (FIT2004). Then the
// first 160 characters go to the user's own unicorn Worker as a passive search, which the Worker
// neither counts as a use of an entry nor keeps in its activity log. This hook runs in every
// project, so a message about anything else must never be sent.
//
// Strict safety invariants:
//   - Hard 1.5s timeout; silent (exit 0, no stdout) on any missing config, error, or low-signal hit.
//   - Injects at most 3 entries with relevance >= 0.65 (or stale != null) to avoid context pollution.

import { callDoorTool, emitContext } from "./door-rpc.mjs";

const TIMEOUT_MS = 1500;
const MAX_HITS = 3;
const MIN_RELEVANCE = 0.65;
// Upper case only, as unit codes are written; the same non-units the Worker ignores.
const COURSE_RE = /\b([A-Z]{2,4}\d{3,4}[A-Z]?)\b/g;
const NOT_A_UNIT = /^(?:HTTP|HTTPS|UTF|ISO|RFC|SHA|MD|AES|RSA|PORT|IPV|COVID|WIN|MAC|IOS|ES|PY|GPT|ARM|AMD|RTX|GTX|PR|ADR|CVE|TS|JS|ID|NO|V)\d/;

function unitCodeIn(prompt) {
  for (const match of prompt.matchAll(COURSE_RE)) {
    if (!NOT_A_UNIT.test(match[1])) return match[1];
  }
  return undefined;
}

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    if (process.stdin.isTTY) return resolve("");
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(""));
  });
}

function extractPrompt(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = JSON.parse(trimmed);
    if (typeof parsed?.prompt === "string") return parsed.prompt.trim();
    if (typeof parsed?.user_prompt === "string") return parsed.user_prompt.trim();
  } catch {
    return trimmed;
  }
  return "";
}

async function main() {
  const prompt = extractPrompt(await readStdin());
  if (prompt.length < 4) return;

  const course = unitCodeIn(prompt);
  if (!course) return;
  const query = prompt.slice(0, 160);

  const result = await callDoorTool("memory_search", { query, course, limit: MAX_HITS, passive: true }, TIMEOUT_MS);
  const results = result?.structuredContent?.results;
  if (!Array.isArray(results) || results.length === 0) return;

  const highSignal = results
    .filter((entry) => entry?.item && (Number(entry.relevance ?? 0) >= MIN_RELEVANCE || entry.item.stale))
    .slice(0, MAX_HITS);
  if (highSignal.length === 0) return;

  const lines = highSignal.map((entry) => {
    const item = entry.item;
    const stale = item.stale ? ` [MAY BE STALE: ${item.stale.type}]` : "";
    return `- [${item.id}] ${item.content}${stale}`;
  });
  emitContext("UserPromptSubmit", ["Relevant unicorn memory for this message:", ...lines].join("\n"));
}

main().catch(() => {
  // Never surface a hook error in Claude Code.
});
