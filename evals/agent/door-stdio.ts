// Real stdio MCP server wrapping Unicorn's eval World + ablation conditions (C0-C3, KW_*).
// Spawned by `agy` via `.agents/plugins/unicorn-eval/mcp_config.json` in an isolated trial dir.
//
// Env vars:
//   UNICORN_EVAL_DB          Required. Path to persistent SQLite DB file for this trial.
//   UNICORN_EVAL_TRACE       Required. Path to NDJSON file logging every MCP tool call.
//   UNICORN_EVAL_BEFORE_MEM  Optional. Path to JSON file where initial memory snapshot is written.
//   UNICORN_EVAL_CONDITION   Optional. C0 (default) | C1 | C2 | C3 | KW_NO_TOOLS | KW_NO_SOUL_MEM.
//   UNICORN_EVAL_PROFILE     Optional. known (default) | cold.
//   UNICORN_EVAL_SEED_JSON   Optional. Path to JSON MemorySeed file for Session-2 carryover/oracle.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { textOf } from "../support/door";
import { buildWorld, readMemorySnapshotMap, type MemorySeed, type Profile } from "../support/world";
import {
  isMemoryWriteTool,
  parseCondition,
  shouldStripNudge,
  stripMemoryNudge,
  transformInstructions,
  transformTools,
} from "./conditions";

async function main(): Promise<void> {
  const dbPath = process.env.UNICORN_EVAL_DB;
  const tracePath = process.env.UNICORN_EVAL_TRACE;
  if (!dbPath || !tracePath) {
    throw new Error("door-stdio requires UNICORN_EVAL_DB and UNICORN_EVAL_TRACE env vars");
  }

  const condition = parseCondition(process.env.UNICORN_EVAL_CONDITION);
  const profile = (process.env.UNICORN_EVAL_PROFILE === "cold" ? "cold" : "known") as Profile;
  const seedPath = process.env.UNICORN_EVAL_SEED_JSON;
  const memorySeed = seedPath ? (JSON.parse(readFileSync(seedPath, "utf8")) as MemorySeed) : undefined;

  const world = await buildWorld({ profile, dbPath, memorySeed });

  if (process.env.UNICORN_EVAL_BEFORE_MEM) {
    const before = await readMemorySnapshotMap(world.db);
    writeFileSync(process.env.UNICORN_EVAL_BEFORE_MEM, JSON.stringify(before, null, 2));
  }

  const instructions = transformInstructions(world.instructions, condition);
  const proxy = new Server(
    { name: "unicorn-door", version: "0.3.0" },
    {
      capabilities: {
        tools: {},
        prompts: {},
        resources: {},
      },
      ...(instructions ? { instructions } : {}),
    },
  );

  proxy.setRequestHandler(ListToolsRequestSchema, async () => {
    const listed = await world.client.listTools();
    return {
      tools: transformTools(listed.tools, condition),
    };
  });

  proxy.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    const ts = Date.now();

    if (condition === "KW_NO_TOOLS" && isMemoryWriteTool(name)) {
      const errText = `Error: Tool ${name} is disabled in KW_NO_TOOLS calibration condition.`;
      appendFileSync(
        tracePath,
        `${JSON.stringify({ ts, name, input: args, isError: true, preview: errText })}\n`,
      );
      return {
        isError: true,
        content: [{ type: "text", text: errText }],
      };
    }

    try {
      const result = await world.client.callTool({ name, arguments: args });
      let content = Array.isArray(result.content)
        ? result.content.map((entry) => {
            if (
              shouldStripNudge(condition) &&
              entry &&
              typeof entry === "object" &&
              (entry as { type?: string }).type === "text" &&
              typeof (entry as { text?: unknown }).text === "string"
            ) {
              return { ...entry, text: stripMemoryNudge((entry as { text: string }).text) };
            }
            return entry;
          })
        : result.content;

      const text = textOf({ ...result, content } as Parameters<typeof textOf>[0]);
      const isError = result.isError === true;
      appendFileSync(
        tracePath,
        `${JSON.stringify({ ts, name, input: args, isError, preview: text.slice(0, 400) })}\n`,
      );
      return {
        ...result,
        content,
      };
    } catch (error) {
      const errText = `Error: ${error instanceof Error ? error.message : String(error)}`;
      appendFileSync(
        tracePath,
        `${JSON.stringify({ ts, name, input: args, isError: true, preview: errText.slice(0, 400) })}\n`,
      );
      return {
        isError: true,
        content: [{ type: "text", text: errText }],
      };
    }
  });

  proxy.setRequestHandler(ListPromptsRequestSchema, async () => {
    return await world.client.listPrompts();
  });

  proxy.setRequestHandler(GetPromptRequestSchema, async (request) => {
    return await world.client.getPrompt({
      name: request.params.name,
      arguments: request.params.arguments,
    });
  });

  proxy.setRequestHandler(ListResourcesRequestSchema, async () => {
    return await world.client.listResources();
  });

  proxy.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    return await world.client.readResource({ uri: request.params.uri });
  });

  const transport = new StdioServerTransport();
  await proxy.connect(transport);

  const cleanup = async () => {
    try {
      await proxy.close();
    } catch {}
    try {
      await world.close();
    } catch {}
    process.exit(0);
  };
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
