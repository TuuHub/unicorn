// unicorn's own tools on the campus pass (ADR-0069), next to the sources' raw catalogs. Only what
// an agent can't do for itself, because it needs unicorn's watch while the agent was away:
// - changes: what changed since the agent last looked, by cursor (the first call after waking);
// - file: a version of a spec file unicorn kept when it changed, or the live file from Moodle.
// Everything else (reading a unit, the handbook, remembering) is the agent's own work.

import { z } from "zod";
import { loadFileById, type FileLookupResult } from "../kernel/item-files";
import { quoteSourceText, SOURCE_TEXT_LEGEND } from "../provenance";
import { AgentLog } from "./agent-log";
import { decisionLine } from "./approvals";
import { listChanges } from "./changes";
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

function text(result: ToolResult): string {
  return result.content.map((entry) => (entry.type === "text" ? String(entry.text) : "")).join("\n");
}

export function ownTools(deps: OwnToolDeps): OwnTool[] {
  return [
    {
      name: "changes",
      title: "What changed",
      description:
        "Call this first whenever you wake or start on the student's studies. Lists what changed on Moodle, Ed and OnTrack since `cursor`: new, moved and edited assessments, spec files, staff posts, marks and replies to the student, each with the path to fetch. Also says when each site was last read and what the student decided about actions you asked for. Keep the cursor and pass it next time.",
      input: z.object({
        cursor: z.string().trim().min(1).optional().describe("The cursor the last call returned; leave out for the last 7 days, or \"0\" for everything."),
        days: z.number().int().min(1).max(365).optional().describe("Without a cursor: how many days back, 7 unless you say."),
      }),
      readOnly: true,
      run: async (args) => {
        const [changed, asked] = await Promise.all([
          listChanges(args.cursor as string | undefined, { db: deps.db, timeZone: deps.upstream.timeZone, now: deps.now, signInUrl: (source) => deps.upstream.signInUrl(source) }, args.days as number | undefined),
          new AgentLog(deps.db, deps.now).decisions().catch(() => []),
        ]);
        if (changed.isError || !asked.length) return changed;
        return { ...changed, content: [...changed.content, { type: "text", text: `What you asked the student to approve, last three days:\n${asked.map((entry) => `- ${decisionLine(entry)}`).join("\n")}` }] };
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
          const stored = storedFile(found);
          return { ...stored, content: [...stored.content, { type: "text", text: `(Moodle did not answer, so this is the copy unicorn kept: ${text(live)})` }] };
        }
        return storedFile(found);
      },
    },
  ];
}

/** The text unicorn kept of a spec file, and the versions before and after it. */
function storedFile({ file, versions }: FileLookupResult): ToolResult {
  const others = versions.filter((version) => version.version !== file.version).map((version) => `/files/${version.id} (${version.firstSeenAt.slice(0, 10)})`);
  const head = `${file.name}, version ${file.version} of ${versions.length}, first seen ${file.firstSeenAt.slice(0, 10)}.${others.length ? ` Others: ${others.join(", ")}.` : ""}`;
  const body = file.contentText === null ? "unicorn kept no text of this file, only that it changed." : `${quoteSourceText(file.contentText)}\n${SOURCE_TEXT_LEGEND}`;
  return { content: [{ type: "text", text: `${head}\n${body}` }], structuredContent: { name: file.name, version: file.version, versions: versions.length } };
}
