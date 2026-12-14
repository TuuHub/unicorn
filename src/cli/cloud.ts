import { CliError } from "@bunizao/cli-kit/errors";

import type { Env, UnicornConfig } from "./config";

// Kernel Operations (changes, briefs, memory, plans) need D1, so they always run in the Worker
// (ADR-0054 item 3). The CLI reaches them as an MCP client of the Worker's /mcp with the
// MCP_TOKEN bearer, and prints the tool's structured result.

export interface CloudTarget {
  url: string;
  token: string;
}

export function cloudTarget(env: Env, config: UnicornConfig): CloudTarget | undefined {
  const url = env.UNICORN_URL?.trim() || config.cloud?.url;
  const token = env.UNICORN_TOKEN?.trim() || config.cloud?.token;
  return url && token ? { url: url.replace(/\/+$/, ""), token } : undefined;
}

export function requireCloud(target: CloudTarget | undefined): CloudTarget {
  if (!target) {
    throw new CliError("auth", "This command reads your unicorn Worker, and none is linked.", "Run `unicorn auth cloud --url https://your-worker.workers.dev` with your MCP_TOKEN, or `unicorn setup` to deploy one.");
  }
  return target;
}

export interface ToolResult {
  text: string;
  structured: unknown;
}

export interface CloudSession {
  listTools(): Promise<{ name: string; description?: string }[]>;
  call(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  close(): Promise<void>;
}

export async function openCloud(target: CloudTarget, fetchImpl?: typeof fetch): Promise<CloudSession> {
  const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
    import("@modelcontextprotocol/sdk/client/index.js"),
    import("@modelcontextprotocol/sdk/client/streamableHttp.js"),
  ]);
  const client = new Client({ name: "unicorn-cli", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(`${target.url}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${target.token}` } },
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
  try {
    await client.connect(transport);
  } catch (error) {
    const message = (error as Error).message ?? String(error);
    if (/401|403|unauthori[sz]ed|invalid_token/i.test(message)) {
      throw new CliError("auth", `The Worker at ${new URL(target.url).host} refused the token.`, "Run `unicorn auth cloud` again with the Worker's MCP_TOKEN.");
    }
    throw new CliError("network", `Could not reach the Worker at ${new URL(target.url).host}: ${message}`);
  }
  return {
    async listTools() {
      const { tools } = await client.listTools();
      return tools.map((tool) => ({ name: tool.name, ...(tool.description ? { description: tool.description } : {}) }));
    },
    async call(name, args) {
      const result = await client.callTool({ name, arguments: args });
      const text = (Array.isArray(result.content) ? result.content : [])
        .filter((part): part is { type: "text"; text: string } => (part as { type?: string }).type === "text")
        .map((part) => part.text)
        .join("\n");
      if (result.isError) throw new CliError("upstream", text || `${name} failed on the Worker.`);
      return { text, structured: result.structuredContent ?? text };
    },
    close: () => client.close(),
  };
}
