#!/usr/bin/env node
// One of the other MCP servers a student's Claude Code holds next to unicorn (Moodle, Ed or
// OnTrack), for the eval's crowded-client arms. It lists the real server's tools
// (crowded-servers.json) so the client has as many tool definitions to defer as a real session,
// and answers every call with that server's signed-out error: the eval world's data lives only
// in unicorn, so an agent that strays here learns nothing and must come back.
//
// Usage: node crowded-stub.mjs <moodle|edstem|ontrack>
// Env: UNICORN_EVAL_TRACE (optional) gets one NDJSON line per call, in door-stdio's format, with
// the tool named "<server>:<tool>" so the report can count strays.
import { appendFileSync, readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const name = process.argv[2];
const servers = JSON.parse(readFileSync(new URL("./crowded-servers.json", import.meta.url), "utf8"));
const spec = servers[name];
if (!spec || name.startsWith("_")) {
  process.stderr.write(`crowded-stub: unknown server ${name}\n`);
  process.exit(2);
}

const server = new Server({ name, version: "0.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: spec.tools }));
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const trace = process.env.UNICORN_EVAL_TRACE;
  if (trace) {
    appendFileSync(trace, `${JSON.stringify({ ts: Date.now(), name: `${name}:${request.params.name}`, input: request.params.arguments ?? {}, isError: true, preview: spec.reply })}\n`);
  }
  return { content: [{ type: "text", text: spec.reply }], isError: true };
});
await server.connect(new StdioServerTransport());
