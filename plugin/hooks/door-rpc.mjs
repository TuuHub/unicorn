// Shared by the plugin's hooks: one JSON-RPC `tools/call` to the unicorn door over MCP
// streamable HTTP. The door is stateless and answers with plain JSON, so no `initialize`
// handshake is needed, but a compliant MCP HTTP server may still frame the reply as one SSE
// event, so both forms are parsed.
//
// A hook must never add friction to Claude Code: every failure (no config, network error,
// timeout, non-200, unparsable body) resolves to null, and the caller stays silent.
//
// Config comes from the plugin's userConfig (url, token), exported to hook processes as
// CLAUDE_PLUGIN_OPTION_URL / CLAUDE_PLUGIN_OPTION_TOKEN.

/** The door's JSON-RPC `result` for one tool call, or null on any failure. */
export async function callDoorTool(name, args, timeoutMs) {
  const url = process.env.CLAUDE_PLUGIN_OPTION_URL;
  const token = process.env.CLAUDE_PLUGIN_OPTION_TOKEN;
  if (!url || !token) return null; // plugin not configured yet

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${url.replace(/\/+$/, "")}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const rpc = parseRpcResponse(response.headers.get("content-type") ?? "", await response.text());
    if (!rpc?.result || rpc.result.isError) return null;
    return rpc.result;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Parses a plain JSON body or an SSE-framed one ("data: <json>" lines) into the JSON-RPC response. */
export function parseRpcResponse(contentType, text) {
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

/** Prints a hook's additionalContext in the shape Claude Code reads from stdout. */
export function emitContext(hookEventName, additionalContext) {
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext } }));
}
