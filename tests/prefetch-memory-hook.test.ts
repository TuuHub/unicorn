import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = path.resolve(__dirname, "../claude-plugin/hooks/prefetch-memory.mjs");

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

async function withServer(handler: Handler, run: (baseUrl: string) => Promise<void>): Promise<void> {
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

function runHook(stdin: string, env: Record<string, string>): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("node", [SCRIPT], { env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", () => resolve({ stdout, stderr }));
    child.stdin.end(stdin);
  });
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => resolve(body));
  });
}

describe("prefetch-memory UserPromptSubmit hook", () => {
  it("injects only high-confidence or stale memory hits as additionalContext", async () => {
    let seenArgs: Record<string, unknown> = {};
    await withServer(
      (req, res) => {
        readBody(req).then((body) => {
          const rpc = JSON.parse(body);
          seenArgs = rpc.params.arguments;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpc.id,
              result: {
                structuredContent: {
                  results: [
                    { relevance: 0.9, item: { id: "m_11111111", content: "FIT2004 exam is closed book", stale: null } },
                    { relevance: 0.2, item: { id: "m_22222222", content: "Low-signal noise", stale: null } },
                    { relevance: 0.3, item: { id: "m_33333333", content: "FIT2004 A2 plan", stale: { type: "deadline.changed" } } },
                  ],
                },
              },
            }),
          );
        });
      },
      async (url) => {
        const { stdout } = await runHook(JSON.stringify({ prompt: "What are the rules for the FIT2004 exam?" }), {
          CLAUDE_PLUGIN_OPTION_URL: url,
          CLAUDE_PLUGIN_OPTION_TOKEN: "tok",
        });
        expect(seenArgs).toMatchObject({ course: "FIT2004", limit: 3, passive: true });
        const parsed = JSON.parse(stdout);
        expect(parsed.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
        expect(parsed.hookSpecificOutput.additionalContext).toContain("m_11111111");
        expect(parsed.hookSpecificOutput.additionalContext).toContain("MAY BE STALE");
        expect(parsed.hookSpecificOutput.additionalContext).not.toContain("Low-signal noise");
      },
    );
  });

  it("sends nothing when the message names no unit code", async () => {
    let calls = 0;
    await withServer(
      (_req, res) => {
        calls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      },
      async (url) => {
        for (const prompt of ["Refactor the billing module and rotate the api key", "why does http2 fail on port8080 with es2020 and utf8?", "see PR123 and RFC9457"]) {
          const { stdout } = await runHook(JSON.stringify({ prompt }), { CLAUDE_PLUGIN_OPTION_URL: url, CLAUDE_PLUGIN_OPTION_TOKEN: "tok" });
          expect(stdout.trim()).toBe("");
        }
        expect(calls).toBe(0);
      },
    );
  });

  it("stays silent when unconfigured or prompt is too short", async () => {
    const { stdout } = await runHook(JSON.stringify({ prompt: "hi" }), {
      CLAUDE_PLUGIN_OPTION_URL: "http://127.0.0.1:9",
      CLAUDE_PLUGIN_OPTION_TOKEN: "tok",
    });
    expect(stdout.trim()).toBe("");
  });
});
