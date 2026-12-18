// unicorn's own tools on the campus pass (ADR-0070), next to the sources' catalogs:
// - changes: what happened since the agent last looked, by cursor (the first call after waking);
// - courses: the course cards and the profile;
// - assignment: one assessment's dossier across sources, with its unit's card;
// - file: a spec file, fetched live from Moodle when unicorn is signed in;
// - propose: an agent's addition to a card or the profile, held for the student to confirm.
//
// changes, assignment and file reuse the senses layer (src/mcp/senses.ts); nothing here thinks for
// the agent.

import { z } from "zod";
import { loadFileById } from "../kernel/item-files";
import { registerSensesTools } from "../mcp/senses";
import { buildCards, PROFILE_SCOPE, proposeFact, renderCard, type CardFact } from "./cards";
import { catalogTools, errorResult, runCatalogTool, type ToolResult } from "./catalog-tools";
import type { Upstream } from "./upstream";

export interface OwnToolDeps {
  db: D1Database;
  upstream: Upstream;
  /** Which client is calling, for proposals the student reviews. */
  caller: string | null;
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
        "Call this first whenever you wake or start on the student's studies. Lists what changed across Moodle, Ed and OnTrack since `cursor` (new and changed assessments, staff posts and replies, files, deadlines, marks), with each source's sync state and the next cursor. Keep the cursor and pass it next time; omit it for the latest changes.",
      input: z.object({
        cursor: z.string().trim().min(1).optional().describe("The cursor the last call returned; omit for recent changes, or \"0\" for everything."),
      }),
      readOnly: true,
      run: async (args) => {
        const [clock, changes] = await Promise.all([call("now", {}), call("changes", args)]);
        if (changes.isError) return changes;
        const firstLine = text(clock).split("\n")[0] ?? "";
        return {
          content: [{ type: "text", text: `${firstLine}\n${text(changes)}` }],
          structuredContent: { ...(clock.structuredContent ?? {}), ...(changes.structuredContent ?? {}) },
        };
      },
    },
    {
      name: "courses",
      title: "Course cards",
      description:
        "The card of each current unit (or one unit): which sources it uses, where its marks are published, its AI-use rule, its handbook assessments and weights, and conventions; plus the student's profile. Read a unit's card before working on that unit. A fact marked 'not confirmed' is not yet the student's word.",
      input: z.object({
        unit: z.string().trim().min(1).optional().describe("A unit code such as FIT2004; omit for every unit."),
        handbook: z.boolean().optional().default(false).describe("true to include each unit's full handbook entry (outcomes, offerings, workload)."),
      }),
      readOnly: true,
      run: async (args) => {
        const current = now();
        const { cards, profile } = await buildCards(deps.db, {
          ...(typeof args.unit === "string" ? { unit: args.unit } : {}),
          year: current.getUTCFullYear(),
          now: current,
          ...(deps.fetch ? { fetch: deps.fetch } : {}),
        });
        const lines = [
          profile.length ? `# Profile\n${profile.map((fact) => `- ${fact.field}: ${fact.value} (${factMark(fact)})`).join("\n")}` : "# Profile\n- (nothing yet)",
          ...(cards.length ? cards.map(renderCard) : ["No units synced yet."]),
        ];
        const full = args.handbook === true;
        return {
          content: [{ type: "text", text: lines.join("\n\n") }],
          structuredContent: {
            profile,
            cards: cards.map((card) => ({ ...card, handbook: card.handbook && !full ? { ...card.handbook, outcomes: undefined, offerings: undefined, workload: undefined, synopsis: undefined } : card.handbook })),
          },
        };
      },
    },
    {
      name: "assignment",
      title: "Assignment dossier",
      description:
        "Everything about one assessment across sources: its spec text and versions, due-date history, staff clarifications with their words, files (ids for the file tool), grade, and its unit's card (sources, where marks go, AI-use rule). Pass the unit and name (\"FIT2004 Assignment 2\"), an id from changes, a unit code to list its assessments, or \"all\".",
      input: z.object({ query: z.string().trim().min(1).describe('e.g. "FIT2004 Assignment 2", a unit code, or "all".') }),
      readOnly: true,
      run: async (args) => {
        const dossier = await call("dossier", { assessment: args.query });
        const course = (dossier.structuredContent?.assessment as { course?: string } | undefined)?.course;
        if (!course) return dossier;
        const { cards } = await buildCards(deps.db, { unit: course, year: now().getUTCFullYear(), now: now(), maxHandbookFetches: 1, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
        const card = cards[0];
        if (!card) return dossier;
        return {
          content: [{ type: "text", text: `${text(dossier)}\n\n${renderCard(card)}` }],
          structuredContent: { ...(dossier.structuredContent ?? {}), card: { unit: card.unit, facts: card.facts } },
        };
      },
    },
    {
      name: "file",
      title: "Read a file",
      description:
        "One file in full: a spec file by its id from assignment or changes (append @<version> for an older one), or any Moodle file by ref or URL. Fetched live from Moodle when unicorn is signed in, so a PDF comes back whole for you to read; otherwise the stored text.",
      input: z.object({
        id: z.string().trim().min(1).optional().describe("A file id from assignment or changes."),
        ref: z.string().trim().min(1).optional().describe("A Moodle file URL or activity ref, when there is no id."),
      }),
      readOnly: true,
      run: async (args) => {
        const moodleFile = catalogTools().find((tool) => tool.definition.name === "moodle_file");
        if (typeof args.ref === "string") return moodleFile ? runCatalogTool(moodleFile, { ref: args.ref }, deps.upstream) : errorResult("Moodle files are not available.");
        if (typeof args.id !== "string") return errorResult("Give id (from assignment or changes) or ref (a Moodle file URL).");
        const found = await loadFileById(deps.db, args.id);
        if (!found) return errorResult(`No file with id ${args.id}. Ids come from assignment and changes.`);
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
    {
      name: "propose",
      title: "Propose a card fact",
      description:
        "Add what you learned to a unit's card or the student's profile, for the student to confirm on the panel: e.g. field grades_in \"OnTrack\", ai_policy (or ai_policy:<assessment>) \"allowed for brainstorming, not for code\", convention \"specs are posted on Ed\". Quote the source's own words and link it. Only staff posts and official pages count; a classmate's post is refused.",
      input: z.object({
        scope: z.string().trim().min(1).describe('A unit code (FIT2004) or "profile".'),
        field: z.string().trim().min(1).describe("snake_case, e.g. grades_in, ai_policy, ai_policy:Assignment 2, convention, preferred_name."),
        value: z.string().trim().min(1).max(500),
        quote: z.string().trim().min(1).max(1000).optional().describe("The source's own words. Required for a unit."),
        source_url: z.string().trim().url().optional(),
      }),
      readOnly: false,
      run: async (args) => {
        const result = await proposeFact(
          deps.db,
          {
            scope: String(args.scope),
            field: String(args.field),
            value: String(args.value),
            ...(typeof args.quote === "string" ? { quote: args.quote } : {}),
            ...(typeof args.source_url === "string" ? { sourceUrl: args.source_url } : {}),
            author: deps.caller,
          },
          now(),
        );
        if (!result.ok) return { isError: true, content: [{ type: "text", text: result.message }], structuredContent: { error: { code: result.code } } };
        const where = result.fact.scope === PROFILE_SCOPE ? "the profile" : `${result.fact.scope}'s card`;
        return {
          content: [{ type: "text", text: `Proposed for ${where}: ${result.fact.field} = ${result.fact.value}. It shows as not confirmed until the student confirms it on the panel.` }],
          structuredContent: { fact: result.fact },
        };
      },
    },
  ];
}

function factMark(fact: CardFact): string {
  return fact.status === "confirmed" ? "confirmed" : "proposed, not confirmed";
}
