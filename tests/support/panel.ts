// A panel request with everything the runtime needs (src/panel.ts), for tests of its JSON.

import { handlePanel, type PanelRuntime } from "../../src/panel";
import { computeCsrfToken } from "../../src/settings";

export const ORIGIN = "https://unicorn.example";
export const ADMIN = "admin-secret";

export function panelRuntime(db: D1Database, over: Partial<PanelRuntime> = {}): PanelRuntime {
  return {
    db,
    adminToken: ADMIN,
    timezone: "Australia/Melbourne",
    gradeScale: "monash",
    askClient: null,
    lastCycle: { at: null, byPlugin: {} },
    itemCounts: {},
    configuredSources: 3,
    schedulerRunning: true,
    doorUrl: `${ORIGIN}/mcp`,
    bearerToken: "mcp-secret",
    grants: [],
    deployment: { origin: ORIGIN, database: true, bindings: {}, retentionDays: 180, syncEnabled: true, emailSignIn: null, emailTokenUrl: "https://dash.example/token" },
    ...over,
  };
}

export function get(runtime: PanelRuntime, path: string, headers: Record<string, string> = {}): Promise<Response> {
  return handlePanel(new Request(`${ORIGIN}${path}`, { headers }), runtime);
}

export async function post(runtime: PanelRuntime, path: string, fields: Record<string, string>, over: { origin?: string; csrf?: string } = {}): Promise<Response> {
  const body = new URLSearchParams({ ...fields, csrf: over.csrf ?? (await computeCsrfToken(ADMIN)) });
  return handlePanel(new Request(`${ORIGIN}${path}`, { method: "POST", headers: { origin: over.origin ?? ORIGIN, "content-type": "application/x-www-form-urlencoded" }, body }), runtime);
}
