// unicorn's own tools on the campus pass (ADR-0069), next to the sources' raw catalogs. Only what
// an agent can't do for itself, because it needs unicorn's watch while the agent was away:
// - changes: what changed since the agent last looked, by cursor (the first call after waking);
// - file: a version of a spec file unicorn kept when it changed, or the live file from Moodle.
// Everything else (reading a unit, the handbook, remembering) is the agent's own work.

import { z } from "zod";
import { loadFileById } from "../kernel/item-files";
import { registerSensesTools } from "../mcp/senses";
import { AgentLog } from "./agent-log";
import { decisionLine } from "./approvals";
import { catalogTools, errorResult, runCatalogTool, type ToolResult } from "./catalog-tools";
import type { Upstream } from "./upstream";

export interface OwnToolDeps {
  db: D1Database;
  upstream: Upstream;
  now?: () => Date;
  fetch?: typeof fetch;
}

export interface OwnTool {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject;
  readOnly: boolean;
  run(args: Record<string, unknown>): Promise<ToolResult>;
}

type SensesHandler = (args: Record<string, unknown>) => Promise<ToolResult>;

function sensesHandlers(deps: OwnToolDeps): Map<string, SensesHandler> {
  const handlers = new Map<string, SensesHandler>();
  registerSensesTools(
    {
      registerTool: ((name: string, _config: unknown, handler: SensesHandler) => {
        handlers.set(name, handler);
        return undefined as never;
      }) as never,
    },
    { db: deps.db, ...(deps.now ? { now: deps.now } : {}) },
  );
  return handlers;
}

function text(result: ToolResult): string {
  return result.content.map((entry) => (entry.type === "text" ? String(entry.text) : "")).join("\n");
}

export function ownTools(deps: OwnToolDeps): OwnTool[] {
  const senses = sensesHandlers(deps);
  const now = deps.now ?? (() => new Date());
  const call = (name: string, args: Record<string, unknown>) => senses.get(name)!(args);

  return [
    {
      name: "changes",
      title: "What changed",
      description:
        "Call this first whenever you wake or start on the student's studies. Lists what changed across Moodle, Ed and OnTrack since `cursor` (new and changed assessments, staff posts and replies, files, deadlines, marks), with each source's sync state and the next cursor, and what the student decided about actions you asked for. Keep the cursor and pass it next time; omit it for the latest changes.",
      input: z.object({
        cursor: z.string().trim().min(1).optional().describe("The cursor the last call returned; omit for recent changes, or \"0\" for everything."),
      }),
      readOnly: true,
      run: async (args) => {
        const [clock, changes, asked] = await Promise.all([call("now", {}), call("changes", args), new AgentLog(deps.db, deps.now).decisions().catch(() => [])]);
        if (changes.isError) return changes;
        const firstLine = text(clock).split("\n")[0] ?? "";
        const decided = asked.length ? `\n\nWhat you asked the student to approve, last three days:\n${asked.map((entry) => `- ${decisionLine(entry)}`).join("\n")}` : "";
        return {
          content: [{ type: "text", text: `${firstLine}\n${text(changes)}${decided}` }],
          structuredContent: { ...(clock.structuredContent ?? {}), ...(changes.structuredContent ?? {}) },
        };
      },
    },
    {
      name: "file",
      title: "Read a file",
      description:
        "One file in full: a spec file by its id from changes (append @<version> for an older one), or any Moodle file by ref or URL. Fetched live from Moodle when unicorn is signed in, so a PDF comes back whole for you to read; otherwise the stored text.",
      input: z.object({
        id: z.string().trim().min(1).optional().describe("A file id from changes."),
        ref: z.string().trim().min(1).optional().describe("A Moodle file URL or activity ref, when there is no id."),
      }),
      readOnly: true,
      run: async (args) => {
        const moodleFile = catalogTools().find((tool) => tool.definition.name === "moodle_file");
        if (typeof args.ref === "string") return moodleFile ? runCatalogTool(moodleFile, { ref: args.ref }, deps.upstream) : errorResult("Moodle files are not available.");
        if (typeof args.id !== "string") return errorResult("Give id (from changes) or ref (a Moodle file URL).");
        const found = await loadFileById(deps.db, args.id);
        if (!found) return errorResult(`No file with id ${args.id}. Ids come from changes.`);
        const latest = found.versions[0]?.version === found.file.version;
        if (latest && found.file.url && found.file.source === "campus-moodle" && moodleFile) {
          const live = await runCatalogTool(moodleFile, { ref: found.file.url }, deps.upstream);
          if (!live.isError) return live;
          // Signed out or gone: fall back to the text unicorn stored when it last synced.
          const stored = await call("file", { id: args.id });
          return { ...stored, content: [...stored.content, { type: "text", text: `(Live fetch failed: ${text(live)})` }] };
        }
        return call("file", { id: args.id });
      },
    },
  ];
}
