// unicorn's senses over stdio for arm G of the comparison, on a copy of a fixture database
// (evals/compare/unicorn-world.ts) with the clock at the scenario's moment.
//
// Env: COMPARE_DB (required) the database file this trial owns; COMPARE_AT the moment (default
// WORLD_NOW); UNICORN_EVAL_TRACE one NDJSON line per tool call.
// The world clock first: any code that reads Date itself must see the scenario's moment too.
import "./stdio/date-shim";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createSensesMcpServer } from "../../src/mcp/senses";
import { openMigratedFileDb } from "../support/world";
import { WORLD_NOW } from "./semester";
import { traceTransport } from "./stdio/common";

const dbPath = process.env.COMPARE_DB;
if (!dbPath) throw new Error("senses-stdio: COMPARE_DB is required");
const now = new Date(process.env.COMPARE_AT || WORLD_NOW);
const { db } = await openMigratedFileDb(dbPath, false);
const server = createSensesMcpServer({ db, now: () => now });
const transport = new StdioServerTransport();
await server.connect(transport);
traceTransport("senses", transport as never);
