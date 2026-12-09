#!/usr/bin/env node
// UserPromptSubmit hook: proactively prefetches high-confidence matching memories from the
// unicorn door whenever the user's message names a unit code or specific keywords, so the
// agent starts the turn already holding relevant course rules and MAY BE STALE alerts without
// relying on it remembering to call memory_search first.
//
// Strict safety invariants:
//   - Hard 1.5s timeout; silent (exit 0, no stdout) on any missing config, error, or low-signal hit.
//   - Injects at most 3 entries with relevance >= 0.65 (or stale != null) to avoid context pollution.

const TIMEOUT_MS = 1500;
const MAX_HITS = 3;
const MIN_RELEVANCE = 0.65;
const COURSE_RE = /\b([A-Z]{2,4}\d{3,4}[A-Z]?)\b/i;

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
        // ignore keepalives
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

async function main() {
  const url = process.env.CLAUDE_PLUGIN_OPTION_URL;
  const token = process.env.CLAUDE_PLUGIN_OPTION_TOKEN;
  if (!url || !token) return;

  const prompt = extractPrompt(await readStdin());
  if (prompt.length < 4) return;

  const courseMatch = prompt.match(COURSE_RE);
  const course = courseMatch ? courseMatch[1].toUpperCase() : undefined;
  const query = prompt.slice(0, 160);

  const endpoint = `${url.replace(/\/+$/, "")}/mcp`;
  const requestBody = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "memory_search",
      arguments: { query, ...(course ? { course } : {}), limit: MAX_HITS },
    },
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
      },
      body: requestBody,
      signal: controller.signal,
    });
  } catch {
    return;
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) return;
  let text;
  try {
    text = await response.text();
  } catch {
    return;
  }

  const rpc = parseRpcResponse(response.headers.get("content-type") ?? "", text);
  const results = rpc?.result?.structuredContent?.results;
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
  const context = ["Relevant unicorn memory for this message:", ...lines].join("\n");
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context } }));
}

main().catch(() => {
  // Never surface a hook error in Claude Code.
});
