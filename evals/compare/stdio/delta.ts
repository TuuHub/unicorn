// Arm F's one command, as an MCP tool: snapshot the sources now, then print what changed.
// COMPARE_DELTA is the folder holding delta.json (seeded from the variant's daily history).
import { setWorldNow } from "./date-shim";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { type DeltaEntry, loadStore, saveStore, snapshot, SOURCES, type SourceName } from "./delta-core";
import { at, isExpired, traceTransport, world } from "./common";

const dir = process.env.COMPARE_DELTA;
if (!dir) throw new Error("delta: COMPARE_DELTA is required");
const MAX_LINES = 80;

// The agent's scheduler: the snapshots that would have run since the store was last used
// (COMPARE_DELTA_SYNCS, ISO times the runner lists: the daily 09:00 runs and the checks' sync points).
const scheduled = (process.env.COMPARE_DELTA_SYNCS ?? "").split(",").filter(Boolean);
if (scheduled.length) {
  const store = loadStore(dir);
  for (const time of scheduled) {
    if (store.lastSnapshot && time <= store.lastSnapshot) continue;
    setWorldNow(time);
    await snapshot(store, world, time, (name) => isExpired(name)());
  }
  saveStore(dir, store);
  setWorldNow(at());
}

const melbourne = (iso: string) =>
  new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));

function line(entry: DeltaEntry): string {
  const fields = entry.fields?.map((field) => `${field.name}: ${JSON.stringify(field.before)} -> ${JSON.stringify(field.after)}`).join("; ");
  return `- ${melbourne(entry.at)} ${entry.change} ${entry.label}${fields ? ` (${fields})` : entry.change === "changed" ? " (content changed)" : ""} [${entry.key}]`;
}

const server = new McpServer({ name: "delta", version: "1.0.0" });
server.registerTool(
  "changes",
  {
    description: "Snapshot Moodle, Ed and OnTrack now and list what was added, changed or removed since a moment (default: since you last asked). Snapshots are also taken every day at 09:00. Each line names the item and its key; open the item in its own server for the details.",
    inputSchema: {
      since: z.string().optional().describe("ISO date or date-time to list changes from; default since you last asked (or the last 7 days)."),
      source: z.enum(["moodle", "edstem", "ontrack"]).optional(),
    },
  },
  async ({ since, source }) => {
    const store = loadStore(dir);
    const now = at();
    const expired = (name: SourceName) => isExpired(name)();
    await snapshot(store, world, now, expired);
    const from = since ? new Date(since).toISOString() : store.lastAsked ?? new Date(new Date(now).getTime() - 7 * 86_400_000).toISOString();
    store.lastAsked = now;
    saveStore(dir, store);
    const entries = store.log.filter((entry) => entry.at > from && (!source || entry.source === source));
    const status = SOURCES.filter((name) => !source || name === source).map((name) => {
      const state = store.sources[name];
      if (!state) return `${name}: no snapshot yet`;
      return state.failingSince ? `${name}: NOT READ since ${melbourne(state.failingSince)} (${state.error}); last good snapshot ${state.lastOk ? melbourne(state.lastOk) : "never"}` : `${name}: read ${melbourne(state.lastOk!)}`;
    });
    const lines = entries.slice(-MAX_LINES).map(line);
    const more = entries.length > MAX_LINES ? [`(${entries.length - MAX_LINES} earlier changes not shown; narrow with source or a later since)`] : [];
    const text = [`Changes since ${melbourne(from)}: ${entries.length}`, ...status, ...more, ...lines].join("\n");
    return { content: [{ type: "text", text }] };
  },
);
const transport = new StdioServerTransport();
await server.connect(transport);
traceTransport("delta", transport as never);
