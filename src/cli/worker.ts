import { CliError } from "@bunizao/cli-kit/errors";

import type { Env, UnicornConfig } from "./config";

// Kernel Operations (changes, briefs, memory, plans) need D1, so they always run in the Worker
// (ADR-0054 item 3). The CLI reaches them as an MCP client: the Door at /mcp with MCP_TOKEN for
// what an agent may do, the operator surface at /mcp/admin with ADMIN_TOKEN for what only the
// owner may (ADR-0030). It never keeps a copy of what it reads.

export interface WorkerTarget {
  url: string;
  token: string;
  adminToken?: string;
}

export function workerTarget(env: Env, config: UnicornConfig): WorkerTarget | undefined {
  const url = env.UNICORN_URL?.trim() || config.worker?.url;
  const token = env.UNICORN_TOKEN?.trim() || config.worker?.token;
  const adminToken = env.UNICORN_ADMIN_TOKEN?.trim() || config.worker?.adminToken;
  return url && token ? { url: url.replace(/\/+$/, ""), token, ...(adminToken ? { adminToken } : {}) } : undefined;
}

export function requireWorker(target: WorkerTarget | undefined): WorkerTarget {
  if (!target) {
    throw new CliError("auth", "This command talks to your unicorn Worker, and none is linked.", "Run `unicorn auth login worker`, or `unicorn setup` to deploy one.");
  }
  return target;
}

export function requireAdmin(target: WorkerTarget | undefined): WorkerTarget & { adminToken: string } {
  const linked = requireWorker(target);
  if (!linked.adminToken) {
    throw new CliError("auth", "This command changes your Worker, which needs its ADMIN_TOKEN.", "Run `unicorn auth login worker --admin`.");
  }
  return linked as WorkerTarget & { adminToken: string };
}

export interface ToolResult {
  text: string;
  structured: unknown;
}

export interface WorkerSession {
  listTools(): Promise<{ name: string; description?: string }[]>;
  call(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  close(): Promise<void>;
}

export async function openWorker(target: WorkerTarget, fetchImpl?: typeof fetch, surface: "door" | "admin" = "door"): Promise<WorkerSession> {
  const bearer = surface === "admin" ? target.adminToken : target.token;
  const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
    import("@modelcontextprotocol/sdk/client/index.js"),
    import("@modelcontextprotocol/sdk/client/streamableHttp.js"),
  ]);
  const client = new Client({ name: "unicorn-cli", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(`${target.url}${surface === "admin" ? "/mcp/admin" : "/mcp"}`), {
    requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
  try {
    await client.connect(transport);
  } catch (error) {
    const message = (error as Error).message ?? String(error);
    if (/401|403|unauthori[sz]ed|invalid_token/i.test(message)) {
      throw new CliError("auth", `The Worker at ${new URL(target.url).host} refused the token.`, surface === "admin" ? "Run `unicorn auth login worker --admin` again with the Worker's ADMIN_TOKEN." : "Run `unicorn auth login worker` again with the Worker's MCP_TOKEN.");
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

/** The Worker's plain HTTP operator routes (/sync, /schedule, /health), bearer ADMIN_TOKEN. */
export async function workerHttp(target: WorkerTarget, path: string, init: { method?: string; admin?: boolean } = {}, fetchImpl: typeof fetch = fetch): Promise<{ status: number; body: unknown }> {
  const host = new URL(target.url).host;
  let response: Response;
  try {
    response = await fetchImpl(`${target.url}${path}`, {
      method: init.method ?? "GET",
      headers: init.admin ? { Authorization: `Bearer ${target.adminToken}` } : {},
    });
  } catch (error) {
    throw new CliError("network", `Could not reach the Worker at ${host}: ${(error as Error).message}`);
  }
  if (response.status === 401 || response.status === 403) {
    throw new CliError("auth", `The Worker at ${host} refused the admin token.`, "Run `unicorn auth login worker --admin` again with the Worker's ADMIN_TOKEN.");
  }
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON: keep the text.
  }
  if (response.status >= 500 && response.status !== 503) throw new CliError("upstream", `The Worker at ${host} answered ${response.status}.`);
  return { status: response.status, body };
}
