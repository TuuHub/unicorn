// Actions that need the student's yes. The exact action is kept first, then the student is asked:
// in the conversation when the agent's app can show a question (MCP elicitation), and on the panel
// either way. Whichever yes comes first sends what was kept, once. No answer leaves it on the panel.

import type { AgentLog, LogEntry } from "./agent-log";
import { errorResult, type ToolResult } from "./catalog-tools";
import type { Fields } from "./tree";
import type { PassSource } from "./upstream";

export interface HeldAction {
  action: string;
  path: string;
  source: PassSource;
  unit: string | null;
  op: string;
  args: Fields;
  /** What the student is asked, a line each. The panel shows them above what would be sent. */
  terms: string[];
}

/** Keeps the action, or finds the same one already waiting, and returns its id. */
export async function holdAction(log: AgentLog, held: HeldAction, caller: { actor: string | null; via: string | null }): Promise<string> {
  const payload = { source: held.source, op: held.op, args: held.args };
  return (
    (await log.waiting(held.action, held.path, payload)) ??
    log.record({
      kind: "act",
      tool: "act",
      action: held.action,
      path: held.path,
      source: held.source,
      unit: held.unit,
      args: held.args,
      status: "pending",
      resultText: held.terms.join("\n"),
      actor: caller.actor,
      via: caller.via,
      payload,
    })
  );
}

/** Sends a kept action the student said yes to. null when it was already decided. */
export async function runApproved(log: AgentLog, id: string, run: (payload: Record<string, unknown>) => Promise<ToolResult>): Promise<ToolResult | null> {
  // take() claims the row, so a double click, or a yes in two places, can't send it twice.
  const held = await log.take(id);
  if (!held) return null;
  const result = await run(held.payload).catch((error: unknown) => errorResult(error instanceof Error ? error.message : String(error)));
  await log.decide(id, result.isError ? "failed" : "approved", resultText(result));
  return result;
}

/** What the student did with the question in the conversation. */
export type Answer = "accept" | "decline" | "none";

export interface AnswerDeps {
  log: AgentLog;
  /** The agent the question was asked for: another one can't answer it. */
  actor: string | null;
  approvalsUrl: string;
  run: (payload: Record<string, unknown>) => Promise<ToolResult>;
}

export async function answered(id: string, call: { action: string; path: string | null }, answer: Answer, deps: AnswerDeps): Promise<ToolResult> {
  const entry = await deps.log.get(id);
  if (!entry || entry.action !== call.action || entry.path !== call.path || entry.actor !== deps.actor) {
    return errorResult("That question is no longer open. Nothing was sent. Call act again to ask the student.");
  }
  const say = (text: string, extra: Record<string, unknown> = {}): ToolResult => ({ content: [{ type: "text", text }], structuredContent: { logged: true, id, ...extra } });
  if (entry.status === "pending" && answer === "decline") {
    await deps.log.decide(id, "rejected", "You said no in the conversation. Nothing was sent.");
    return say("The student said no. Nothing was sent. Ask them what they want changed.", { rejected: true });
  }
  if (entry.status === "pending" && answer === "none") {
    return say(`The student didn't answer. Nothing was sent. ${waitingLine(deps.approvalsUrl)}`, { held: true });
  }
  const result = entry.status === "pending" ? await runApproved(deps.log, id, deps.run) : null;
  if (result) {
    return {
      ...result,
      content: [{ type: "text", text: result.isError ? "The student said yes, but it failed:" : "The student said yes, and it was sent." }, ...result.content],
      structuredContent: { ...result.structuredContent, logged: true, approved: true },
    };
  }
  const now = (await deps.log.get(id)) ?? entry;
  return say(`The student already decided this on the panel. ${decisionLine(now)}`);
}

export function waitingLine(approvalsUrl: string): string {
  return `It is waiting on the student's panel (${approvalsUrl}) and is sent as soon as they approve it there. Tell them. \`changes\` shows what they decide.`;
}

/** One kept action and where it stands, for the agent. */
export function decisionLine(entry: LogEntry): string {
  const what = `${entry.action} ${entry.path}`;
  switch (entry.status) {
    case "pending":
      return `${what}: still waiting for the student's yes.`;
    case "rejected":
      return `${what}: the student said no. Nothing was sent.`;
    case "failed":
      return `${what}: the student said yes, but it failed. ${firstPart(entry.resultText)}`;
    default:
      return `${what}: the student said yes, and it was sent. ${firstPart(entry.resultText)}`;
  }
}

function firstPart(text: string | null): string {
  if (!text) return "";
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 240 ? `${line.slice(0, 240)}…` : line;
}

function resultText(result: ToolResult): string {
  return result.content.map((entry) => (entry.type === "text" ? String(entry.text) : `[${String(entry.type)}]`)).join("\n");
}
