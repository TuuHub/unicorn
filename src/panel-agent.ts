// The panel's oversight of the student's agent on the campus pass (ADR-0069, amendment 2): the log
// of what it read and did, the actions waiting for the student's approval, and the rules for which
// actions are allowed.

import { AgentLog, ACT_ACTIONS, loadPolicies, parsePolicies, savePolicies, type LogKind } from "./pass/agent-log";
import type { ToolResult } from "./pass/catalog-tools";
import { clientMark } from "./marks";
import { computeCsrfToken } from "./settings";

export interface AgentPanelDeps {
  db: D1Database;
  adminToken: string;
  demo?: boolean;
  now?: () => Date;
  /** Runs a held action exactly as the agent confirmed it; unset where no source can run (tests). */
  runPassAction?: (payload: Record<string, unknown>) => Promise<ToolResult>;
}

const KINDS = new Set<LogKind>(["read", "act", "wake"]);

function textOf(result: ToolResult): string {
  return result.content.map((entry) => (entry.type === "text" ? String(entry.text) : `[${String(entry.type)}]`)).join("\n");
}

/** GET /panel/api/agent: pending approvals, one page of the log, and the student's rules. */
export async function handleAgentApi(deps: AgentPanelDeps, url: URL): Promise<Response> {
  const log = new AgentLog(deps.db, deps.now);
  const kindParam = url.searchParams.get("kind");
  const kind = kindParam && KINDS.has(kindParam as LogKind) ? (kindParam as LogKind) : undefined;
  const before = url.searchParams.get("before") ?? undefined;
  const [pending, entries, policies, csrf, stats] = await Promise.all([
    log.pending().catch(() => []),
    log.list({ kind, before, limit: 50 }).catch(() => []),
    loadPolicies(deps.db).catch(() => parsePolicies(null)),
    computeCsrfToken(deps.adminToken),
    log.stats().catch(() => ({ reads24h: 0, acts24h: 0, failed24h: 0, wakes24h: 0, agents7d: [] as string[] })),
  ]);
  // The logo the rest of the panel shows for each app (marks.ts); a wake-up is Unicorn's own doing.
  const withMark = <T extends { actor: string | null; kind: string }>(entry: T) => ({ ...entry, actorId: entry.kind === "wake" ? "unicorn" : clientMark(entry.actor).id });
  return Response.json(
    {
      ok: true,
      csrf,
      demo: Boolean(deps.demo),
      pending: pending.map(withMark),
      entries: entries.map(withMark),
      policies,
      actions: ACT_ACTIONS,
      more: entries.length === 50,
      stats: { ...stats, agents7d: stats.agents7d.map((actor) => ({ name: actor, actorId: clientMark(actor).id })) },
    },
    { headers: { "cache-control": "no-store" } },
  );
}

/** POST /panel/agent/decide: the student approves or rejects a held action. */
export async function handleAgentDecide(deps: AgentPanelDeps, form: FormData): Promise<Response> {
  if (deps.demo) return Response.json({ ok: false, error: "The demo can't act on the sites." }, { status: 403 });
  const id = String(form.get("id") ?? "");
  const decision = String(form.get("decision") ?? "");
  if (!id || (decision !== "approve" && decision !== "reject")) return Response.json({ ok: false, error: "Pick approve or reject." }, { status: 400 });
  const log = new AgentLog(deps.db, deps.now);
  if (decision === "reject") {
    const held = await log.held(id);
    if (!held) return Response.json({ ok: false, error: "That action was already decided." }, { status: 409 });
    await log.decide(id, "rejected", "You rejected this on the panel. The agent was not told; it learns when it checks.");
    return Response.json({ ok: true, status: "rejected" });
  }
  if (!deps.runPassAction) return Response.json({ ok: false, error: "No site is set up to run this." }, { status: 503 });
  // take() claims the row, so a double click or a second tab can't run it twice.
  const held = await log.take(id);
  if (!held) return Response.json({ ok: false, error: "That action was already decided." }, { status: 409 });
  const result = await deps.runPassAction(held.payload).catch(
    (error: unknown): ToolResult => ({ content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true }),
  );
  const text = textOf(result);
  await log.decide(id, result.isError ? "failed" : "approved", text);
  return Response.json({ ok: !result.isError, status: result.isError ? "failed" : "approved", text });
}

/** POST /panel/agent/rules: saves the student's rules (a JSON form field, checked on the way in). */
export async function handleAgentRules(deps: AgentPanelDeps, form: FormData): Promise<Response> {
  if (deps.demo) return Response.json({ ok: false, error: "The demo keeps its rules." }, { status: 403 });
  let raw: unknown;
  try {
    raw = JSON.parse(String(form.get("policies") ?? "null"));
  } catch {
    return Response.json({ ok: false, error: "Those rules didn't come through. Reload and try again." }, { status: 400 });
  }
  const policies = await savePolicies(deps.db, parsePolicies(raw), deps.now ? deps.now() : new Date());
  return Response.json({ ok: true, policies });
}

/** GET /panel/api/agent/pending: how many actions wait for the student, for the nav badge. */
export async function handleAgentPendingApi(deps: AgentPanelDeps): Promise<Response> {
  const pending = await new AgentLog(deps.db, deps.now).pending().catch(() => []);
  return Response.json({ ok: true, count: pending.length }, { headers: { "cache-control": "no-store" } });
}
