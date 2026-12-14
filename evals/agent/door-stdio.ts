// Real stdio MCP server wrapping Unicorn's eval World + ablation conditions (C0-C3, KW_*).
// Spawned by `agy` via `.agents/plugins/<unique>/mcp_config.json` in an isolated trial dir.
//
// Env vars:
//   UNICORN_EVAL_DB          Required. Path to persistent SQLite DB file for this trial.
//   UNICORN_EVAL_TRACE       Required. Path to NDJSON file logging every MCP tool call.
//   UNICORN_EVAL_PREBUILT    Optional ("1"). Open pre-seeded DB instead of re-ingesting world.
//   UNICORN_EVAL_BEFORE_MEM  Optional. Path to JSON file where initial memory snapshot is written.
//   UNICORN_EVAL_CONDITION   Optional. C0 (default) | C1 | C2 | C3 | KW_NO_TOOLS | KW_NO_SOUL_MEM.
//   UNICORN_EVAL_PROFILE     Optional. known (default) | cold.
//   UNICORN_EVAL_SEED_JSON   Optional. Path to JSON MemorySeed file for Session-2 carryover/oracle.
//   UNICORN_EVAL_SHAPE       Optional. "six" serves the six-tool facade (evals/agent/six-door.ts)
//                            with its short instructions instead of the door's 22 tools and SOUL.md.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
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
import { D1BriefStore } from "../../src/briefs";
import { createDoorMcpServer, type DoorDeps } from "../../src/mcp/door";
import { D1DoorRepository } from "../../src/mcp/door-repository";
import { D1MemoryStore } from "../../src/memory";
import { D1SettingsRepository } from "../../src/settings";
import { textOf } from "../support/door";
import {
  buildWorld,
  openMigratedFileDb,
  readMemorySnapshotMap,
  WORLD_NOW,
  type MemorySeed,
  type Profile,
} from "../support/world";
import {
  isMemoryWriteTool,
  parseCondition,
  shouldStripNudge,
  stripMemoryNudge,
  transformInstructions,
  transformTools,
} from "./conditions";
import { SIX_TOOLS, SixDoor, sixInstructions } from "./six-door";

async function openWorldHandle(params: {
  dbPath: string;
  prebuilt: boolean;
  profile: Profile;
  memorySeed?: MemorySeed;
}): Promise<{ db: D1Database; client: Client; instructions: string; close: () => Promise<void> }> {
  if (!params.prebuilt) {
    return await buildWorld({ profile: params.profile, dbPath: params.dbPath, memorySeed: params.memorySeed });
  }
  const { db, closeSqlite } = await openMigratedFileDb(params.dbPath, false);
  const memory = new D1MemoryStore(db, () => WORLD_NOW);
  const briefs = new D1BriefStore(db, () => WORLD_NOW);
  const deps: DoorDeps = {
    briefs,
    memory,
    repo: new D1DoorRepository(db),
    settings: new D1SettingsRepository(db),
    schedulerStatus: async () => ({ running: true }),
    now: () => WORLD_NOW,
    db,
  };
  const server = await createDoorMcpServer(deps);
  const client = new Client({ name: "unicorn-eval", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    db,
    client,
    instructions: client.getInstructions() ?? "",
    close: async () => {
      await client.close();
      await server.close();
      closeSqlite();
    },
  };
}

async function main(): Promise<void> {
  const dbPath = process.env.UNICORN_EVAL_DB;
  const tracePath = process.env.UNICORN_EVAL_TRACE;
  if (!dbPath || !tracePath) {
    throw new Error("door-stdio requires UNICORN_EVAL_DB and UNICORN_EVAL_TRACE env vars");
  }

  const condition = parseCondition(process.env.UNICORN_EVAL_CONDITION);
  const profile = (process.env.UNICORN_EVAL_PROFILE === "cold" ? "cold" : "known") as Profile;
  const prebuilt = process.env.UNICORN_EVAL_PREBUILT === "1";
  const seedPath = process.env.UNICORN_EVAL_SEED_JSON;
  const memorySeed = seedPath ? (JSON.parse(readFileSync(seedPath, "utf8")) as MemorySeed) : undefined;

  const world = await openWorldHandle({ dbPath, prebuilt, profile, memorySeed });

  if (process.env.UNICORN_EVAL_BEFORE_MEM) {
    const before = await readMemorySnapshotMap(world.db);
    writeFileSync(process.env.UNICORN_EVAL_BEFORE_MEM, JSON.stringify(before, null, 2));
  }

  const six = process.env.UNICORN_EVAL_SHAPE === "six" ? new SixDoor(world.client, world.db) : null;
  const instructions = six ? await sixInstructions(world.client) : transformInstructions(world.instructions, condition);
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
    if (six) return { tools: SIX_TOOLS as unknown as Array<{ name: string; inputSchema: { type: "object" } }> };
    const listed = await world.client.listTools();
    return {
      tools: transformTools(listed.tools, condition),
    };
  });

  proxy.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    const ts = Date.now();

    if (six) {
      const res = await six.call(name, args);
      appendFileSync(tracePath, `${JSON.stringify({ ts, name, input: args, isError: res.isError, preview: res.text.slice(0, 400) })}\n`);
      return { isError: res.isError, content: [{ type: "text", text: res.text }] };
    }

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
      const content = Array.isArray(result.content)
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
    if (six) return { prompts: [] };
    return await world.client.listPrompts();
  });

  proxy.setRequestHandler(GetPromptRequestSchema, async (request) => {
    return await world.client.getPrompt({
      name: request.params.name,
      arguments: request.params.arguments,
    });
  });

  proxy.setRequestHandler(ListResourcesRequestSchema, async () => {
    if (six) return { resources: [] };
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
