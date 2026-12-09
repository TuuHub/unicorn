import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

// Runs claude-plugin/hooks/session-memory.mjs the way Claude Code runs a SessionStart hook, with a
// fake door on node:http.

const execFileAsync = promisify(execFile);
const SCRIPT = path.resolve(__dirname, "../claude-plugin/hooks/session-memory.mjs");

async function withServer(handler: (req: IncomingMessage, res: ServerResponse) => void, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function reply(res: ServerResponse, result: unknown) {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
}

const SNAPSHOT = "Session started Wed 2026-12-09 16:27 Australia/Melbourne (UTC+11:00).\n\n# Memory snapshot (as of …)\n\nUSER PROFILE\n- [m_00000001] Second-year IT student";

describe("session-memory SessionStart hook", () => {
  it("asks the door for the snapshot and adds it as context", async () => {
    let seen: any;
    await withServer(
      (req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
          seen = JSON.parse(body);
          reply(res, { content: [{ type: "text", text: SNAPSHOT }], structuredContent: {} });
        });
      },
      async (url) => {
        const { stdout } = await execFileAsync("node", [SCRIPT], { env: { ...process.env, CLAUDE_PLUGIN_OPTION_URL: url, CLAUDE_PLUGIN_OPTION_TOKEN: "t" }, timeout: 6000 });
        expect(seen.params).toEqual({ name: "get_memory", arguments: { snapshot: true } });
        const parsed = JSON.parse(stdout);
        expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
        expect(parsed.hookSpecificOutput.additionalContext).toContain("Second-year IT student");
        expect(parsed.hookSpecificOutput.additionalContext).toContain("16:27 Australia/Melbourne");
      },
    );
  });

  it("stays silent on a tool error or a reply that is not a snapshot", async () => {
    for (const result of [{ isError: true, content: [{ type: "text", text: "Error (x): y" }] }, { content: [{ type: "text", text: "something else" }] }]) {
      await withServer(
        (req, res) => {
          req.resume();
          req.on("end", () => reply(res, result));
        },
        async (url) => {
          const { stdout } = await execFileAsync("node", [SCRIPT], { env: { ...process.env, CLAUDE_PLUGIN_OPTION_URL: url, CLAUDE_PLUGIN_OPTION_TOKEN: "t" }, timeout: 6000 });
          expect(stdout.trim()).toBe("");
        },
      );
    }
  });

  it("stays silent and calls nothing when the plugin is not configured", async () => {
    const { stdout } = await execFileAsync("node", [SCRIPT], { env: { ...process.env, CLAUDE_PLUGIN_OPTION_URL: "", CLAUDE_PLUGIN_OPTION_TOKEN: "" }, timeout: 6000 });
    expect(stdout.trim()).toBe("");
  });
});
