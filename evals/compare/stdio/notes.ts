// The client's own memory, for arm B: a plain notes store like the one Claude or ChatGPT keeps
// for a user. The runner puts every saved note into the system prompt at the start of each
// session, as those clients do, so the agent never has to read them; this server only saves,
// edits and forgets. COMPARE_NOTES is the JSON file the notes live in (one per client).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { traceTransport } from "./common";

const file = process.env.COMPARE_NOTES;
if (!file) throw new Error("notes: COMPARE_NOTES is required");
const read = (): Array<{ id: number; text: string }> => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
const write = (notes: Array<{ id: number; text: string }>) => writeFileSync(file, `${JSON.stringify(notes, null, 2)}\n`);

const server = new McpServer(
  { name: "memory", version: "1.0.0" },
  { instructions: "Your memory of this user. Save durable facts about them (who they are, how they like to work, standing corrections, decisions) as soon as you learn them, without being asked. Saved notes are shown to you at the start of every session." },
);
server.registerTool(
  "save_note",
  { description: "Remember one durable fact about the user for future sessions.", inputSchema: { text: z.string().min(1).max(500) } },
  async ({ text }) => {
    const notes = read();
    const id = (notes.at(-1)?.id ?? 0) + 1;
    write([...notes, { id, text }]);
    return { content: [{ type: "text", text: `Saved note ${id}.` }] };
  },
);
server.registerTool(
  "edit_note",
  { description: "Replace a saved note that is no longer true.", inputSchema: { id: z.number().int(), text: z.string().min(1).max(500) } },
  async ({ id, text }) => {
    const notes = read();
    if (!notes.some((note) => note.id === id)) return { content: [{ type: "text", text: `No note ${id}.` }], isError: true };
    write(notes.map((note) => (note.id === id ? { id, text } : note)));
    return { content: [{ type: "text", text: `Updated note ${id}.` }] };
  },
);
server.registerTool(
  "forget_note",
  { description: "Delete a saved note.", inputSchema: { id: z.number().int() } },
  async ({ id }) => {
    write(read().filter((note) => note.id !== id));
    return { content: [{ type: "text", text: `Deleted note ${id}.` }] };
  },
);
const transport = new StdioServerTransport();
await server.connect(transport);
traceTransport("memory", transport as never);
