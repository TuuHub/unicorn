// The agent eval harness (evals/agent) with a scripted stand-in for the Anthropic client, so
// the plumbing — tool loop, memory inspection, grading, report — is covered without tokens.

import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { grade } from "../evals/agent/grade";
import { renderMarkdown, type RunReport } from "../evals/agent/report";
import { runScenario, type AgentConfig } from "../evals/agent/runner";
import type { AgentScenario } from "../evals/cases/agent";

const CONFIG: AgentConfig = { model: "claude-opus-5-5", effort: "medium", maxSteps: 6 };
const USAGE = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 0 };

function scripted(steps: Array<Anthropic.ContentBlock[]>): { client: Anthropic; requests: unknown[] } {
  const requests: unknown[] = [];
  let index = 0;
  const create = async (body: { messages: unknown[] }) => {
    requests.push(structuredClone(body));
    const content = steps[index++] ?? [{ type: "text", text: "done", citations: null }];
    return {
      content,
      stop_reason: content.some((block) => block.type === "tool_use") ? "tool_use" : "end_turn",
      usage: USAGE,
    };
  };
  const parse = async () => ({ parsed_output: { pass: true, reason: "ok" }, stop_reason: "end_turn" });
  return { client: { messages: { create, parse } } as unknown as Anthropic, requests };
}

function toolUse(id: string, name: string, input: Record<string, unknown>): Anthropic.ToolUseBlock {
  return { type: "tool_use", id, name, input, caller: { type: "direct" } } as unknown as Anthropic.ToolUseBlock;
}

function text(value: string): Anthropic.TextBlock {
  return { type: "text", text: value, citations: null } as Anthropic.TextBlock;
}

const REMEMBER: AgentScenario = {
  id: "remember-correction",
  category: "memory",
  turns: ["Remember: FIT2004 General posts are never examinable."],
  checks: { calls: ["remember"], says: [/saved/i], memory: [{ target: "corrections", has: /General/ }] },
};

describe("agent eval harness", () => {
  it("runs the tool loop against the real door and grades what the agent left in memory", async () => {
    const { client, requests } = scripted([
      [toolUse("t1", "get_briefs", {}), toolUse("t2", "remember", { text: "FIT2004 General posts are never examinable." })],
      [text("Saved.")],
    ]);

    const result = await runScenario(client, REMEMBER, CONFIG, async (world, transcript) => ({
      transcript,
      grade: await grade(client, "claude-opus-5-5", REMEMBER, transcript, world),
    }));

    expect(result.transcript.calls.map((call) => call.name)).toEqual(["get_briefs", "remember"]);
    expect(result.transcript.answers).toEqual(["Saved."]);
    expect(result.transcript.usage.inputTokens).toBe(200);
    expect(result.grade.checks.filter((check) => !check.pass)).toEqual([]);
    expect(result.grade.pass).toBe(true);
    expect(result.grade.pulledBriefs).toBe(true);
    expect(result.grade.judge).toBeUndefined();

    // Both tool results went back in one user message, after the assistant turn.
    const second = requests[1] as { messages: Array<{ role: string; content: unknown }>; system: string };
    expect(second.messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(second.messages[2]!.content).toHaveLength(2);
    // The system prompt is SOUL.md with the known student's memory snapshot.
    expect(second.system).toContain("Memory snapshot");
    expect(second.system).toContain("Bachelor of Computer Science");
  });

  it("fails a run whose answer misses a required fact, and stops at maxSteps", async () => {
    const looping = Array.from({ length: 10 }, (_, index) => [toolUse(`t${index}`, "status", {})]);
    const { client } = scripted(looping);
    const result = await runScenario(client, REMEMBER, { ...CONFIG, maxSteps: 3 }, async (world, transcript) => ({
      transcript,
      grade: await grade(client, "claude-opus-5-5", REMEMBER, transcript, world),
    }));
    expect(result.transcript.stopReason).toBe("max_steps");
    expect(result.transcript.calls).toHaveLength(3);
    expect(result.grade.pass).toBe(false);
    expect(result.grade.checks.find((check) => check.name === "completed")?.pass).toBe(false);
  });

  it("marks a regression against the baseline in the Markdown report", () => {
    const scenario = (passRate: number): RunReport["scenarios"][number] => ({ id: "whats-changed", category: "change", trials: [], passRate });
    const base: RunReport = {
      startedAt: "2026-12-01T00:00:00.000Z",
      model: "claude-opus-5-5",
      judgeModel: "claude-opus-5-5",
      effort: "medium",
      trials: 2,
      soulSha: "abc",
      passRate: 1,
      briefsPulledRate: 1,
      usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
      scenarios: [scenario(1)],
    };
    const markdown = renderMarkdown({ ...base, passRate: 0.5, scenarios: [scenario(0.5)] }, base);
    expect(markdown).toContain("**50%** of runs passed (baseline 100%)");
    expect(markdown).toContain("| whats-changed | change | 50% ⬇ | 100% |");
  });

  it("supports multi-session time jumps with fresh snapshots and memoryless ablation", async () => {
    const crossSession: AgentScenario = {
      id: "cross-session-test",
      category: "memory",
      turns: [],
      sessions: [
        { turns: ["Save that FIT2086 meets Fridays."] },
        { advanceDays: 7, turns: ["When does FIT2086 meet?"] },
      ],
      checks: { calls: ["memory"], says: [/Fridays/] },
    };
    const { client, requests } = scripted([
      [toolUse("s1", "memory", { target: "notes", operations: [{ action: "add", content: "FIT2086 meets Fridays" }] })],
      [text("Saved.")],
      [text("FIT2086 meets Fridays.")],
    ]);
    const res = await runScenario(client, crossSession, CONFIG, async (world, transcript) => ({
      transcript,
      grade: await grade(client, "claude-opus-5-5", crossSession, transcript, world),
    }));
    expect(res.grade.pass).toBe(true);
    // Session 2 starts with a brand-new 1-message array AND sees the note saved in Session 1 in its snapshot!
    const session2Req = requests[2] as { messages: unknown[]; system: string };
    expect(session2Req.messages).toHaveLength(1);
    expect(session2Req.system).toContain("FIT2086 meets Fridays");
    expect(session2Req.system).toContain("2026-03-20");

    // Ablation mode ("without-memory") omits the known profile and corrections.
    const { client: c2, requests: req2 } = scripted([[text("Done.")]]);
    await runScenario(c2, { id: "abl", category: "memory", turns: ["Hi"] }, { ...CONFIG, ablation: "without-memory" }, async (_w, t) => t);
    expect((req2[0] as { system: string }).system).not.toContain("Bachelor of Computer Science");
  });
});
