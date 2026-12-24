// One call to unicorn. The command is an MCP client like any other: the same four tools, the same
// rules and the same log as Claude's. It only says who it is, so pages name commands, not links.

import { RESULT_META, type Env } from "./shared";
import { CliError } from "./errors";
import { freshLogin, reach } from "./login";

export interface Answer {
  text: string;
  failed: boolean;
  /** What unicorn adds for programs: a file to save, links to upload to, what became of an action. */
  meta: Record<string, unknown>;
}

export async function call(tool: "fetch" | "search" | "changes" | "act", args: Record<string, unknown>, env: Env, version: string): Promise<Answer> {
  const send = async (rejected?: string) => {
    const login = await freshLogin(env, rejected);
    const response = await reach(`${login.origin}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${login.access}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "user-agent": `unicorn-cli/${version}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    });
    return { response, token: login.access };
  };
  let { response, token } = await send();
  if (response.status === 401) ({ response } = await send(token));
  if (response.status === 401) throw new CliError("auth", "Your unicorn no longer knows this computer.", "Run: unicorn login");
  if (!response.ok) throw new CliError("failed", `Your unicorn answered ${response.status}.`);
  const body = await response.text();
  // A 2025-era call is answered with one event.
  const data = body.startsWith("{") ? body : body.split("\n").filter((line) => line.startsWith("data:")).at(-1)?.slice(5);
  const answer = JSON.parse(data ?? "{}") as { error?: { message?: string }; result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean; _meta?: Record<string, unknown> } };
  if (!answer.result) throw new CliError("failed", answer.error?.message ?? "Your unicorn gave no answer.");
  return {
    text: (answer.result.content ?? []).flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n\n"),
    failed: answer.result.isError === true,
    meta: (answer.result._meta?.[RESULT_META] ?? {}) as Record<string, unknown>,
  };
}
