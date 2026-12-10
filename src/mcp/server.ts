import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ItemEvent, JsonValue, StoredItem } from "../kernel/types";
import { estimateTokens, MEMORY_TOKEN_CAP, type MemoryNote } from "../memory";
import type { StoredPluginManifest } from "../plugins/declarative/store";
import { buildPublishPayload, browseTools, installTool, resolveToolsRepo } from "../tools/library";
import { ALLOWED_VIEWS, D1UserToolStore, toolErrorResult } from "../tools/user-tools";
import { registerSettingsTools, type AdminSettingsDeps } from "./admin-settings";

const READ_ONLY = { destructiveHint: false, readOnlyHint: true } as const;
const WRITE = { destructiveHint: false, readOnlyHint: false } as const;

export interface ItemQuery {
  source?: string;
  kind?: string;
  limit: number;
}

export interface UpcomingQuery {
  days: number;
  includeOverdue?: boolean;
  limit: number;
}

export interface EventQuery {
  since?: string;
  limit: number;
}

export interface UpcomingItem {
  source: string;
  itemId: string;
  title: string;
  dueAt: string;
  url?: string;
  facetType: string;
  capability: string;
}

export interface ItemRelation {
  id: string;
  type: string;
  fromSource: string;
  fromItemId: string;
  toSource: string;
  toItemId: string;
  metadata: JsonValue;
  confirmedAt: string;
}

export interface LinkItemsInput {
  type: string;
  fromSource: string;
  fromItemId: string;
  toSource: string;
  toItemId: string;
  metadata: JsonValue;
}

export interface McpRepository {
  find(source: string, itemId: string): Promise<StoredItem | null>;
  listItems(query: ItemQuery): Promise<StoredItem[]>;
  listUpcoming(query: UpcomingQuery): Promise<UpcomingItem[]>;
  listEvents(query: EventQuery): Promise<ItemEvent[]>;
  listRelations(type?: string): Promise<ItemRelation[]>;
  linkItems(input: LinkItemsInput): Promise<ItemRelation>;
  listPluginManifests(): Promise<StoredPluginManifest[]>;
  putPluginManifest(manifest: unknown, enabled: boolean): Promise<StoredPluginManifest>;
  listCorrections(): Promise<MemoryNote>;
  getSyncStatus(): Promise<JsonValue | null>;
}

// ADR-0030/0034: the operator surface. Agent-job and judgment-memory tools are
// gone (no model runs in the Worker); list_corrections replaces them with a
// read of the one memory domain that is still written (verbatim, zero-LLM).
// See ./door.ts for the client-facing server mounted at /mcp.
export interface AdminMcpDeps {
  // D1 handle for the ADR-0035 user-tool admin surface (describe_schema,
  // define_tool, list_tools, delete_tool, browse_tools, install_tool,
  // publish_tool). Optional so existing callers/tests that only exercise
  // the McpRepository-backed tools above don't need to touch D1 at all.
  db: D1Database;
  /** Settings and source switches for the unicorn CLI (`unicorn settings`, `unicorn sources`). */
  settings?: AdminSettingsDeps;
}

export function createAdminMcpServer(repository: McpRepository, deps?: AdminMcpDeps): McpServer {
  const server = new McpServer({ name: "unicorn-admin", version: "0.1.0" });
  if (deps?.settings) registerSettingsTools(server, deps.settings);

  server.registerTool(
    "list_items",
    {
      annotations: READ_ONLY,
      description:
        "List normalized items from every enabled source, newest first. Returns summaries without the raw source payload — use get_item for the full record. Built-in sources: 'campus-moodle' (kinds: course, assessment), 'campus-ed' (kinds: course, thread); declarative plugins use their manifest id. An unknown source or kind returns an empty list.",
      inputSchema: {
        source: z.string().trim().min(1).optional(),
        kind: z.string().trim().min(1).optional(),
        limit: z.number().int().positive().max(100).optional().default(20),
      },
    },
    async ({ source, kind, limit }) => {
      const items = await repository.listItems({ source, kind, limit });
      // Projection, not dump: strip raw payloads entirely and clip bodies (an Ed
      // thread body is unbounded prose). get_item returns the full record.
      return jsonResult(
        items.map(({ raw: _raw, ...item }) => ({
          ...item,
          ...(item.body && item.body.length > 280 ? { body: `${item.body.slice(0, 279)}…`, bodyTruncated: true } : {}),
        })),
      );
    },
  );

  server.registerTool(
    "get_item",
    {
      annotations: READ_ONLY,
      description: "Get one normalized item with its facets. Set includeRaw:true to also return the raw source payload.",
      inputSchema: {
        source: z.string().trim().min(1),
        itemId: z.string().trim().min(1),
        includeRaw: z.boolean().optional().default(false).describe("true to include the raw source payload (can be large)."),
        includeFacets: z.boolean().optional().default(true).describe("false to omit facets."),
      },
    },
    async ({ source, itemId, includeRaw, includeFacets }) => {
      const item = await repository.find(source, itemId);
      if (!item) return jsonResult(null);
      const { raw, facets, ...rest } = item;
      return jsonResult({
        ...rest,
        ...(includeFacets ? { facets } : {}),
        ...(includeRaw ? { raw } : {}),
      });
    },
  );

  server.registerTool(
    "list_upcoming",
    {
      annotations: READ_ONLY,
      description:
        "List items with due dates (assessments, deadlines) from now until `days` ahead. Set includeOverdue to also see recently missed deadlines (up to 30 days back).",
      inputSchema: {
        days: z.number().int().positive().max(365).optional().default(14),
        includeOverdue: z.boolean().optional().default(false),
        limit: z.number().int().positive().max(100).optional().default(20),
      },
    },
    async ({ days, includeOverdue, limit }) => jsonResult(await repository.listUpcoming({ days, includeOverdue, limit })),
  );

  server.registerTool(
    "list_changes",
    {
      annotations: READ_ONLY,
      description:
        "List item change events (ADR-0036), newest first. `since` must be an ISO 8601 UTC timestamp (e.g. 2026-07-01T00:00:00Z); other formats silently match nothing.",
      inputSchema: {
        since: z
          .string()
          .trim()
          .regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})?)?$/, "since must be an ISO 8601 timestamp, e.g. 2026-07-01T00:00:00Z")
          .optional(),
        limit: z.number().int().positive().max(100).optional().default(20),
      },
    },
    async ({ since, limit }) => {
      const events = await repository.listEvents({ since, limit });
      // Projection: before/after can be arbitrarily large source values — clip
      // them to what a judgment needs.
      return jsonResult(
        events.map(({ before, after, ...event }) => ({
          ...event,
          ...(before !== null ? { before: clipJson(before) } : {}),
          ...(after !== null ? { after: clipJson(after) } : {}),
        })),
      );
    },
  );

  server.registerTool(
    "list_relations",
    {
      annotations: READ_ONLY,
      description: "List confirmed cross-source item relations.",
      inputSchema: { type: z.string().trim().min(1).optional() },
    },
    async ({ type }) => jsonResult(await repository.listRelations(type)),
  );

  server.registerTool(
    "link_items",
    {
      annotations: WRITE,
      description: "Confirm a relation between two existing items, such as the same course across sources.",
      inputSchema: {
        type: z.string().trim().min(1).optional().default("same-course"),
        fromSource: z.string().trim().min(1),
        fromItemId: z.string().trim().min(1),
        toSource: z.string().trim().min(1),
        toItemId: z.string().trim().min(1),
        metadata: z.record(z.string(), z.unknown()).optional().default({}),
      },
    },
    async ({ type, fromSource, fromItemId, toSource, toItemId, metadata }) => {
      try {
        return jsonResult(
          await repository.linkItems({
            type,
            fromSource,
            fromItemId,
            toSource,
            toItemId,
            metadata: metadata as JsonValue,
          }),
        );
      } catch (error) {
        return jsonError(error instanceof Error ? error.message : "Failed to link items.");
      }
    },
  );

  server.registerTool(
    "list_plugin_manifests",
    {
      annotations: READ_ONLY,
      description: "List installed Tier-1 declarative plugin manifests.",
    },
    async () => jsonResult(await repository.listPluginManifests()),
  );

  server.registerTool(
    "put_plugin_manifest",
    {
      annotations: WRITE,
      description: "Validate and install or update a Tier-1 JSON or RSS plugin manifest.",
      inputSchema: {
        manifest: z.record(z.string(), z.unknown()),
        enabled: z.boolean().optional().default(true),
      },
    },
    async ({ manifest, enabled }) => {
      try {
        return jsonResult(await repository.putPluginManifest(manifest, enabled));
      } catch (error) {
        return jsonError(error instanceof Error ? error.message : "Failed to store plugin manifest.");
      }
    },
  );

  server.registerTool(
    "get_sync_status",
    {
      annotations: READ_ONLY,
      description:
        "Summary of the most recent ingestion cycle: when it ran, per-plugin pull/ingest counts, errors, and delivery results. Use this first when data looks stale or missing.",
    },
    async () => {
      const status = await repository.getSyncStatus();
      return jsonResult(
        status ?? {
          message:
            "No sync cycle has run yet. Start the hourly scheduler (POST /schedule with ADMIN_TOKEN) or trigger one manually (POST /sync).",
        },
      );
    },
  );

  server.registerTool(
    "list_corrections",
    {
      annotations: READ_ONLY,
      description:
        "Read the corrections inbox: verbatim, dated user corrections and standing preferences (e.g. \"FIT2099 quizzes don't count toward the final grade\"), newest last. Stored zero-LLM by the door's remember tool.",
    },
    async () => {
      const note = await repository.listCorrections();
      return jsonResult({ updatedAt: note.updatedAt, tokens: estimateTokens(note.content), tokenCap: MEMORY_TOKEN_CAP, content: note.content });
    },
  );

  // --- User-defined SQL tools (ADR-0035 §9) ---------------------------------
  // Only registered when a D1 handle is supplied — see AdminMcpDeps above.
  if (deps) {
    const toolStore = new D1UserToolStore(deps.db);

    server.registerTool(
      "describe_schema",
      {
        annotations: READ_ONLY,
        description: "The five views user-tool SQL may read from — columns plus one example row each — so an agent can write define_tool's SQL correctly on the first try.",
      },
      async () => {
        const entries = await Promise.all(
          ALLOWED_VIEWS.map(async (view) => {
            const [columns, example] = await Promise.all([
              deps.db.prepare(`PRAGMA table_info(${view})`).all<{ name: string }>(),
              deps.db.prepare(`SELECT * FROM ${view} LIMIT 1`).first<Record<string, unknown>>(),
            ]);
            return [view, { columns: columns.results.map((column) => column.name), example: example ? clipExampleRow(example) : null }] as const;
          }),
        );
        return jsonResult(Object.fromEntries(entries));
      },
    );

    server.registerTool(
      "define_tool",
      {
        annotations: WRITE,
        description:
          "Define (or update) a user tool: a name, description, flat input schema and one read-only SELECT/WITH statement over describe_schema's views. Guards are mechanical, not judged — a rejection quotes the offending SQL fragment and says how to fix it, so fix and retry with the same call.",
        inputSchema: {
          name: z.string().trim().min(1),
          description: z.string().trim().min(1),
          inputSchema: z.record(
            z.string(),
            z.object({
              type: z.enum(["string", "number", "integer", "boolean"]),
              description: z.string().optional(),
              enum: z.array(z.union([z.string(), z.number()])).optional(),
              default: z.union([z.string(), z.number(), z.boolean()]).optional(),
            }),
          ),
          sql: z.string().trim().min(1),
        },
      },
      async ({ name, description, inputSchema, sql }) => {
        try {
          return jsonResult({ tool: await toolStore.define({ name, description, inputSchema, sql }) });
        } catch (error) {
          return toolErrorResult(error, "DEFINE_TOOL_FAILED");
        }
      },
    );

    server.registerTool(
      "list_tools",
      { annotations: READ_ONLY, description: "List every user-defined SQL tool (up to the cap of 20)." },
      async () => jsonResult({ tools: await toolStore.list() }),
    );

    server.registerTool(
      "delete_tool",
      { annotations: WRITE, description: "Delete a user-defined SQL tool by name.", inputSchema: { name: z.string().trim().min(1) } },
      async ({ name }) => jsonResult({ deleted: await toolStore.delete(name) }),
    );

    server.registerTool(
      "browse_tools",
      {
        annotations: READ_ONLY,
        description: "List tools available in the shared library (a GitHub repo's index.json, cached 10 minutes), optionally filtered by a text query.",
        inputSchema: { query: z.string().trim().min(1).optional() },
      },
      async ({ query }) => {
        try {
          const repo = await resolveToolsRepo(deps.db);
          const index = await browseTools(repo, fetch, query);
          return jsonResult({ repo, ...index });
        } catch (error) {
          return toolErrorResult(error, "BROWSE_TOOLS_FAILED");
        }
      },
    );

    server.registerTool(
      "install_tool",
      {
        annotations: WRITE,
        description: "Install a tool from the shared library by name: fetches its definition and runs it through the same guards as define_tool.",
        inputSchema: { name: z.string().trim().min(1) },
      },
      async ({ name }) => {
        try {
          const repo = await resolveToolsRepo(deps.db);
          const tool = await installTool(repo, name, (input) => toolStore.define(input));
          return jsonResult({ tool });
        } catch (error) {
          return toolErrorResult(error, "INSTALL_TOOL_FAILED");
        }
      },
    );

    server.registerTool(
      "publish_tool",
      {
        annotations: READ_ONLY,
        description:
          "Prepare a pull request for a defined tool against the shared library: returns the file path, file content, the index.json entry to add, and the exact `gh` commands to run. The Worker never writes to GitHub itself — the caller's own agent runs these.",
        inputSchema: { name: z.string().trim().min(1) },
      },
      async ({ name }) => {
        const tool = await toolStore.get(name);
        if (!tool) {
          return toolErrorResult(new Error(`No user tool named "${name}".`), "TOOL_NOT_FOUND");
        }
        const repo = await resolveToolsRepo(deps.db);
        return jsonResult(buildPublishPayload(repo, tool));
      },
    );
  }

  stripToolsListSchema(server);
  return server;
}

const EXAMPLE_STRING_LIMIT = 120;

function safeClip(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  let end = Math.max(0, maxLen - 1);
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    const next = text.charCodeAt(end);
    if (code >= 0xd800 && code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      end -= 1;
    }
  }
  return `${text.slice(0, end)}…`;
}

function clipExampleRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = typeof value === "string" ? safeClip(value, EXAMPLE_STRING_LIMIT) : value;
  }
  return out;
}

function stripToolsListSchema(server: McpServer): void {
  const handlers = (server.server as unknown as { _requestHandlers?: Map<string, (...args: unknown[]) => Promise<unknown>> })._requestHandlers;
  const orig = handlers?.get("tools/list");
  if (!orig) return;
  handlers!.set("tools/list", async (...args: unknown[]) => {
    const res = (await orig(...args)) as { tools?: Array<{ inputSchema?: Record<string, unknown> }> };
    if (Array.isArray(res?.tools)) {
      for (const tool of res.tools) {
        if (tool.inputSchema && "$schema" in tool.inputSchema) {
          const { $schema: _ignored, ...rest } = tool.inputSchema;
          tool.inputSchema = rest;
        }
      }
    }
    return res;
  });
}

function jsonResult(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload) }] };
}

// Cap a JSON value's serialized size for list projections; strings keep their type.
function clipJson(value: JsonValue): JsonValue {
  if (typeof value === "string") {
    return safeClip(value, 160);
  }
  const text = JSON.stringify(value);
  return text.length > 160 ? safeClip(text, 160) : value;
}

function jsonError(message: string) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify({ error: { message, type: "UNICORN_ERROR" } }) }],
    isError: true,
  };
}
