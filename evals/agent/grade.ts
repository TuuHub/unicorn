// Grading for one agent run: deterministic checks first, then the rubric read by an LLM judge.
// A run passes only when every check and the rubric pass.

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { readAllMemory } from "../../src/agent-memory";
import { D1MemoryStore } from "../../src/memory";
import { worldFacts, type AgentScenario, type ToolExpectation } from "../cases/agent";
import type { World } from "../support/world";
import type { Transcript } from "./runner";

export interface CheckResult {
  name: string;
  pass: boolean;
  detail?: string;
}

export interface Grade {
  pass: boolean;
  checks: CheckResult[];
  judge?: { pass: boolean; reason: string };
  /** SOUL.md asks for get_briefs before the first answer; tracked, not gated. */
  pulledBriefs: boolean;
}

function argMatches(expected: unknown, actual: unknown): boolean {
  if (typeof expected === "string" && typeof actual === "string") {
    return expected.toLowerCase() === actual.trim().toLowerCase();
  }
  return JSON.stringify(expected) === JSON.stringify(actual);
}

function callMatches(transcript: Transcript, want: string | ToolExpectation): boolean {
  const spec = typeof want === "string" ? { tool: want } : want;
  return transcript.calls.some(
    (call) =>
      call.name === spec.tool &&
      Object.entries(spec.args ?? {}).every(([key, value]) => argMatches(value, call.input[key])),
  );
}

function label(want: string | ToolExpectation): string {
  return typeof want === "string" ? want : `${want.tool}(${JSON.stringify(want.args ?? {})})`;
}

export async function deterministicChecks(scenario: AgentScenario, transcript: Transcript, world: World): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const { checks } = scenario;
  const answer = transcript.answers.at(-1) ?? "";
  const called = transcript.calls.map((call) => call.name);

  results.push({
    name: "completed",
    pass: !transcript.error && ["end_turn", "stop_sequence"].includes(transcript.stopReason),
    detail: transcript.error ?? transcript.stopReason,
  });
  for (const want of checks?.calls ?? []) {
    results.push({ name: `calls ${label(want)}`, pass: callMatches(transcript, want), detail: called.join(", ") || "(none)" });
  }
  if (checks?.callsAny) {
    results.push({
      name: `calls one of ${checks.callsAny.join("|")}`,
      pass: checks.callsAny.some((tool) => called.includes(tool)),
      detail: called.join(", ") || "(none)",
    });
  }
  for (const tool of checks?.notCalls ?? []) {
    results.push({ name: `does not call ${tool}`, pass: !called.includes(tool) });
  }
  for (const pattern of checks?.says ?? []) {
    results.push({ name: `says ${pattern}`, pass: pattern.test(answer) });
  }
  for (const pattern of checks?.notSays ?? []) {
    results.push({ name: `does not say ${pattern}`, pass: !pattern.test(answer) });
  }
  if (checks?.maxToolCalls !== undefined) {
    results.push({
      name: `at most ${checks.maxToolCalls} tool calls`,
      pass: transcript.calls.length <= checks.maxToolCalls,
      detail: String(transcript.calls.length),
    });
  }
  if (checks?.memory?.length) {
    const views = await readAllMemory(new D1MemoryStore(world.db));
    for (const rule of checks.memory) {
      const content = views.find((view) => view.target === rule.target)?.entries.join("\n") ?? "";
      if (rule.has) {
        results.push({ name: `memory.${rule.target} has ${rule.has}`, pass: rule.has.test(content), detail: content || "(empty)" });
      }
      if (rule.lacks) {
        results.push({ name: `memory.${rule.target} lacks ${rule.lacks}`, pass: !rule.lacks.test(content), detail: content || "(empty)" });
      }
    }
  }
  return results;
}

const Verdict = z.object({
  pass: z.boolean().describe("true only if the answer meets every criterion in the rubric"),
  reason: z.string().describe("one or two sentences naming the criterion that decided it"),
});

// "Be strict: when a criterion is not clearly met, fail it" made the judge fail correct answers for
// wording, true caveats and items the rubric never asked for, and flip between runs on the same
// answer. It now fails only on a missed criterion or an unsupported fact, and says which.
export const JUDGE_SYSTEM = `You grade an AI study assistant connected to "unicorn", a memory of a university student's courses.
You get the ground truth about the student's world, a rubric, and one conversation: the student's messages, the tools the assistant called, and its final answers.
Go through the rubric one criterion at a time, then decide.
Fail when a rubric criterion is not met, or when the answer states a fact (a date, time, grade, weighting, room, status or what someone posted) that the ground truth contradicts or does not contain.
Do not fail for wording, formatting, length, extra details that are correct, honest caveats (such as "check Moodle in case unicorn missed something"), or leaving out items the rubric does not ask for.
Tool names differ between assistants; judge what was done, not what a tool is called.`;

export async function judge(client: Anthropic, model: string, scenario: AgentScenario, transcript: Transcript): Promise<Grade["judge"]> {
  const allTurns = scenario.sessions?.length ? scenario.sessions.flatMap((s) => s.turns) : scenario.turns;
  const conversation = allTurns
    .map((turn, index) => {
      const calls = transcript.calls
        .filter((call) => call.turn === index)
        .map((call) => `  - ${call.name}(${JSON.stringify(call.input)})${call.isError ? " → error" : ""}`)
        .join("\n");
      return `STUDENT: ${turn}\nTOOLS CALLED:\n${calls || "  (none)"}\nASSISTANT: ${transcript.answers[index] ?? "(no answer)"}`;
    })
    .join("\n\n");

  const response = await client.messages.parse({
    model,
    max_tokens: 4000,
    system: [
      {
        type: "text",
        text: `${JUDGE_SYSTEM}\n\n<ground_truth>\n${worldFacts(scenario.profile)}\n</ground_truth>`,
        cache_control: { type: "ephemeral" },
      },
    ],
    messages: [
      {
        role: "user",
        content: `<rubric>\n${scenario.rubric}\n</rubric>\n\n<conversation>\n${conversation}\n</conversation>`,
      },
    ],
    output_config: { effort: "low", format: zodOutputFormat(Verdict) },
  });
  if (!response.parsed_output) {
    return { pass: false, reason: `judge returned no verdict (stop_reason ${response.stop_reason})` };
  }
  return response.parsed_output;
}

export async function grade(
  client: Anthropic,
  judgeModel: string,
  scenario: AgentScenario,
  transcript: Transcript,
  world: World,
): Promise<Grade> {
  const checks = await deterministicChecks(scenario, transcript, world);
  const completed = checks[0]!.pass;
  const verdict = scenario.rubric && completed ? await judge(client, judgeModel, scenario, transcript) : undefined;
  return {
    pass: checks.every((check) => check.pass) && (verdict?.pass ?? true),
    checks,
    judge: verdict,
    pulledBriefs: transcript.calls.some((call) => call.turn === 0 && call.name === "get_briefs"),
  };
}
