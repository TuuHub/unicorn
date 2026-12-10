import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { GRADE_SCALES, isGradeScale } from "../grade-scale";
import type { AppSettings, SettingsRepository } from "../settings";

// The settings a person changes on /settings, as operator tools on /mcp/admin (ADR-0030), so the
// unicorn CLI can read and change them with the ADMIN_TOKEN. Each tool applies the same checks as
// the form it mirrors. Source credentials are not here: they are typed into /settings, never
// passed through a tool (ADR-0022).

const READ_ONLY = { destructiveHint: false, readOnlyHint: true } as const;
const WRITE = { destructiveHint: false, readOnlyHint: false, idempotentHint: true } as const;

export interface SourceSummary {
  /** The id `set_source_enabled` takes, e.g. "moodle". */
  id: string;
  label: string;
  /** A credential is saved for it. */
  configured: boolean;
  /** Included in every sync. A paused source keeps its items and its credential. */
  enabled: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface AdminSettingsDeps {
  settings: SettingsRepository;
  isValidTimeZone(timezone: string): boolean;
  /** Every built-in source with its state; a source toggled outside settings (Gmail) reports its own switch. */
  listSources(settings: AppSettings): Promise<SourceSummary[]>;
  /** Sources whose switch is not `disabledSources` (Gmail is a manifest). Returns false when it did not handle the id. */
  setEnabledElsewhere?(id: string, enabled: boolean): Promise<boolean>;
}

function view(settings: AppSettings) {
  return {
    timezone: settings.timezone,
    retentionDays: settings.retentionDays,
    syncEnabled: settings.syncEnabled,
    gradeScale: settings.gradeScale,
    gradeScales: Object.keys(GRADE_SCALES),
    disabledSources: settings.disabledSources,
  };
}

function result(payload: unknown, text: string) {
  return { content: [{ type: "text" as const, text }], structuredContent: payload as Record<string, unknown> };
}

function failure(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

function settingsText(settings: ReturnType<typeof view>): string {
  return [`timezone        ${settings.timezone}`, `retention-days  ${settings.retentionDays}`, `sync            ${settings.syncEnabled ? "on" : "off"}`, `grade-scale     ${settings.gradeScale}`].join("\n");
}

export function registerSettingsTools(server: McpServer, deps: AdminSettingsDeps): void {
  server.registerTool("get_settings", { annotations: READ_ONLY, description: "The Worker's settings: time zone, retention, whether sync runs, and the grade scale." }, async () => {
    const current = view(await deps.settings.get());
    return result(current, settingsText(current));
  });

  server.registerTool(
    "update_settings",
    {
      annotations: WRITE,
      description: "Change settings. Only the fields passed change; each is checked the way /settings checks it.",
      inputSchema: {
        timezone: z.string().trim().min(1).max(64).optional().describe("IANA time zone, e.g. Australia/Melbourne."),
        retentionDays: z.number().int().min(7).max(3650).optional().describe("How long changes and read briefs are kept."),
        syncEnabled: z.boolean().optional().describe("false pauses every scheduled sync."),
        gradeScale: z.string().trim().min(1).max(24).optional().describe(`One of: ${Object.keys(GRADE_SCALES).join(", ")}.`),
      },
    },
    async ({ timezone, retentionDays, syncEnabled, gradeScale }) => {
      if (timezone === undefined && retentionDays === undefined && syncEnabled === undefined && gradeScale === undefined) return failure("Nothing to change: pass at least one setting.");
      if (timezone !== undefined && !deps.isValidTimeZone(timezone)) return failure("timezone must be a valid IANA name, e.g. Australia/Melbourne.");
      if (gradeScale !== undefined && !isGradeScale(gradeScale)) return failure(`gradeScale must be one of: ${Object.keys(GRADE_SCALES).join(", ")}.`);
      const current = await deps.settings.get();
      const next: AppSettings = {
        ...current,
        ...(timezone !== undefined ? { timezone } : {}),
        ...(retentionDays !== undefined ? { retentionDays } : {}),
        ...(syncEnabled !== undefined ? { syncEnabled } : {}),
        ...(gradeScale !== undefined && isGradeScale(gradeScale) ? { gradeScale } : {}),
      };
      await deps.settings.save(next);
      const saved = view(next);
      return result(saved, `Saved.\n${settingsText(saved)}`);
    },
  );

  server.registerTool("list_sources", { annotations: READ_ONLY, description: "Every built-in source: whether a credential is saved, whether it syncs, and when it last ran." }, async () => {
    const sources = await deps.listSources(await deps.settings.get());
    const text = sources.map((source) => `${source.id.padEnd(10)} ${(source.configured ? (source.enabled ? "syncing" : "paused") : "not connected").padEnd(14)} ${source.lastError ? `error: ${source.lastError}` : source.lastSyncAt ? `last sync ${source.lastSyncAt}` : ""}`.trimEnd());
    return result({ sources }, text.join("\n"));
  });

  server.registerTool(
    "set_source_enabled",
    {
      annotations: WRITE,
      description: "Pause or resume one source. A paused source keeps its items and its credential; the cycle skips it.",
      inputSchema: { id: z.string().trim().min(1).max(24).describe("Source id from list_sources."), enabled: z.boolean() },
    },
    async ({ id, enabled }) => {
      const settings = await deps.settings.get();
      const known = await deps.listSources(settings);
      const source = known.find((entry) => entry.id === id);
      if (!source) return failure(`Unknown source "${id}". Sources: ${known.map((entry) => entry.id).join(", ")}.`);
      if (!(deps.setEnabledElsewhere && (await deps.setEnabledElsewhere(id, enabled)))) {
        const others = settings.disabledSources.filter((entry) => entry !== id);
        await deps.settings.save({ ...settings, disabledSources: enabled ? others : [...others, id as AppSettings["disabledSources"][number]] });
      }
      const state = { id, enabled, configured: source.configured };
      return result(state, `${source.label} is ${enabled ? "on" : "paused"}.${enabled && !source.configured ? " It has no credential yet: connect it on /settings." : ""}`);
    },
  );
}
