#!/usr/bin/env node
// SessionStart hook: puts the unicorn memory snapshot (the user's local time, profile, standing
// rules, units and notes) into the session's context.
//
// The door already sends the snapshot at the end of its MCP server instructions, but Claude Code
// keeps only the first 2,048 characters of those, and SOUL.md alone is longer: without this hook
// a Claude Code session would start knowing nothing about the user.
//
// Claude Code caps each hook's additionalContext at 10,000 characters and swaps anything longer
// for a file path and a 2,000-character preview, which the model does not read on its own. A
// term of notes is larger than that, so hooks.json runs this script once per part
// (`session-memory.mjs <part> <parts>`): every run fetches the same snapshot, cuts it at line
// boundaries into chunks under the cap, and prints only its own chunk. Each string is measured
// on its own, so the parts together carry the whole snapshot. Silent on any failure, like every
// hook in this plugin.

import { callDoorTool, emitContext } from "./door-rpc.mjs";

const TIMEOUT_MS = 3000;
// Under Claude Code's 10,000-character cap, with room for the part header.
export const CHUNK_CHARS = 9_000;

/** Cuts text at line boundaries into chunks of at most `max` characters (a longer line is clipped). */
export function chunkLines(text, max) {
  const chunks = [];
  let current = "";
  for (const raw of text.split("\n")) {
    const line = raw.length > max ? `${raw.slice(0, max - 1)}…` : raw;
    if (current && current.length + 1 + line.length > max) {
      chunks.push(current);
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function parsePart(argv) {
  const part = Number.parseInt(argv[2] ?? "1", 10);
  const parts = Number.parseInt(argv[3] ?? "1", 10);
  return Number.isInteger(part) && Number.isInteger(parts) && part >= 1 && parts >= part ? { part, parts } : { part: 1, parts: 1 };
}

async function main() {
  const { part, parts } = parsePart(process.argv);
  const result = await callDoorTool("get_memory", { snapshot: true }, TIMEOUT_MS);
  const text = Array.isArray(result?.content) ? result.content.find((item) => item?.type === "text")?.text : null;
  if (typeof text !== "string" || !text.includes("# Memory snapshot")) return;
  const chunks = chunkLines(text, CHUNK_CHARS);
  const mine = chunks[part - 1];
  if (!mine) return;
  const left = part === parts && chunks.length > parts ? chunks.slice(parts).join("\n").split("\n").filter((line) => line.startsWith("- [")).length : 0;
  const header =
    part === 1
      ? `unicorn memory for this user (from the unicorn MCP server; already loaded, no need to call get_memory)${chunks.length > 1 ? `, part 1 of ${Math.min(chunks.length, parts)}` : ""}:`
      : `unicorn memory for this user, continued (part ${part} of ${Math.min(chunks.length, parts)}):`;
  const footer = left ? `\n(${left} more entries not shown here: memory_search({query}) finds them.)` : "";
  emitContext("SessionStart", `${header}\n\n${mine}${footer}`);
}

main().catch(() => {
  // Never let an unhandled rejection surface as a Claude Code error.
});
