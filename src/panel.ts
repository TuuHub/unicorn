// /panel: the student's side of unicorn. The pages are the static app in web/ (index.ts serves
// them with their data embedded); this answers what that app reads and writes, all JSON.

import type { GrantSummary } from "@cloudflare/workers-oauth-provider";
import { AgentHooks, handleAgentHooksPost } from "./agent-hooks";
import { handleDeadlineMarkPost } from "./deadline-marks";
import type { GradeScaleId } from "./grade-scale";
import { MePage } from "./me";
import { handleAgentApi, handleAgentDecide, handleAgentPendingApi, handleAgentRules } from "./panel-agent";
import { handlePanelBootstrap, handlePanelConnectApi, handlePanelEdApi, handlePanelUnitApi, matchPanelUnitApiCode } from "./panel-api";
import { handleBoardPost } from "./panel-board";
import { moveItem, renderDeadlinesIcs, searchItems } from "./panel-campus";
import { exportEverything } from "./panel-export";
import { safeZone } from "./panel-kit";
import { handleMeApi, handleMePost } from "./panel-me";
import { handleNotificationsPost } from "./panel-notifications";
import { type DeploymentInfo, saveEmailSignIn } from "./panel-setup";
import { handleWidgetsPost, resolveTerm } from "./panel-widgets";
import type { ToolResult } from "./pass/catalog-tools";
import type { EdThreadView } from "./plugins/campus/ed-plugin";
import { type AskClient, computeCsrfToken, type LastCycleInfo } from "./settings";
import { loadTermCourses } from "./term";
import { handleTimetablePost, loadTimetable } from "./timetable";

export interface PanelRuntime {
  db: D1Database;
  /** The CSRF key, and what the saved secrets are encrypted with. */
  adminToken: string;
  timezone: string;
  gradeScale: GradeScaleId;
  /** The chat app panel prompts open in; null asks each time. */
  askClient: AskClient | null;
  lastCycle: LastCycleInfo;
  itemCounts: Record<string, number>;
  configuredSources: number;
  schedulerRunning: boolean;
  /** The MCP address. */
  doorUrl: string;
  bearerToken: string | null;
  grants: GrantSummary[];
  deployment: DeploymentInfo;
  /** Reads one Ed thread live; unset when Ed isn't connected. */
  edThread?: (threadId: number) => Promise<EdThreadView>;
  /** Runs an agent action the student approved, exactly as it was kept. */
  runPassAction?: (payload: Record<string, unknown>) => Promise<ToolResult>;
  now?: () => Date;
}

function refuse(error: string, status: number): Response {
  return Response.json({ ok: false, error }, { status, headers: { "cache-control": "no-store" } });
}

export async function handlePanel(request: Request, runtime: PanelRuntime): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/panel";
  if (request.method === "GET") return (await read(path, request, url, runtime)) ?? refuse("Not found.", 404);
  if (request.method !== "POST") return new Response("Method not allowed.", { status: 405, headers: { allow: "GET, POST" } });

  if (request.headers.get("origin") !== url.origin) return refuse("Invalid request origin.", 403);
  const form = await request.formData();
  if (String(form.get("csrf") ?? "") !== (await computeCsrfToken(runtime.adminToken))) return refuse("Invalid form token. Reload the page and try again.", 403);
  return (await write(path, form, url, runtime)) ?? refuse("Not found.", 404);
}

async function read(path: string, request: Request, url: URL, runtime: PanelRuntime): Promise<Response | null> {
  switch (path) {
    case "/panel/api/bootstrap":
      return handlePanelBootstrap(runtime);
    case "/panel/api/agent":
      return handleAgentApi(runtime, url);
    case "/panel/api/agent/pending":
      return handleAgentPendingApi(runtime);
    case "/panel/api/connect":
      return handlePanelConnectApi(runtime, url);
    case "/panel/api/me":
      return handleMeApi(new MePage(runtime.db, runtime.now));
    case "/panel/api/search":
      return searchItems(runtime, url);
    case "/panel/due.ics":
      return renderDeadlinesIcs(runtime, url);
    case "/panel/export":
      return exportEverything(runtime.db, runtime.now?.() ?? new Date(), safeZone(runtime.timezone));
  }
  const unit = matchPanelUnitApiCode(path);
  if (unit) return handlePanelUnitApi(runtime, unit, request);
  const thread = path.match(/^\/panel\/api\/ed\/(\d{1,12})$/);
  return thread ? handlePanelEdApi(runtime, Number(thread[1])) : null;
}

async function write(path: string, form: FormData, url: URL, runtime: PanelRuntime): Promise<Response | null> {
  const { db } = runtime;
  const now = runtime.now?.() ?? new Date();
  const zone = safeZone(runtime.timezone);
  if (path.startsWith("/panel/me/")) return handleMePost(new MePage(db, runtime.now), path, form);
  if (path.startsWith("/panel/notifications/")) return handleNotificationsPost(runtime, path, form, url);
  switch (path) {
    case "/panel/agent/decide":
      return handleAgentDecide(runtime, form);
    case "/panel/agent/rules":
      return handleAgentRules(runtime, form);
    case "/panel/agent-hooks":
      return handleAgentHooksPost(new AgentHooks(db, runtime.adminToken, runtime.now), form, { mcpUrl: runtime.doorUrl, panelUrl: url.origin });
    case "/panel/label":
      return moveItem(db, form);
    case "/panel/deadlines/mark":
      return handleDeadlineMarkPost(db, form, now);
    case "/panel/board":
      return handleBoardPost(db, form);
    case "/panel/widgets":
      return handleWidgetsPost(db, form, now, async (state) => {
        const [timetable, courses] = await Promise.all([loadTimetable(db), loadTermCourses(db)]);
        return resolveTerm(db, state, timetable, zone, now, courses.find((course) => course.term)?.term ?? null);
      });
    case "/panel/timetable":
      return handleTimetablePost(db, form, now, zone);
    case "/panel/access":
      return saveEmailSignIn(db, form, url, now);
  }
  return null;
}
