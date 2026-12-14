// The Ed MCP server as edstem-cli's Worker builds it (src/worker.ts), over a fake Ed API.
import "./date-shim";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { EdClient } from "@ed-src/ed/client.ts";
import { createEdMcpServer } from "@ed-src/mcp/server.ts";
import { ED_API, fakeEdFetch } from "../fake-ed";
import { at, isExpired, traceTransport, world } from "./common";

const client = new EdClient({ token: "eval-token", apiBaseUrl: ED_API, fetch: fakeEdFetch(world, { at, expired: isExpired("edstem") }) });
// The Worker passes no widgets option, so the show_* tools and the server instructions are on.
// Writes off, as on the student's hosted server (its tool list has no mark_lessons_read or submit_*).
const server = createEdMcpServer({ canPost: () => false, canWrite: () => false, getClient: () => client });
const transport = new StdioServerTransport();
await server.connect(transport);
traceTransport("edstem", transport as never);
