// unicorn's door over stdio for the comparison's unicorn arms, on a copy of a fixture database
// (evals/compare/unicorn-world.ts) with the clock at the scenario's moment.
//
// Env: COMPARE_DB (required) the database file this trial owns; COMPARE_AT the moment (default
// WORLD_NOW); COMPARE_MEMORY (optional) a JSON MemoryWrite list applied once before serving, for
// arm D's memory or a carried-over session; UNICORN_EVAL_TRACE one NDJSON line per tool call.
// The world clock first: any code that reads Date itself must see the scenario's moment too.
import "./stdio/date-shim";
import { readFileSync } from "node:fs";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { D1BriefStore } from "../../src/briefs";
import { createDoorMcpServer, type DoorDeps } from "../../src/mcp/door";
import { D1DoorRepository } from "../../src/mcp/door-repository";
import { D1MemoryStore } from "../../src/memory";
import { D1SettingsRepository } from "../../src/settings";
import { openMigratedFileDb } from "../support/world";
import { WORLD_NOW } from "./semester";
import { traceTransport } from "./stdio/common";

/** Raw memory content per store, written before the session (§ separates entries). */
export type MemoryWrite = Partial<Record<"user" | "notes" | "corrections", string>>;

const dbPath = process.env.COMPARE_DB;
if (!dbPath) throw new Error("door-stdio: COMPARE_DB is required");
const now = new Date(process.env.COMPARE_AT || WORLD_NOW);
const { db } = await openMigratedFileDb(dbPath, false);
const memory = new D1MemoryStore(db, () => now);
if (process.env.COMPARE_MEMORY) {
  const seed = JSON.parse(readFileSync(process.env.COMPARE_MEMORY, "utf8")) as MemoryWrite;
  for (const target of ["user", "notes", "corrections"] as const) {
    if (seed[target] !== undefined) await memory.save(target, seed[target]!);
  }
}
const deps: DoorDeps = {
  briefs: new D1BriefStore(db, () => now),
  memory,
  repo: new D1DoorRepository(db, () => now),
  settings: new D1SettingsRepository(db),
  schedulerStatus: async () => ({ running: true }),
  now: () => now,
  db,
};
const server = await createDoorMcpServer(deps);
const transport = new StdioServerTransport();
await server.connect(transport);
traceTransport("unicorn", transport as never);
