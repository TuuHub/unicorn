// The panel (ADR-0048): the human side of unicorn. Four pages next to /settings:
//
//   /panel           overview — the most urgent thing in one sentence, then the board (panel-board.ts)
//   /panel/activity  the transparent log: every tool call (which client, which arguments,
//                    how long, did it fail) and every source sync
//   /panel/memory    read and edit what your agents remember about you (ADR-0047)
//   /panel/connect   connect Claude, ChatGPT, Claude Code or any MCP client; revoke apps
//
// Rendered on the server like /settings (ADR-0026: plain HTML strings, inline progressive
// enhancement only). Both deployments mount it: a self-deployed Worker behind the ADMIN_TOKEN
// sign-in, the hosted server behind a signed-in session (ADR-0046). It never shows a
// credential except the door bearer token on Connect, which belongs to the viewer.

import { AgentHooks, createWaker, handleAgentHooksPost } from "./agent-hooks";
import { handleDreamsPost } from "./dreams";
import { D1MemoryStore } from "./memory";
import { handleNotesPost } from "./notebook";
import { applyDeadlineMarks, handleDeadlineMarkPost, loadDeadlineMarks } from "./deadline-marks";
import { handleCandidatePost, loadDeadlineRules } from "./memory-candidates";
import type { GradeScaleId } from "./grade-scale";
import type { AskClient } from "./settings";
import { loadGrades, renderGrades, renderGradesWidget, type GradeRow } from "./panel-grades";
import type { GrantSummary } from "@cloudflare/workers-oauth-provider";
import type { ActivityEntry, ActivityKind, ActivityLog } from "./activity";
import { MEMORY_ACTIVITY_NAMES, type MemoryTarget, readAllMemory } from "./agent-memory";
import type { BriefStore } from "./briefs";
import type { MemoryStore } from "./memory";
import type { ItemSummary } from "./mcp/door-contracts";
import type { DoorRepository } from "./mcp/door-repository";
import type { EdThreadView } from "./plugins/campus/ed-plugin";
import { computeCsrfToken, type LastCycleInfo } from "./settings";
import { loadTermCourses, type TermCourse } from "./term";
import { clientLabel, clientMark, clientTile, icon, sourceDot, sourceMark, sourceTile } from "./marks";
import {
  askChip,
  copyRow,
  emptyAsk,
  isHandedIn,
  itemHref,
  itemTitleLink,
  dayKey,
  empty,
  formatIn,
  memoryTitle,
  PANEL_SCRIPT,
  PANEL_STYLE,
  relative,
  safeZone,
  shortAgo,
  SOURCE_NAMES,
} from "./panel-kit";
import {
  CAMPUS_STYLE,
  type ChangeRow,
  isoWeek,
  markBriefsRead,
  markBriefsUnread,
  moveItem,
  type PlanRow,
  PLANS_JOIN_SQL,
  recentChanges,
  renderChangeDays,
  renderBriefs,
  renderChanges,
  renderDeadlines,
  renderDeadlinesIcs,
  renderEdThread,
  renderPlans,
  renderSearch,
  renderSearchJson,
  renderUnit,
  renderUnits,
  setPlanItemStatus,
  togglePlanItem,
} from "./panel-campus";
import { handleNotificationsPost, renderNotificationsPage } from "./panel-notifications";
import { renderMemoryPage, renderMemorySearchJson, saveMemoryEntry, undoMemoryChange } from "./panel-memory";
import { handleImportApi, handleImportDecide, handleImportPost, handleInstructionsApi, handleInstructionsPost, handleStaffImport } from "./panel-import";
import { handlePanelBootstrap, handlePanelConnectApi, handlePanelEdApi, handlePanelItemApi, handlePanelMemoryHistoryApi, handlePanelUnitApi, matchPanelUnitApiCode } from "./panel-api";
import { type DeploymentInfo, renderDeployment, renderExport, renderPlaybooks, saveEmailSignIn } from "./panel-setup";
import { BOARD_SCRIPT, BOARD_STYLE, type BoardSlot, handleBoardPost, loadBoard, renderBoard, type WidgetContent, type WidgetId, WIDGETS } from "./panel-board";
import { PLAYBOOKS } from "./playbooks";
import { handleWidgetsPost, loadWidgetState, resolveTerm, saveWidgetState } from "./panel-widgets";
import { handleTimetablePost, loadTimetable } from "./timetable";
import { checklistProgress, listChecklistItems } from "./widgets/checklist.js";
import { handleAgentApi, handleAgentDecide, handleAgentPendingApi, handleAgentRules } from "./panel-agent";
import type { ToolResult } from "./pass/catalog-tools";
import { computeSessionScope, escapeHtml, extractPanelFragment, htmlResponse, panelHtmlResponse, renderPage } from "./ui";

export { relative } from "./panel-kit";

export interface PanelRuntime {
  db: D1Database;
  // The public demo deployment (UNICORN_DEMO): seeded data, no setup checklist.
  demo?: boolean;
  // ISO timestamp when this visitor's ephemeral demo copy expires (hosted demo mode only).
  demoExpiresAt?: string | null;
  // Non-secret public display handle for the demo session (never a cookie or auth token).
  demoSessionId?: string | null;
  adminToken: string; // CSRF key, as on /settings
  memory: MemoryStore;
  activity: ActivityLog;
  briefs: BriefStore;
  repo: DoorRepository;
  timezone: string;
  gradeScale: GradeScaleId;
  /** The chat app panel prompts open in; null asks each time. */
  askClient?: AskClient | null;
  lastCycle: LastCycleInfo;
  itemCounts: Record<string, number>;
  configuredSources: number;
  schedulerRunning: boolean;
  doorUrl: string;
  bearerToken: string | null;
  bearerLabel: string; // "MCP_TOKEN" on a Worker, "personal access token" when hosted
  grants: GrantSummary[];
  hosted: boolean;
  // Self-deployed Workers only (src/index.ts); the hosted server leaves it unset and has no
  // Deployment page.
  deployment?: DeploymentInfo;
  // Reads one Ed thread live with the stored Ed token; unset when Ed isn't connected.
  edThread?: (threadId: number) => Promise<EdThreadView>;
  // Preloaded overview board slots from a batched settings read (avoids a second D1 RTT).
  preloadedBoard?: import("./panel-board").BoardSlot[];
  // Schedules non-critical background writes (e.g. activity audit rows) off the hot HTTP response path.
  waitUntil?: (promise: Promise<unknown>) => void;
  // Epoch snapshot captured before building this runtime so bootstrap/unit caches never
  // store stale runtime fields under a newer epoch.
  startBootstrapEpoch?: string;
  startDataEpoch?: number;
  now?: () => Date;
  /** /mcp serves the campus pass (ADR-0069): the panel speaks its tools and leaves memory out. */
  pass?: boolean;
  /** Runs an agent action the student approved on the panel (campus pass). */
  runPassAction?: (payload: Record<string, unknown>) => Promise<ToolResult>;
}



function wantsJson(request: Request): boolean {
  return request.headers.get("x-unicorn-ajax") === "1" || (request.headers.get("accept") ?? "").includes("application/json");
}

export async function handlePanel(request: Request, runtime: PanelRuntime): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/panel";

  if (request.method === "POST") {
    const ajax = wantsJson(request);
    if (request.headers.get("origin") !== url.origin) {
      return ajax ? Response.json({ ok: false, error: "Invalid request origin." }, { status: 403 }) : new Response("Invalid request origin.", { status: 403 });
    }
    const form = await request.formData();
    if (String(form.get("csrf") ?? "") !== (await computeCsrfToken(runtime.adminToken))) {
      const msg = "Invalid form token. Reload the page and try again.";
      return ajax ? Response.json({ ok: false, error: msg }, { status: 403 }) : new Response(msg, { status: 403 });
    }
    if (path === "/panel/agent/decide") return handleAgentDecide(runtime, form);
    if (path === "/panel/agent/rules") return handleAgentRules(runtime, form);
    if (path === "/panel/memory/undo") return undoMemoryChange(runtime, form, url, ajax);
    if (path === "/panel/memory/import") return handleImportPost(runtime, form);
    if (path === "/panel/memory/import/decide") return handleImportDecide(runtime, form);
    if (path === "/panel/memory/import/staff") return handleStaffImport(runtime);
    if (path === "/panel/memory/instructions") return handleInstructionsPost(runtime, form);
    const memoryMatch = path.match(/^\/panel\/memory\/(user|notes|corrections)$/);
    if (memoryMatch) {
      return saveMemoryEntry(runtime, memoryMatch[1] as MemoryTarget, form, url, ajax);
    }
    if (path === "/panel/briefs/read") return markBriefsRead(runtime, form, url, ajax);
    if (path === "/panel/briefs/unread") return markBriefsUnread(runtime, form, url, ajax);
    if (path === "/panel/label") return moveItem(runtime, form, url, ajax);
    if (path === "/panel/plans/toggle") return togglePlanItem(runtime, form, url, ajax);
    if (path === "/panel/plans/status") return setPlanItemStatus(runtime, form);
    if (path === "/panel/deadlines/mark") return handleDeadlineMarkPost(runtime.db, form, runtime.now ? runtime.now() : new Date(), runtime.activity);
    if (path === "/panel/memory/suggestion") return handleCandidatePost(runtime.db, runtime.memory, runtime.activity, form, runtime.now ? runtime.now() : new Date());
    if (path === "/panel/board") return handleBoardPost(runtime.db, form, url, ajax);
    if (path === "/panel/widgets") {
      const now = runtime.now ? runtime.now() : new Date();
      return handleWidgetsPost(runtime.db, form, now, async (state) =>
        resolveTerm(
          runtime.db,
          state,
          await loadTimetable(runtime.db),
          safeZone(runtime.timezone),
          now,
          (await loadTermCourses(runtime.db).catch((): TermCourse[] => [])).find((course) => course.term)?.term ?? null,
        ),
      );
    }
    if (path === "/panel/notes") {
      const now = runtime.now ?? (() => new Date());
      const waker = runtime.demo ? undefined : createWaker({ db: runtime.db, adminToken: runtime.adminToken, now, mcpUrl: runtime.doorUrl, panelUrl: url.origin, background: runtime.waitUntil });
      const pad = await loadWidgetState(runtime.db);
      const scratchpad = {
        text: pad.notes,
        updatedAt: pad.notesUpdatedAt,
        // Re-read before writing, so a term or option saved meanwhile is kept.
        clear: async () => saveWidgetState(runtime.db, { ...(await loadWidgetState(runtime.db)), notes: "", notesUpdatedAt: null }, now()),
      };
      return handleNotesPost(runtime.db, form, now(), waker, scratchpad);
    }
    if (path === "/panel/agent-hooks") {
      // The public demo never calls out to an address a visitor typed.
      if (runtime.demo) return Response.json({ ok: false, error: "The demo can't wake an agent." }, { status: 403 });
      return handleAgentHooksPost(new AgentHooks(runtime.db, runtime.adminToken, runtime.now), form, { mcpUrl: runtime.doorUrl, panelUrl: url.origin });
    }
    if (path === "/panel/dreams") {
      // The demo never calls out, and has no agent to wake.
      if (runtime.demo) return Response.json({ ok: false, error: "The demo can't wake an agent." }, { status: 403 });
      const now = runtime.now ? runtime.now() : new Date();
      return handleDreamsPost(form, {
        db: runtime.db,
        adminToken: runtime.adminToken,
        now,
        timeZone: safeZone(runtime.timezone),
        origin: url.origin,
        health: async () => new D1MemoryStore(runtime.db, () => now).health(now),
      });
    }
    if (path === "/panel/timetable") {
      return handleTimetablePost(runtime.db, form, runtime.now ? runtime.now() : new Date(), safeZone(runtime.timezone));
    }
    if (path === "/panel/access" && runtime.deployment) return saveEmailSignIn(runtime, form, url);
    if (path.startsWith("/panel/notifications/")) return handleNotificationsPost(runtime, path, form, url, ajax);
    return new Response("Not found.", { status: 404 });
  }

  if (request.method !== "GET") {
    return new Response("Method not allowed.", { status: 405, headers: { allow: "GET, POST" } });
  }
  if (path === "/panel/api/bootstrap") {
    return handlePanelBootstrap(runtime, url, request);
  }
  if (path === "/panel/api/agent") return handleAgentApi(runtime, url);
  if (path === "/panel/api/agent/pending") return handleAgentPendingApi(runtime);
  if (path === "/panel/api/connect") {
    return handlePanelConnectApi(runtime, url);
  }
  if (path === "/panel/api/instructions") return handleInstructionsApi(runtime);
  if (path === "/panel/api/memory-import") {
    return handleImportApi(runtime);
  }
  if (path === "/panel/api/memory-history") {
    return handlePanelMemoryHistoryApi(runtime, url.searchParams.get("entry") ?? "");
  }
  const unitApiCode = matchPanelUnitApiCode(path);
  if (unitApiCode) {
    return handlePanelUnitApi(runtime, unitApiCode, request);
  }
  const edApiMatch = path.match(/^\/panel\/api\/ed\/(\d{1,12})$/);
  if (edApiMatch) {
    return handlePanelEdApi(runtime, Number(edApiMatch[1]));
  }
  if (path === "/panel/api/item") {
    return handlePanelItemApi(runtime, url.searchParams.get("key") ?? "");
  }
  if (path === "/panel/api/search") {
    return renderSearchJson(runtime, url);
  }
  if (path === "/panel/api/memory-search") {
    return renderMemorySearchJson(runtime, url);
  }
  const sessionScope = await computeSessionScope(runtime.adminToken);
  if (path === "/panel/api/preload") {
    return renderPreloadBundle(runtime, url, sessionScope);
  }
  const respond = (html: string) => panelHtmlResponse(request, html, 200, { sessionScope });
  switch (path) {
    case "/panel":
      return respond(await renderOverview(runtime));
    case "/panel/activity":
      return respond(await renderActivity(runtime, url));
    case "/panel/memory":
      return respond(await renderMemoryPage(runtime, url));
    case "/panel/connect":
      // Carries the live door bearer token: strictly no-store, never ETag-cached or prefetched.
      return htmlResponse(await renderConnect(runtime, url));
    case "/panel/changes":
      return respond(await renderChanges(runtime, url));
    case "/panel/due":
      return respond(await renderDeadlines(runtime, url));
    case "/panel/due.ics":
      return renderDeadlinesIcs(runtime, url);
    case "/panel/units":
      return respond(await renderUnits(runtime));
    case "/panel/grades":
      return respond(await renderGrades(runtime));
    case "/panel/briefs":
      return respond(await renderBriefs(runtime, url));
    case "/panel/plans":
      return respond(await renderPlans(runtime, url));
    case "/panel/search":
      return respond(await renderSearch(runtime, url));
    case "/panel/notifications":
      return renderNotificationsPage(runtime, url, request, sessionScope);
    case "/panel/playbooks":
      return respond(await renderPlaybooks(runtime));
    case "/panel/export":
      return renderExport(runtime);
    case "/panel/deployment": {
      const page = await renderDeployment(runtime, url);
      return page ? respond(page) : new Response(null, { status: 303, headers: { location: new URL("/account", url).toString() } });
    }
    default: {
      const thread = path.match(/^\/panel\/ed\/(\d{1,12})$/);
      if (thread) return respond(await renderEdThread(runtime, Number(thread[1])));
      const unit = path.match(/^\/panel\/units\/([A-Za-z0-9._-]{2,24})$/);
      if (unit) {
        const page = await renderUnit(runtime, decodeURIComponent(unit[1]), url);
        if (page) return respond(page);
      }
      return new Response("Not found.", { status: 404 });
    }
  }
}

// --- overview -----------------------------------------------------------------
//
// One sentence on top says the most urgent thing (overdue work, else the next deadline). Below
// it, the board (panel-board.ts): widgets the student arranges, sizes and hides themselves.

interface OverviewPreload {
  courses?: TermCourse[];
  upcoming?: ItemSummary[];
  unreadBriefs?: Awaited<ReturnType<PanelRuntime["briefs"]["list"]>>;
  unreadCount?: number;
  stats?: Awaited<ReturnType<ActivityLog["stats"]>>;
  recent?: ActivityEntry[];
  memory?: Awaited<ReturnType<typeof readAllMemory>>;
  csrf?: string;
  changes?: ChangeRow[];
  grades?: GradeRow[];
  plan?: { content: string; updated_at: string } | null;
  board?: BoardSlot[];
}

async function renderOverview(runtime: PanelRuntime, preloaded?: OverviewPreload): Promise<string> {
  const now = runtime.now ? runtime.now() : new Date();
  const zone = safeZone(runtime.timezone);
  const week = isoWeek(now.toISOString(), zone);
  const [courses, upcoming, unreadBriefs, unreadCount, stats, recent, memory, csrf, changes, grades, plan, board] = await Promise.all([
    preloaded?.courses ? Promise.resolve(preloaded.courses) : loadTermCourses(runtime.db).catch((): TermCourse[] => []),
    preloaded?.upcoming ? Promise.resolve(preloaded.upcoming) : runtime.repo.upcoming({ days: 14, includeOverdue: true, now }).catch((): ItemSummary[] => []),
    preloaded?.unreadBriefs ? Promise.resolve(preloaded.unreadBriefs) : runtime.briefs.list({ unreadOnly: true, limit: 5 }).catch(() => []),
    preloaded?.unreadCount !== undefined
      ? Promise.resolve(preloaded.unreadCount)
      : runtime.briefs.countUnread
        ? runtime.briefs.countUnread().catch(() => 0)
        : runtime.briefs
            .list({ unreadOnly: true, limit: 1000 })
            .then((list) => list.length)
            .catch(() => 0),
    preloaded?.stats ? Promise.resolve(preloaded.stats) : runtime.activity.stats(now),
    preloaded?.recent ? Promise.resolve(preloaded.recent) : runtime.activity.list({ limit: 8 }),
    preloaded?.memory ? Promise.resolve(preloaded.memory) : readAllMemory(runtime.memory),
    preloaded?.csrf ? Promise.resolve(preloaded.csrf) : computeCsrfToken(runtime.adminToken),
    preloaded?.changes ? Promise.resolve(preloaded.changes) : recentChanges(runtime.db, { limit: 8 }).catch(() => []),
    preloaded?.grades ? Promise.resolve(preloaded.grades) : loadGrades(runtime.db).catch((): GradeRow[] => []),
    preloaded && "plan" in preloaded
      ? Promise.resolve(preloaded.plan ?? null)
      : runtime.db
          .prepare("SELECT content, updated_at FROM plans WHERE kind = 'weekly' AND subject = ?")
          .bind(week)
          .first<{ content: string; updated_at: string }>()
          .catch(() => null),
    preloaded?.board ? Promise.resolve(preloaded.board) : runtime.preloadedBoard ? Promise.resolve(runtime.preloadedBoard) : loadBoard(runtime.db),
  ]);
  const totalItems = Object.values(runtime.itemCounts).reduce((sum, count) => sum + count, 0);
  const user = memory.find((view) => view.target === "user")!;
  // Work from a unit outside this term's set (last semester's leftovers) is not on the board.
  const termCodes = new Set(courses.map((entry) => entry.code));
  const current = upcoming.filter((item) => termCodes.size === 0 || !item.course || termCodes.has(item.course));
  const overdue = current.filter((item) => item.dueAt && Date.parse(item.dueAt) < now.getTime() && !isHandedIn(item.state));
  const ahead = current.filter((item) => !item.dueAt || Date.parse(item.dueAt) >= now.getTime());

  const content: Partial<Record<WidgetId, WidgetContent>> = {
    due: { title: WIDGETS.due, count: overdue.length + ahead.length, more: { href: "/panel/due", label: "All deadlines" }, body: renderAgenda(overdue, ahead.slice(0, 12), zone, now) },
    changes: {
      title: WIDGETS.changes,
      more: { href: "/panel/changes", label: "All" },
      body: changes.length ? renderChangeDays(changes, zone, now) : empty("changes", "Nothing yet. Changes show up after each sync."),
    },
    units: { title: WIDGETS.units, more: { href: "/panel/units", label: "All units" }, body: renderUnitRows(courses, ahead, now) },
    briefs: {
      title: WIDGETS.briefs,
      count: unreadCount,
      more: { href: "/panel/briefs", label: "Briefs" },
      body: unreadBriefs.length
        ? `<ul class="list">${unreadBriefs
            .slice(0, 5)
            .map((brief) => `<li><a class="grow plain brief-line" href="/panel/briefs"><span class="tile-mark sm ev ev-notice-posted">${icon("brief", "")}</span><span class="truncate">${escapeHtml(brief.title)}</span></a><span class="end">${escapeHtml(shortAgo(brief.createdAt, now))}</span></li>`)
            .join("")}</ul>`
        : empty("check", "You're caught up."),
    },
    plan: { title: WIDGETS.plan, more: { href: "/panel/plans", label: "Plans" }, body: renderPlanSummary(plan, week, csrf, now) },
    grades: {
      title: WIDGETS.grades,
      more: { href: "/panel/grades", label: "All grades" },
      body: renderGradesWidget(grades, runtime.gradeScale),
    },
    agents: { title: WIDGETS.agents, more: { href: "/panel/activity", label: "Log" }, body: renderAgentSummary(stats, now) },
    profile: {
      title: WIDGETS.profile,
      more: { href: "/panel/memory", label: "Edit" },
      body: user.entries.length
        ? `<ul class="list profile">${user.entries
            .slice(0, 6)
            .map((entry) => `<li><span class="grow">${escapeHtml(entry)}</span></li>`)
            .join("")}</ul>`
        : emptyAsk("memory", "Your agent hasn't written a profile yet.", "Get to know me."),
    },
    calls: {
      title: WIDGETS.calls,
      more: { href: "/panel/activity", label: "Full log" },
      body: recent.length ? renderRecentTable(recent, now) : empty("activity", "No agent calls yet."),
    },
  };

  const connected = runtime.grants.length > 0 || stats.toolCalls24h > 0 || stats.clients7d.length > 0;
  const checklist = [
    // Self-deployed only: the hosted server has its own sign-in.
    ...(runtime.deployment
      ? [
          {
            done: Boolean(runtime.deployment.emailSignIn),
            title: "Sign in with email",
            text: "A code by email instead of the admin token.",
            href: "/panel/deployment#email-sign-in",
            cta: "Set up",
          },
        ]
      : []),
    {
      done: runtime.configuredSources > 0,
      title: "Add a source",
      text: runtime.hosted ? "Ed, Moodle, Canvas or Gmail. Tokens are stored encrypted." : "Paste a token in Sources, or set it with wrangler secret put.",
      href: "/settings",
      cta: "Sources",
    },
    { done: totalItems > 0, title: "First sync", text: "Automatic every hour, or start it now.", href: "/settings", cta: "Sync now" },
    {
      done: connected,
      title: "Connect your AI",
      text: "Claude, ChatGPT, Claude Code or any MCP client.",
      href: "/panel/connect",
      cta: "Connect",
    },
    { done: user.entries.length > 0, title: "Introduce yourself", text: "Ask your agent “get to know me”; it writes your profile.", href: "/panel/memory", cta: "Profile" },
  ];
  const doneCount = checklist.filter((step) => step.done).length;
  const asks = connected ? renderAsks({ overdue, ahead, hasPlan: Boolean(plan), hasProfile: user.entries.length > 0 }) : "";
  const setup =
    doneCount === checklist.length || runtime.demo
      ? ""
      : `<section class="card setup" aria-labelledby="setup-title">
      <div class="card-head row">
        <div><h2 id="setup-title">Get started</h2><p class="card-sub">${doneCount} of ${checklist.length} done</p></div>
        <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${checklist.length}" aria-valuenow="${doneCount}"><span style="width:${(doneCount / checklist.length) * 100}%"></span></div>
      </div>
      <ol class="setup-steps">${checklist
        .map(
          (step) => `<li class="${step.done ? "done" : ""}">
          <span class="setup-num" aria-hidden="true">${step.done ? icon("check") : ""}</span>
          <div><h3>${step.title}${step.done ? '<span class="sr-only"> (done)</span>' : ""}</h3><p>${step.text}</p>${step.done ? "" : `<a class="more" href="${step.href}">${step.cta}${icon("arrow")}</a>`}</div>
        </li>`,
        )
        .join("")}</ol>
    </section>`;

  const syncState = runtime.schedulerRunning
    ? ""
    : `<a class="sync-stopped" href="${runtime.hosted ? "/settings" : "/panel/deployment"}"><span class="dot" aria-hidden="true"></span>Sync stopped</a>`;
  const demoMark = runtime.demo ? `<span class="demo-pill" title="Seeded demo data, refreshed daily">Demo data</span>` : "";
  const actions = `${demoMark}${syncState}<button type="button" class="secondary" data-board-edit>${icon("edit")}Customize</button><form method="post" action="/settings/sync-now" style="margin:0"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><button type="submit" class="secondary">${icon("sync")}Sync now</button></form>`;

  return renderPage({
    title: "Unicorn — overview",
    active: "/panel",
    heading: headline(overdue, ahead, zone, now),
    subtitle: standfirst({ now, zone, overdue, ahead }),
    body: `${setup}${asks}${renderBoard(board, content, csrf)}${PANEL_STYLE}${CAMPUS_STYLE}${BOARD_STYLE}${OVERVIEW_STYLE}${PANEL_SCRIPT}${BOARD_SCRIPT}`,
    wide: true,
    actions,
    preloadEnabled: !runtime.hosted,
  });
}

// Up to three lines to say to the agent, picked from what the board shows. Each one starts a
// playbook; the agent does the work and writes the plan or brief back here.
function renderAsks(input: { overdue: ItemSummary[]; ahead: ItemSummary[]; hasPlan: boolean; hasProfile: boolean }): string {
  const lines: string[] = [];
  if (!input.hasProfile) lines.push("Get to know me.");
  if (input.overdue.length) lines.push("Catch me up.");
  if (!input.hasPlan) lines.push("Plan my week.");
  const assessment = [...input.overdue, ...input.ahead].find((item) => item.kind === "assessment" && !isHandedIn(item.state));
  if (assessment) lines.push(`Break ${assessment.course ? `${assessment.course} ` : ""}${assessment.title} into daily tasks.`);
  lines.push("What did staff post on the forums today?");
  return `<nav class="asks" aria-label="Ask your agent"><span class="asks-label">Ask your agent</span>${lines
    .slice(0, 3)
    .map(askChip)
    .join("")}<a class="asks-more" href="/panel/playbooks">All playbooks</a></nav>`;
}

// The page's one line: what needs you first. The unit, time and the rest go in the subtitle.
function headline(overdue: ItemSummary[], ahead: ItemSummary[], zone: string, now: Date): string {
  if (overdue.length) {
    const first = overdue[0];
    return `<span class="h-overdue">${escapeHtml(first.title)}</span> is ${escapeHtml(lateBy(first.dueAt!, now))} late`;
  }
  const next = nextDue(ahead);
  if (!next) return "Nothing due in the next two weeks";
  return `${escapeHtml(next.title)}, due ${escapeHtml(dueDay(next.dueAt!, zone, now))}`;
}

function standfirst(input: { now: Date; zone: string; overdue: ItemSummary[]; ahead: ItemSummary[] }): string {
  const { now, zone, overdue, ahead } = input;
  const weekAhead = ahead.filter((item) => item.dueAt && !isHandedIn(item.state) && Date.parse(item.dueAt) - now.getTime() < 7 * 86_400_000);
  const lead = overdue[0] ?? nextDue(ahead);
  const parts: string[] = [];
  if (lead?.dueAt) {
    const time = formatIn(lead.dueAt, zone, { hour: "2-digit", minute: "2-digit", hour12: false });
    parts.push(`${lead.course ? `${escapeHtml(lead.course)} at ` : "At "}${escapeHtml(time)}.`);
  }
  if (overdue.length > 1) parts.push(`${overdue.length - 1} more overdue.`);
  const more = overdue.length ? weekAhead.length : Math.max(0, weekAhead.length - 1);
  parts.push(more ? `${more} more due this week.` : lead ? "Nothing else this week." : "");
  return parts.filter(Boolean).join(" ");
}

function nextDue(ahead: ItemSummary[]): ItemSummary | undefined {
  return ahead.find((item) => item.dueAt && !isHandedIn(item.state));
}

// "3 days", "5 hours"
function lateBy(iso: string, now: Date): string {
  const hours = Math.max(1, Math.round((now.getTime() - Date.parse(iso)) / 3_600_000));
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return `${days} days`;
}

// "today", "tomorrow", "Friday", "3 Dec"
function dueDay(iso: string, zone: string, now: Date): string {
  const day = dayKey(iso, zone);
  if (day === dayKey(now.toISOString(), zone)) return "today";
  if (day === dayKey(new Date(now.getTime() + 86_400_000).toISOString(), zone)) return "tomorrow";
  if (Date.parse(iso) - now.getTime() < 6 * 86_400_000) return formatIn(iso, zone, { weekday: "long" });
  return formatIn(iso, zone, { day: "numeric", month: "short" });
}

function renderAgenda(overdue: ItemSummary[], ahead: ItemSummary[], zone: string, now: Date): string {
  if (overdue.length === 0 && ahead.length === 0) {
    return empty("check", "Nothing due in the next two weeks.");
  }
  const row = (item: ItemSummary) => {
    const title = itemTitleLink(item);
    const mark = sourceMark(item.source);
    const left = item.dueAt ? Date.parse(item.dueAt) - now.getTime() : Infinity;
    const urgency = isHandedIn(item.state) ? "handed-in" : left < 0 ? "late" : left < 48 * 3_600_000 ? "soon" : "";
    return `<li class="${urgency}">
      <span class="grow due-row"><i class="urgency" aria-hidden="true"></i>${item.course ? `<a class="badge course" href="/panel/units/${encodeURIComponent(item.course)}">${escapeHtml(item.course)}</a>` : ""}<span class="truncate" title="${escapeHtml(item.title)}${mark ? ` · ${mark.name}` : ""}">${title}</span></span>
      <span class="end">${item.dueAt ? escapeHtml(left < 0 ? relative(item.dueAt, now) : formatIn(item.dueAt, zone, { hour: "2-digit", minute: "2-digit", hour12: false })) : ""}</span>
    </li>`;
  };
  const late = overdue.length
    ? `<div class="day late"><div class="day-label"><span class="dow">Late</span><span class="dom tabular">${overdue.length}</span></div><ul class="list">${overdue.map(row).join("")}</ul></div>`
    : "";
  const groups = new Map<string, ItemSummary[]>();
  for (const item of ahead) {
    const key = item.dueAt ? dayKey(item.dueAt, zone) : "";
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(item);
  }
  const today = dayKey(now.toISOString(), zone);
  const days = [...groups.entries()]
    .map(([key, group]) => {
      const first = group[0].dueAt ?? now.toISOString();
      const label = key === today ? "Today" : formatIn(first, zone, { weekday: "short" });
      return `<div class="day${key === today ? " today" : ""}">
        <div class="day-label"><span class="dow">${escapeHtml(label)}</span><span class="dom tabular">${escapeHtml(formatIn(first, zone, { day: "numeric" }))}</span></div>
        <ul class="list">${group.map(row).join("")}</ul>
      </div>`;
    })
    .join("");
  const nowLine = `<div class="now-line" role="separator" aria-label="Now"><span>Now ${escapeHtml(formatIn(now.toISOString(), zone, { hour: "2-digit", minute: "2-digit", hour12: false }))}</span></div>`;
  return `<div class="agenda">${late}${nowLine}${days || empty("check", "Nothing else in the next two weeks.")}</div>`;
}

function renderUnitRows(courses: TermCourse[], ahead: ItemSummary[], now: Date): string {
  if (!courses.length) return empty("units", "Units appear after the first sync.");
  return `<ul class="list unit-rows">${courses
    .map((course) => {
      const due = ahead.filter((item) => item.course === course.code && item.dueAt && !isHandedIn(item.state));
      const next = due[0];
      return `<li>
        <a class="grow plain unit-line" href="/panel/units/${encodeURIComponent(course.code)}"><span class="badge course">${escapeHtml(course.code)}</span><span class="unit-text"><span class="truncate">${escapeHtml(course.title ?? "")}</span><span class="unit-next truncate">${next ? `Next: ${escapeHtml(next.title)}, ${escapeHtml(relative(next.dueAt!, now))}` : "Nothing due in two weeks"}</span></span></a>
        <span class="end">${due.length ? `<span class="badge tabular" title="Due in the next two weeks">${due.length} due</span>` : ""}</span>
      </li>`;
    })
    .join("")}</ul>`;
}

function renderPlanSummary(plan: { content: string; updated_at: string } | null, week: string, csrf: string, now: Date): string {
  if (!plan) return emptyAsk("plan", "No plan for this week.", "Plan my week.");
  const items = listChecklistItems(plan.content);
  const { done, total } = checklistProgress(plan.content);
  const open = items.filter((item) => !item.checked).slice(0, 5);
  return `<div class="plan-sum" data-overview-plan data-plan-key="weekly:${escapeHtml(week)}" data-total="${total}" data-done="${done}">
      <div class="plan-meter"><strong class="tabular" data-plan-meter-ratio>${done}/${total}</strong><span class="progress" aria-hidden="true"><span style="width:${total ? (done / total) * 100 : 0}%"></span></span></div>
      ${
        open.length
          ? `<ul class="list plan-open tasks">${open
              .map(
                (item) =>
                  `<li data-task-line="${item.line}"><form method="post" action="/panel/plans/toggle" class="overview-task">
                    <input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><input type="hidden" name="kind" value="weekly"><input type="hidden" name="subject" value="${escapeHtml(week)}">
                    <input type="hidden" name="line" value="${item.line}"><input type="hidden" name="text" value="${escapeHtml(item.text)}"><input type="hidden" name="checked" value="1"><input type="hidden" name="expectedUpdatedAt" value="${escapeHtml(plan.updated_at)}"><input type="hidden" name="back" value="/panel">
                    <button type="submit" class="tick tick-sm" aria-pressed="false" aria-label="Tick: ${escapeHtml(item.text)}">${icon("check")}</button>
                    <span class="task-text grow truncate">${escapeHtml(item.text.replace(/[*_`]/g, ""))}</span>
                  </form></li>`,
              )
              .join("")}</ul>`
          : `<p class="muted small">All done. Updated ${escapeHtml(relative(plan.updated_at, now))}.</p>`
      }
    </div>`;
}

function renderAgentSummary(stats: Awaited<ReturnType<ActivityLog["stats"]>>, now: Date): string {
  const weekCalls = stats.daily7d.reduce((sum, day) => sum + day.calls, 0);
  if (!weekCalls) return `${empty("agents", "No agent calls in the last 7 days.")}<a class="more" href="/panel/connect">Connect one${icon("arrow")}</a>`;
  const clients = stats.clients7d
    .slice(0, 3)
    .map((client) => `<li><span class="grow client-row">${clientTile(client.actor, "sm")}<span class="truncate">${escapeHtml(clientName(client.actor))}</span></span><span class="end tabular">${client.calls} · ${escapeHtml(shortAgo(client.lastAt, now))}</span></li>`)
    .join("");
  return `<p class="agent-line"><strong class="tabular">${weekCalls}</strong> calls in 7 days${stats.errors24h ? `, <span class="state bad">${stats.errors24h} failed today</span>` : ""}</p>
    ${renderWeekChart(stats.daily7d)}
    ${clients ? `<ul class="list clients-sm">${clients}</ul>` : ""}`;
}

const OVERVIEW_STYLE = "";

// Neutral on purpose: more or fewer agent calls is neither good nor bad. Failures have their own chip.
function trendChip(current: number, previous: number): string {
  if (!previous && !current) return "";
  if (!previous) return `<span class="trend" title="none the day before">new</span>`;
  const change = Math.round(((current - previous) / previous) * 100);
  return `<span class="trend" title="vs the day before">${change > 0 ? "↑" : change < 0 ? "↓" : ""} ${Math.abs(change)}%</span>`;
}

const CHART_SHORT_FMT = new Intl.DateTimeFormat("en-AU", { weekday: "short", timeZone: "UTC" });
const CHART_FULL_FMT = new Intl.DateTimeFormat("en-AU", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" });

function renderWeekChart(days: Array<{ day: string; calls: number; errors: number }>): string {
  const peak = Math.max(...days.map((day) => day.calls), 1);
  const step = niceStep(peak);
  const top = Math.max(step * 4, step * Math.ceil(peak / step));
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, index) => top - index * step);
  const bars = days
    .map((day, index) => {
      const date = new Date(`${day.day}T12:00:00Z`);
      const label = CHART_SHORT_FMT.format(date);
      const full = CHART_FULL_FMT.format(date);
      const ok = day.calls - day.errors;
      return `<div class="bar-col${index === days.length - 1 ? " today" : ""}" title="${escapeHtml(full)}: ${day.calls} call${day.calls === 1 ? "" : "s"}${day.errors ? `, ${day.errors} failed` : ""}">
        <div class="bar-stack">${day.errors ? `<span class="bar-err" style="height:${(day.errors / top) * 100}%"></span>` : ""}<span class="bar-ok" style="height:${(ok / top) * 100}%"></span></div>
        <span class="bar-label">${escapeHtml(label)}</span>
      </div>`;
    })
    .join("");
  return `<div class="chart" role="img" aria-label="Agent calls per day, last 7 days: ${days.map((day) => day.calls).join(", ")}">
    <div class="chart-y">${ticks.map((tick) => `<span>${tick}</span>`).join("")}</div>
    <div class="chart-plot"><div class="chart-grid">${ticks.map(() => "<i></i>").join("")}</div><div class="chart-bars">${bars}</div></div>
  </div>`;
}

function niceStep(peak: number): number {
  const raw = peak / 4;
  const power = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  const unit = raw / power;
  return Math.max(1, (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power);
}

function renderRecentTable(entries: ActivityEntry[], now: Date): string {
  const rows = entries
    .map((entry) => {
      const who = entry.kind === "sync" || entry.kind === "system" ? `<span class="who">${clientTile("scheduler", "md")}<span class="who-name">Hourly sync</span></span>` : `<span class="who">${clientTile(entryActor(entry), "md")}<span class="who-name">${escapeHtml(clientName(entryActor(entry)))}</span></span>`;
      const what =
        entry.kind === "tool"
          ? `<span class="tool">${escapeHtml(entry.name)}</span>`
          : entry.kind === "sync"
            ? `<span class="what">${sourceTile(entry.name, "sm")}${escapeHtml(SOURCE_NAMES[entry.name] ?? entry.name)}</span>`
            : `<span class="what">${escapeHtml(memoryTitle(entry.name))}</span>`;
      const result = entry.status === "ok" ? '<span class="state">ok</span>' : `<span class="state bad">${escapeHtml(entry.errorCode ?? "error")}</span>`;
      return `<tr><td>${who}</td><td>${what}</td><td class="muted truncate-cell">${escapeHtml(summarize(entry))}</td><td>${result}</td><td class="num">${escapeHtml(shortAgo(entry.at, now))}</td></tr>`;
    })
    .join("");
  return `<div class="table-wrap"><table><thead><tr><th>Who</th><th>What</th><th>Details</th><th>Result</th><th class="num">When</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function renderFeed(entries: ActivityEntry[], now: Date): string {
  if (entries.length === 0) {
    return empty("activity", "No activity yet.");
  }
  return `<ul class="list feed">${entries
    .map((entry) => {
      const failed = entry.status !== "ok";
      return `<li${failed ? ' class="failed"' : ""}>
        <span class="grow feed-row">${entryMark(entry)}<span class="feed-text">${feedSentence(entry)}${failed ? ` <span class="badge error">${escapeHtml(entry.errorCode ?? "error")}</span>` : ""}</span></span>
        <span class="end" title="${escapeHtml(entry.at)}">${escapeHtml(shortAgo(entry.at, now))}</span>
      </li>`;
    })
    .join("")}</ul>`;
}

function entryActor(entry: ActivityEntry): string | null {
  if (entry.kind === "tool") return entry.actor ?? (entry.via === "mcp_token" ? "mcp_token" : entry.via);
  if (entry.kind === "memory") return entry.actor ?? entry.via;
  return entry.via;
}

function entryMark(entry: ActivityEntry): string {
  if (entry.kind === "sync") return sourceTile(entry.name, "sm");
  if (entry.kind === "system") return clientTile("scheduler", "sm");
  return clientTile(entryActor(entry), "sm");
}

function feedSentence(entry: ActivityEntry): string {
  const who = `<strong>${escapeHtml(clientName(entryActor(entry)))}</strong>`;
  const summary = summarize(entry);
  if (entry.kind === "tool") {
    return `${who} called <span class="tool">${escapeHtml(entry.name)}</span>${summary ? ` <span class="muted">${escapeHtml(summary)}</span>` : ""}`;
  }
  if (entry.kind === "sync") {
    return `Synced <strong>${escapeHtml(SOURCE_NAMES[entry.name] ?? entry.name)}</strong> <span class="muted">${escapeHtml(summary)}</span>`;
  }
  if (entry.kind === "memory") {
    return `${who} updated <strong>${escapeHtml(memoryTitle(entry.name))}</strong>${summary ? ` <span class="muted">${escapeHtml(summary)}</span>` : ""}`;
  }
  return `<strong>${escapeHtml(entry.name)}</strong>${summary ? ` <span class="muted">${escapeHtml(summary)}</span>` : ""}`;
}

function clientName(actor: string | null): string {
  const mark = clientMark(actor);
  return mark.id === "other" || mark.id === "token" || mark.id === "unicorn" || mark.id === "scheduler" || !actor ? mark.name : actor;
}

// --- activity -----------------------------------------------------------------

const KIND_FILTERS: Array<{ kind: ActivityKind | null; label: string; icon: Parameters<typeof icon>[0] }> = [
  { kind: null, label: "All", icon: "activity" },
  { kind: "tool", label: "Agent calls", icon: "agents" },
  { kind: "sync", label: "Syncs", icon: "sync" },
  { kind: "memory", label: "Memory", icon: "memory" },
];

async function renderActivity(
  runtime: PanelRuntime,
  url: URL,
  preloaded?: { entries?: ActivityEntry[]; stats?: Awaited<ReturnType<ActivityLog["stats"]>> },
): Promise<string> {
  const now = runtime.now ? runtime.now() : new Date();
  const kindParam = url.searchParams.get("kind");
  const kind = (["tool", "sync", "memory", "system"] as const).find((value) => value === kindParam);
  const errorsOnly = url.searchParams.get("status") === "error";
  const beforeParam = Number(url.searchParams.get("before"));
  const before = Number.isFinite(beforeParam) && beforeParam > 0 ? beforeParam : undefined;
  const [entries, stats] = await Promise.all([
    preloaded?.entries && !kind && !errorsOnly && !before
      ? Promise.resolve(preloaded.entries)
      : runtime.activity.list({ kind, status: errorsOnly ? "error" : undefined, before, limit: 50 }),
    preloaded?.stats ? Promise.resolve(preloaded.stats) : runtime.activity.stats(now),
  ]);

  const query = (next: Record<string, string | undefined>) => {
    const params = new URLSearchParams();
    const merged = { kind, status: errorsOnly ? "error" : undefined, ...next };
    for (const [key, value] of Object.entries(merged)) {
      if (value) params.set(key, value);
    }
    const text = params.toString();
    return `/panel/activity${text ? `?${text}` : ""}`;
  };
  const filters = KIND_FILTERS.map(
    (filter) => `<a href="${query({ kind: filter.kind ?? undefined, before: undefined })}" data-filter-kind="${filter.kind ?? ""}" aria-current="${(filter.kind ?? undefined) === kind}">${icon(filter.icon)}${filter.label}</a>`,
  ).join("");
  const errorsToggle = `<div class="filters"><a href="${query({ status: errorsOnly ? undefined : "error", before: undefined })}" data-filter-errors="${errorsOnly ? "1" : "0"}" aria-current="${errorsOnly}">${icon("alert")}Errors only</a></div>`;
  const older = entries.length === 50 ? `<div class="pager"><a class="button secondary" href="${query({ before: String(entries.at(-1)!.id) })}">Older${icon("arrow")}</a></div>` : "";
  const weekCalls = stats.daily7d.reduce((sum, day) => sum + day.calls, 0);
  const week = weekCalls
    ? `<div class="act-week">
        <section class="card" aria-labelledby="week-title"><div class="card-head"><h2 id="week-title">This week</h2><p class="card-sub"><span class="tabular">${weekCalls}</span> agent call${weekCalls === 1 ? "" : "s"} in 7 days</p></div><div class="card-body">${renderWeekChart(stats.daily7d)}</div></section>
        <section class="card" aria-labelledby="top-title"><div class="card-head"><h2 id="top-title">Most used tools</h2><p class="card-sub">Share of this week's calls</p></div><div class="card-body">${renderTopTools(stats.topTools7d)}</div></section>
      </div>`
    : "";
  const statStrip = `<div class="stats">
      <div class="stat"><div class="stat-label">${icon("agents")}Agent calls · 24h</div><div class="stat-value">${stats.toolCalls24h}</div><div class="stat-hint">${stats.errors24h ? `<span class="state bad">${stats.errors24h} failed</span>` : '<span class="state">no errors</span>'}</div></div>
      <div class="stat"><div class="stat-label">${icon("sync")}Syncs · 24h</div><div class="stat-value">${stats.syncs24h}</div><div class="stat-hint">one per source per hour</div></div>
      <div class="stat"><div class="stat-label">${icon("connect")}Clients · 7 days</div><div class="stat-value">${stats.clients7d.length}</div><div class="stat-hint client-stack">${stats.clients7d
        .slice(0, 6)
        .map((client) => clientTile(client.actor, "sm"))
        .join("")}${stats.clients7d.length ? "" : "none yet"}</div></div>
    </div>`;

  const actFilter = entries.length
    ? `<div class="quick-filter-wrap"><input type="search" class="quick-filter" data-filter-target=".table-wrap tbody tr" placeholder="Filter log…" aria-label="Filter visible activity"><span class="quick-filter-count" aria-live="polite"></span></div>`
    : "";
  const body = `
    ${statStrip}
    ${week}
    <div class="toolbar" data-client-filter="activity" data-filter-complete="${!kind && !errorsOnly && !before && entries.length < 50 ? "1" : "0"}" data-active-kind="${escapeHtml(kind ?? "")}" data-active-errors="${errorsOnly ? "1" : "0"}"><div class="filters" data-filter-group="kind">${filters}</div>${errorsToggle}${actFilter}</div>
    ${entries.length ? renderActivityTable(entries, now) : `<section class="card">${empty("activity", "Nothing matches.")}</section>`}
    <section class="card filter-empty" hidden>${empty("activity", "Nothing matches.")}</section>
    ${older}
    ${PANEL_STYLE}
    ${PANEL_SCRIPT}`;
  return renderPage({
    title: "Unicorn — activity",
    active: "/panel/activity",
    heading: "Activity",
    subtitle: "Every agent call and source sync from the last 30 days, with arguments, timing and errors. Long text is stored as its length; credentials are never logged.",
    body,
    wide: true,
    preloadEnabled: !runtime.hosted,
  });
}

// One row per tool. The fill behind each row is its count against the busiest tool, so the
// leader always spans the row; the number on the right is its share of all calls.
function renderTopTools(tools: Array<{ name: string; calls: number }>): string {
  if (!tools.length) return empty("spark", "No tool calls this week.");
  const peak = tools[0].calls || 1;
  const total = tools.reduce((sum, tool) => sum + tool.calls, 0) || 1;
  return `<ol class="ranks">${tools
    .slice(0, 6)
    .map(
      (tool, index) =>
        `<li style="--fill:${Math.max(6, Math.round((tool.calls / peak) * 100))}%;--i:${index}"><span class="rank-name">${escapeHtml(tool.name)}</span><span class="rank-calls tabular">${tool.calls}</span><span class="rank-share tabular">${Math.round((tool.calls / total) * 100)}%</span></li>`,
    )
    .join("")}</ol>`;
}

function renderActivityTable(entries: ActivityEntry[], now: Date): string {
  if (entries.length === 0) {
    return empty("activity", "Nothing matches.");
  }
  const rows = entries
    .map((entry) => {
      const name = entry.kind === "sync" ? SOURCE_NAMES[entry.name] ?? entry.name : entry.kind === "memory" ? memoryTitle(entry.name) : entry.name;
      const what =
        entry.kind === "tool"
          ? `<span class="tool">${escapeHtml(name)}</span>`
          : `<span class="what">${entry.kind === "sync" ? sourceTile(entry.name, "sm") : `<span class="tile-mark sm mono">${icon(entry.kind === "memory" ? "memory" : "spark", "")}</span>`}${escapeHtml(name)}</span>`;
      const who =
        entry.kind === "sync" || entry.kind === "system"
          ? `<span class="who">${clientTile("scheduler", "md")}<span class="who-name">${entry.via === "manual" || entry.via === "sync-now" ? "Sync now" : "Hourly sync"}</span></span>`
          : `<span class="who">${clientTile(entryActor(entry), "md")}<span class="who-name">${escapeHtml(clientName(entryActor(entry)))}</span></span>`;
      const summary = summarize(entry);
      return `<tr data-act-kind="${escapeHtml(entry.kind)}" data-act-status="${escapeHtml(entry.status)}">
        <td class="when" title="${escapeHtml(entry.at)}">${escapeHtml(shortAgo(entry.at, now))}</td>
        <td>${who}</td>
        <td>${what}</td>
        <td>${entry.status === "ok" ? '<span class="state">ok</span>' : `<span class="state bad">${escapeHtml(entry.errorCode ?? "error")}</span>`}</td>
        <td class="num">${entry.durationMs === null ? "" : `${entry.durationMs} ms`}</td>
        <td><details><summary><span>${escapeHtml(summary || "details")}</span></summary><pre>${escapeHtml(JSON.stringify(entry.detail, null, 2))}</pre></details></td>
      </tr>`;
    })
    .join("");
  return `<div class="table-wrap"><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Result</th><th class="num">Time</th><th>Details</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function summarize(entry: ActivityEntry): string {
  const detail = entry.detail as Record<string, unknown>;
  if (entry.kind === "sync") {
    return `pulled ${detail.pulled ?? 0} · new ${detail.created ?? 0} · changed ${detail.updated ?? 0} · events ${detail.events ?? 0}`;
  }
  if (entry.kind === "memory") {
    const added = Array.isArray(detail.added) ? (detail.added as string[]) : [];
    const removed = Array.isArray(detail.removed) ? (detail.removed as string[]) : [];
    if (detail.status) return `${detail.status}${added.length ? `: +${added.join(", ")}` : ""}`;
    return [added.length ? `${added.length} added` : "", removed.length ? `${removed.length} removed` : ""].filter(Boolean).join(", ");
  }
  const args = detail.args && typeof detail.args === "object" ? Object.entries(detail.args as Record<string, unknown>) : [];
  const argText = args
    .slice(0, 3)
    .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(", ");
  const results = typeof detail.results === "number" ? ` → ${detail.results}` : "";
  return `${argText}${results}`.slice(0, 120);
}

// --- connect ------------------------------------------------------------------

// unicorn's own hourly cycle only pulls and diffs (no model). Reading, sorting and planning are the
// scheduled playbooks, and those run in the user's AI client: one daily task that calls them.
export const DAILY_RUN_PROMPT = [
  "Daily unicorn run. Use the unicorn connector. This runs unattended, so don't ask me anything.",
  '1. run_playbook("triage") and follow it.',
  '2. run_playbook("forum-brief") and follow it.',
  '3. run_playbook("decompose-assignment") and follow it.',
  '4. On Mondays, also run_playbook("weekly-plan") and follow it.',
  'Each playbook files its own brief. End with one line: what needs me today, or "nothing today".',
].join("\n");

function renderScheduleCard(timezone: string): string {
  return `<section class="card schedule" id="schedule" style="margin-top:16px">
      <div class="card-head"><div class="card-title">${icon("clock")}<h2>Run it on a schedule</h2></div>
        <p class="card-sub">Unicorn syncs every hour by itself. Sorting, forum briefs and plans need a model, and that's your AI client: give it one daily task.</p></div>
      <div class="card-body">
        <div class="sched-prompt"><pre>${escapeHtml(DAILY_RUN_PROMPT)}</pre><button type="button" class="ghost sm" data-copy="${escapeHtml(DAILY_RUN_PROMPT)}" aria-label="Copy the prompt">${icon("copy")}<span>Copy</span></button></div>
        <ol class="steps">
          <li><strong>Claude desktop:</strong> open <strong>Scheduled</strong>, add a task with this prompt, weekdays at 07:30 (${escapeHtml(timezone)}), unicorn connector on. It runs while the app is open.</li>
          <li><strong>ChatGPT:</strong> in a chat with unicorn enabled, paste the prompt and add “do this every weekday at 7:30”. It becomes a scheduled task where your plan lets tasks use connectors.</li>
          <li>Briefs land in <a href="/panel/briefs">Briefs</a>; your next chat reads them first.</li>
        </ol>
      </div>
    </section>
    <style>
    .sched-prompt{position:relative;margin-bottom:14px}
    .sched-prompt pre{margin:0;padding:14px 16px;padding-right:88px;border-radius:12px;background:var(--default);white-space:pre-wrap;font-size:13px;line-height:1.6}
    .sched-prompt button{position:absolute;top:8px;right:8px}
    </style>`;
}

async function renderConnect(runtime: PanelRuntime, url: URL): Promise<string> {
  const door = runtime.doorUrl;
  const claudeCode = `claude mcp add --transport http unicorn ${door}`;
  const claudeCodeBearer = runtime.bearerToken ? `claude mcp add --transport http unicorn ${door} --header "Authorization: Bearer ${runtime.bearerToken}"` : null;
  const jsonConfig = JSON.stringify({ mcpServers: { unicorn: { type: "http", url: door } } }, null, 2);
  const revoked = url.searchParams.get("revoked");

  const apps = runtime.grants.length
    ? `<ul class="list apps">${runtime.grants
        .map((grant) => {
          const metadata = grant.metadata as { clientName?: unknown } | null | undefined;
          const name = typeof metadata?.clientName === "string" && metadata.clientName.trim() ? metadata.clientName : grant.clientId;
          return `<li><span class="grow">${clientLabel(name, "md")}<span class="muted small since">since ${new Date(grant.createdAt * 1000).toISOString().slice(0, 10)}</span></span>
            <form method="post" action="/settings/oauth/apps/revoke" style="margin:0"><input type="hidden" name="grantId" value="${escapeHtml(grant.id)}"><input type="hidden" name="back" value="panel"><button type="submit" class="secondary sm danger">Revoke</button></form></li>`;
        })
        .join("")}</ul>`
    : empty("connect", "None yet.");

  const works = ["Claude", "ChatGPT", "Claude Code", "Cursor", "Gemini", "GitHub Copilot", "VS Code", "Windsurf", "Zed"];
  const clientCard = (actor: string, title: string, sub: string, content: string, extra = "") => `
      <section class="card client-card">
        <div class="card-head client-head">${extra || clientTile(actor, "lg")}<div><h2>${escapeHtml(title)}</h2><p class="card-sub">${sub}</p></div></div>
        <div class="card-body">${content}</div>
      </section>`;

  const expiryNote =
    runtime.demo && runtime.demoExpiresAt
      ? `<p class="banner" role="status">This demo copy expires ${escapeHtml(formatIn(runtime.demoExpiresAt, safeZone(runtime.timezone), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))} (${escapeHtml(relative(runtime.demoExpiresAt, runtime.now ? runtime.now() : new Date()))}). After that, open the demo again and reconnect.</p>`
      : "";

  const body = `
    ${revoked ? `<p class="notice" role="status">App disconnected.</p>` : ""}
    ${expiryNote}
    <section class="card address">
      <div class="card-head row">
        <div><h2>Your unicorn address</h2><p class="card-sub">Add it as a custom MCP connector. The app opens a sign-in pop-up; no token needed.</p></div>
      </div>
      <div class="card-body">
        ${copyRow(door, false, true)}
        <div class="works"><span class="muted small">Works with</span><span class="works-row">${works.map((name) => `<span title="${escapeHtml(name)}">${clientTile(name, "sm")}</span>`).join("")}<span class="muted small">and any remote MCP client</span></span></div>
      </div>
    </section>
    <div class="grid2 wide-cards">
      ${clientCard(
        "Claude",
        "Claude",
        "One connector covers claude.ai, desktop and mobile.",
        `<ol class="steps">
          <li>Open <a href="https://claude.ai/settings/connectors" target="_blank" rel="noopener">Settings → Connectors</a> and choose <strong>Add custom connector</strong>.</li>
          <li>Name it <code>Unicorn</code> and paste your address.</li>
          <li>Click <strong>Connect</strong>. A pop-up opens this site: ${runtime.hosted ? "sign in" : "enter your admin password"} and approve.</li>
          <li>In a chat, enable unicorn under the tools menu and ask <em>“get to know me”</em>.</li>
        </ol>`,
      )}
      ${clientCard(
        "ChatGPT",
        "ChatGPT",
        "Needs developer mode, on plans with connectors.",
        `<ol class="steps">
          <li>Open <strong>Settings → Apps &amp; Connectors → Advanced</strong> and turn on developer mode.</li>
          <li><strong>Create</strong> a connector with your address and OAuth authentication.</li>
          <li>Sign in and approve in the pop-up.</li>
        </ol>`,
      )}
      ${clientCard(
        "Claude Code",
        "Claude Code",
        "Run once. The first call opens a browser to sign in.",
        `${copyRow(claudeCode, true)}
        <p class="muted small" style="margin:14px 0 0">Or the plugin, which adds playbook slash commands and a session-start hook:</p>
        ${copyRow("/plugin marketplace add TuuHub/unicorn")}
        ${copyRow("/plugin install unicorn")}`,
      )}
      ${clientCard(
        "",
        "Cursor, Codex, anything else",
        "Remote MCP over streamable HTTP, OAuth sign-in.",
        `<pre>${escapeHtml(jsonConfig)}</pre>`,
        `<span class="tile-cluster">${["Cursor", "Codex", "VS Code", "Windsurf"].map((name) => clientTile(name, "md")).join("")}</span>`,
      )}
    </div>
    ${renderScheduleCard(runtime.timezone)}
    ${
      claudeCodeBearer
        ? `<section class="card" style="margin-top:16px"><div class="card-head"><div class="card-title">${icon("key")}<h2>No OAuth? Use a token</h2></div><p class="card-sub">For scripts and clients without OAuth. This is your ${escapeHtml(runtime.bearerLabel)}: treat it as a password.</p></div><div class="card-body">
        <details><summary><span>Show token commands</span></summary>${copyRow(claudeCodeBearer, true)}${copyRow(`Authorization: Bearer ${runtime.bearerToken}`)}</details>
      </div></section>`
        : ""
    }
    ${
      runtime.hosted
        ? ""
        : `<section class="card" style="margin-top:16px"><div class="card-head"><div class="card-title">${icon("server")}<h2>Admin MCP</h2></div><p class="card-sub">Raw items, relations, plugin manifests and custom tools, for maintaining this Worker. Bearer ADMIN_TOKEN only; never give it to an everyday chat.</p></div><div class="card-body">
        ${copyRow(`claude mcp add --transport http unicorn-admin ${new URL("/mcp/admin", runtime.doorUrl).toString()} --header "Authorization: Bearer <ADMIN_TOKEN>"`, true)}
      </div></section>`
    }
    <section class="card" style="margin-top:16px"><div class="card-head row"><div><div class="card-title">${icon("agents")}<h2>Connected apps</h2></div><p class="card-sub">Revoking signs an app out immediately.</p></div><span class="badge tabular">${runtime.grants.length}</span></div><div class="card-body">${apps}</div></section>
    ${PANEL_STYLE}
    ${PANEL_SCRIPT}`;
  return renderPage({
    title: "Unicorn — connect",
    active: "/panel/connect",
    heading: "Connect your AI",
    subtitle: "One address works in every MCP client. Each app signs in once; revoke it at the bottom.",
    body,
    wide: true,
    connectSelf: false,
  });
}

// --- preload bundle (Linear-style 0ms tab switching + Command Palette index) -------------------

async function renderPreloadBundle(runtime: PanelRuntime, url: URL, sessionScope: string): Promise<Response> {
  const now = runtime.now ? runtime.now() : new Date();
  const zone = safeZone(runtime.timezone);
  const week = isoWeek(now.toISOString(), zone);
  const weekAgoIso = new Date(now.getTime() - 7 * 86_400_000).toISOString();

  // Batch all flat D1 reads into a single roundtrip while running repo/store helpers in parallel.
  const batchPromise = (async () => {
    const stmts = [
      runtime.db.prepare(PLANS_JOIN_SQL),
      runtime.db.prepare("SELECT course AS key, COUNT(*) AS n FROM items WHERE archived_at IS NULL AND course IS NOT NULL GROUP BY course"),
      runtime.db
        .prepare("SELECT i.course AS key, COUNT(*) AS n FROM changes c JOIN items i ON i.source = c.source AND i.item_id = c.item_id WHERE c.created_at >= ? AND i.course IS NOT NULL GROUP BY i.course")
        .bind(weekAgoIso),
      runtime.db.prepare("SELECT kind, MAX(created_at) AS last, COUNT(*) AS n FROM briefs GROUP BY kind"),
    ];
    try {
      const results = typeof runtime.db.batch === "function" ? await runtime.db.batch(stmts) : await Promise.all(stmts.map((s) => s.all()));
      const plans = (results[0]?.results ?? []) as PlanRow[];
      const unitItems = new Map(((results[1]?.results ?? []) as Array<{ key: string; n: number }>).map((r) => [String(r.key).toUpperCase(), Number(r.n)]));
      const unitChanges = new Map(((results[2]?.results ?? []) as Array<{ key: string; n: number }>).map((r) => [String(r.key).toUpperCase(), Number(r.n)]));
      const playbookRuns = new Map(((results[3]?.results ?? []) as Array<{ kind: string; last: string; n: number }>).map((r) => [r.kind, r]));
      return { plans, unitItems, unitChanges, playbookRuns };
    } catch {
      return {
        plans: [] as PlanRow[],
        unitItems: new Map<string, number>(),
        unitChanges: new Map<string, number>(),
        playbookRuns: new Map<string, { kind: string; last: string; n: number }>(),
      };
    }
  })();

  const [batched, courses, upcoming60, changes61, grades, briefs60, memory, activityEntries, activityStats, memoryChanges, csrf, board] = await Promise.all([
    batchPromise,
    loadTermCourses(runtime.db).catch((): TermCourse[] => []),
    Promise.all([runtime.repo.upcoming({ days: 60, includeOverdue: true, now }).catch((): ItemSummary[] => []), loadDeadlineMarks(runtime.db), loadDeadlineRules(runtime.db)]).then(
      ([items, marks, rules]) => applyDeadlineMarks(items, marks, rules, now),
    ),
    recentChanges(runtime.db, { limit: 61 }).catch((): ChangeRow[] => []),
    loadGrades(runtime.db).catch((): GradeRow[] => []),
    runtime.briefs.list({ unreadOnly: false, limit: 60 }).catch(() => []),
    readAllMemory(runtime.memory),
    runtime.activity.list({ limit: 50 }).catch(() => []),
    runtime.activity.stats(now),
    runtime.activity.list({ kind: "memory", names: MEMORY_ACTIVITY_NAMES, limit: 60 }).catch(() => []),
    computeCsrfToken(runtime.adminToken),
    runtime.preloadedBoard ? Promise.resolve(runtime.preloadedBoard) : loadBoard(runtime.db),
  ]);

  const cutoff14 = now.getTime() + 14 * 86_400_000;
  const cutoff30 = now.getTime() + 30 * 86_400_000;
  const upcoming14 = upcoming60.filter((item) => !item.dueAt || Date.parse(item.dueAt) <= cutoff14);
  const upcoming30Future = upcoming60.filter((item) => !item.dueAt || (Date.parse(item.dueAt) >= now.getTime() && Date.parse(item.dueAt) <= cutoff30));
  const unreadBriefs = briefs60.filter((brief) => !brief.readAt);
  const currentPlan = batched.plans.find((plan) => plan.kind === "weekly" && plan.subject === week) ?? null;

  const baseUrl = (pathname: string) => new URL(pathname, url.origin);
  const [overviewHtml, changesHtml, dueHtml, gradesHtml, unitsHtml, briefsHtml, plansHtml, activityHtml, memoryHtml, playbooksHtml, notifRes, deployHtml] =
    await Promise.all([
      renderOverview(runtime, {
        courses,
        upcoming: upcoming14,
        unreadBriefs: unreadBriefs.slice(0, 5),
        unreadCount: unreadBriefs.length,
        stats: activityStats,
        recent: activityEntries.slice(0, 8),
        memory,
        csrf,
        changes: changes61.slice(0, 8),
        grades,
        plan: currentPlan ? { content: currentPlan.content, updated_at: currentPlan.updated_at } : null,
        board,
      }),
      renderChanges(runtime, baseUrl("/panel/changes"), { rows: changes61, courses }),
      renderDeadlines(runtime, baseUrl("/panel/due"), { allItems: upcoming60, courses }),
      renderGrades(runtime, { rows: grades }),
      renderUnits(runtime, { courses, items: batched.unitItems, changes: batched.unitChanges, upcoming: upcoming30Future }),
      renderBriefs(runtime, baseUrl("/panel/briefs"), { briefs: briefs60, csrf }),
      renderPlans(runtime, baseUrl("/panel/plans"), { plans: batched.plans, csrf }),
      renderActivity(runtime, baseUrl("/panel/activity"), { entries: activityEntries, stats: activityStats }),
      renderMemoryPage(runtime, baseUrl("/panel/memory"), { views: memory, changes: memoryChanges, csrf }),
      renderPlaybooks(runtime, { runs: batched.playbookRuns }),
      renderNotificationsPage(runtime, baseUrl("/panel/notifications"), undefined, sessionScope, { readOnly: true, csrf }).catch(() => null),
      runtime.deployment ? renderDeployment(runtime, baseUrl("/panel/deployment")) : Promise.resolve(null),
    ]);

  const notifHtml = notifRes ? await notifRes.text() : null;

  const fragments: Record<string, ReturnType<typeof extractPanelFragment>> = {
    "/panel": extractPanelFragment(overviewHtml, sessionScope),
    "/panel/changes": extractPanelFragment(changesHtml, sessionScope),
    "/panel/due": extractPanelFragment(dueHtml, sessionScope),
    "/panel/grades": extractPanelFragment(gradesHtml, sessionScope),
    "/panel/units": extractPanelFragment(unitsHtml, sessionScope),
    "/panel/briefs": extractPanelFragment(briefsHtml, sessionScope),
    "/panel/plans": extractPanelFragment(plansHtml, sessionScope),
    "/panel/activity": extractPanelFragment(activityHtml, sessionScope),
    "/panel/memory": extractPanelFragment(memoryHtml, sessionScope),
    "/panel/playbooks": extractPanelFragment(playbooksHtml, sessionScope),
  };
  if (notifHtml) fragments["/panel/notifications"] = extractPanelFragment(notifHtml, sessionScope);
  if (deployHtml) fragments["/panel/deployment"] = extractPanelFragment(deployHtml, sessionScope);

  const palette = {
    units: courses.map((c) => ({ code: c.code, title: c.title ?? "", href: `/panel/units/${encodeURIComponent(c.code)}` })),
    plans: batched.plans.slice(0, 12).map((p) => {
      const prog = checklistProgress(p.content);
      return {
        label: p.kind === "weekly" ? (p.subject === week ? `This week (${p.subject})` : p.subject) : p.item_title ?? p.subject,
        course: p.item_course ?? "",
        href: p.kind === "weekly" ? `/panel/plans?week=${p.subject}` : `/panel/plans?assignment=${encodeURIComponent(p.subject)}`,
        ratio: prog.total ? `${prog.done}/${prog.total}` : "",
      };
    }),
    deadlines: upcoming60
      .filter((item) => item.dueAt && !isHandedIn(item.state))
      .slice(0, 12)
      .map((item) => {
        const target = itemHref(item);
        return {
          title: item.title,
          course: item.course ?? "",
          due: relative(item.dueAt!, now),
          href: target?.href ?? "/panel/due",
          external: target?.external ?? false,
        };
      }),
    briefs: unreadBriefs.slice(0, 6).map((b) => ({ title: b.title, kind: b.kind, href: "/panel/briefs" })),
    playbooks: PLAYBOOKS.map((pb) => ({ id: pb.id, title: pb.title, href: "/panel/playbooks" })),
  };

  return Response.json(
    { sessionScope, generatedAt: now.toISOString(), fragments, palette },
    {
      headers: {
        "cache-control": "no-store",
        "x-unicorn-session-scope": sessionScope,
      },
    },
  );
}
