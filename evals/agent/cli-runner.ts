// The standard agent eval (`npm run eval:agent`). Each scenario runs in a fresh copy of the eval
// world against one or more arms, many times, and the report gives every pass rate with its 95%
// interval, because one run of a model is a sample and a few points between two runs is noise.
//
// Arms (EVAL_ARMS, comma-separated, "<client>:<model>"):
//   claude-code:<model>   Claude Code headless (`claude -p`, the local sign-in, no API key) with the
//                         door over MCP stdio. Claude Code keeps only the first 2,048 characters of
//                         the server instructions, as a real Claude Code user gets.
//   claude-full:<model>   the same, with the door's whole instructions (SOUL.md and the memory
//                         snapshot) also in the system prompt: what a client that reads them all gets.
//   claude-deferred:<model> claude-code with Claude Code's ToolSearch on, as every real session has it:
//                         MCP tools are then deferred, so the model sees only ToolSearch and must
//                         look up unicorn's tools by name before it can call them.
//   claude-crowded:<model> claude-deferred plus the Moodle, Ed and OnTrack servers a student's client
//                         also holds (crowded-stub.mjs: their real tool lists, 46 tools, every call
//                         answered with a signed-out error), so unicorn's 22 tools are 22 of 68.
//   agy:<model>           the local Antigravity CLI (`agy -p`, the local sign-in, default
//                         gemini-4-neon-high) over the same door: MCP stdio plus the whole
//                         instructions and BASE_PROMPT as a plugin rule (agy-driver.ts). Free to run.
//   gemini:<model>        a non-Claude client: the Gemini API (GEMINI_API_KEY) in a plain tool loop
//                         over the same door, its whole instructions as the system instruction.
// Model shorthands: haiku, sonnet, opus. Default: claude-code:haiku.
//
// Grading is the scenario checks (agent/grade.ts) and, where a scenario has a rubric and its checks
// passed, a judge on `claude -p` (EVAL_JUDGE, default sonnet) that reads worldFacts() for the
// scenario's student. EVAL_JUDGE=agy (or agy:<model>) judges on the local `agy` instead. EVAL_JUDGE_ALL=1 judges failed runs too, for their reasons.
//
// Other env: EVAL_ANNOTATIONS (1 seeds the forum judge's annotations), EVAL_TRIALS (10), EVAL_CONC (6), EVAL_ONLY (ids or categories), EVAL_OUT
// (evals/results/<time>), EVAL_BASELINE (an earlier report.json to compare with),
// EVAL_GEMINI_PRICE ("<input $/MTok>,<output $/MTok>" for a model the table below lacks).
// Rows go to $EVAL_OUT/rows.jsonl as they finish; rerunning with the same EVAL_OUT skips the runs
// already there, so a cut-off round resumes.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { textOf } from "../support/door";
import { buildWorld, openMigratedFileDb, type World } from "../support/world";
import { AGENT_SCENARIOS, worldFacts, type AgentScenario } from "../cases/agent";
import { JUDGE_CALIBRATION } from "../cases/judge-calibration";
import { MEMORY_V3_AGENT_SCENARIOS } from "../cases/memory-agent";
import { ensureDoorStdioBundle, judgeWithAgy, runScenarioWithAgy } from "./agy-driver";
import { deterministicChecks, JUDGE_SYSTEM } from "./grade";
import type { ToolCallRecord, Transcript } from "./runner";
import { renderStatsReport, summarise, type Row } from "./stats";

const run = promisify(execFile);
const REPO = process.cwd();
const MODELS: Record<string, string> = { haiku: "claude-haiku-5-5", sonnet: "claude-sonnet-5-5", opus: "claude-opus-5-5" };
const TRIALS = Math.max(1, Number(process.env.EVAL_TRIALS ?? 10));
const CONC = Math.max(1, Number(process.env.EVAL_CONC ?? 6));
const AGY_DEFAULT = "gemini-4-neon-high";
const JUDGE_SPEC = process.env.EVAL_JUDGE ?? "sonnet";
const AGY_JUDGE = JUDGE_SPEC === "agy" || JUDGE_SPEC.startsWith("agy:") ? JUDGE_SPEC.slice(4) || AGY_DEFAULT : null;
const JUDGE = AGY_JUDGE ? `agy:${AGY_JUDGE}` : MODELS[JUDGE_SPEC] ?? JUDGE_SPEC;
const JUDGE_ALL = process.env.EVAL_JUDGE_ALL === "1";
// EVAL_ANNOTATIONS=1 seeds the forum judge's annotations (WORLD_JUDGMENTS) into every world.
const ANNOTATIONS = process.env.EVAL_ANNOTATIONS === "1";
const OUT = process.env.EVAL_OUT ?? path.join("evals", "results", new Date().toISOString().replace(/[:.]/g, "-"));
const MAX_STEPS = 16;
const CROWDED_SERVERS = ["moodle", "edstem", "ontrack"] as const;

// The world's clock stops on Fri 13 Mar 2026, but a client knows the real date. A real student's
// client and unicorn agree on today; here the system prompt says it so the agent does not spend its
// answer on the mismatch.
const BASE_PROMPT =
  "You are the student's study assistant inside a chat app. unicorn is connected; follow its instructions. Today is Friday 13 March 2026, 21:00 in Melbourne.";

// $/MTok (input, output, cached input). Claude Code reports its own cost; Gemini needs a table.
const GEMINI_PRICES: Record<string, [number, number, number]> = {
  "gemini-3.5-flash": [1.5, 9, 0.15],
  "gemini-3.5-flash-lite": [0.3, 2.5, 0.03],
};

export interface Arm {
  id: string;
  client: "claude-code" | "claude-full" | "claude-deferred" | "claude-crowded" | "gemini" | "agy";
  model: string;
}

export function parseArms(spec: string): Arm[] {
  return spec.split(",").map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const [client, rawModel] = entry.split(":") as [Arm["client"], string | undefined];
    if (!["claude-code", "claude-full", "claude-deferred", "claude-crowded", "gemini", "agy"].includes(client)) throw new Error(`unknown arm client: ${client}`);
    const model = client === "gemini" ? rawModel || "gemini-3.5-flash" : client === "agy" ? rawModel || AGY_DEFAULT : MODELS[rawModel || "haiku"] ?? rawModel!;
    return { id: `${client}:${model}`, client, model };
  });
}

// The multi-session memory scenarios advance the clock between sessions, which a stdio door opened
// on a prebuilt world cannot do; evals/memory-write-runner.ts covers them.
const memoryIds = new Set(MEMORY_V3_AGENT_SCENARIOS.map((scenario) => scenario.id));
export const STANDARD_SCENARIOS = AGENT_SCENARIOS.filter((scenario) => !memoryIds.has(scenario.id) && !scenario.sessions);

interface ClaudeResult {
  result?: string;
  session_id: string;
  is_error?: boolean;
  subtype?: string;
  total_cost_usd?: number;
  num_turns?: number;
}

async function claude(args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<ClaudeResult> {
  const { stdout } = await run("claude", args, { cwd, env, timeout: 300_000, maxBuffer: 1 << 26 });
  return JSON.parse(stdout) as ClaudeResult;
}

// A turn's answer is every text block the student saw in it, not only the last one: an agent that
// asks its onboarding questions and then calls ack_briefs ends the turn on a one-line coda, and
// `--output-format json` returns only that coda.
// A failed `claude -p` (an API outage or rate limit, before any answer) is retried with backoff,
// so a bad half hour does not leave a round full of harness errors. The thrown message ends with
// the process's last output, which names the cause.
async function claudeStdout(args: string[], cwd: string): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return (await run("claude", args, { cwd, timeout: 300_000, maxBuffer: 1 << 26 })).stdout;
    } catch (caught) {
      const failed = caught as Error & { stdout?: string; stderr?: string };
      if (attempt >= 3) {
        const tail = `${failed.stderr ?? ""}\n${failed.stdout ?? ""}`.trim().slice(-200);
        throw new Error(`claude -p failed after ${attempt + 1} tries: ${tail || failed.message.slice(-200)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 15_000 * 2 ** attempt));
    }
  }
}

async function claudeTurn(args: string[], cwd: string): Promise<ClaudeResult & { text: string; toolUses: string[] }> {
  const stdout = await claudeStdout([...args, "--output-format", "stream-json", "--verbose"], cwd);
  const texts: string[] = [];
  const toolUses: string[] = [];
  let result: ClaudeResult | undefined;
  for (const line of stdout.split("\n").filter(Boolean)) {
    const event = JSON.parse(line) as { type: string; message?: { content?: Array<{ type: string; text?: string; name?: string }> } } & ClaudeResult;
    if (event.type === "assistant") {
      for (const block of event.message?.content ?? []) {
        if (block.type === "text" && block.text?.trim()) texts.push(block.text.trim());
        if (block.type === "tool_use" && block.name) toolUses.push(block.name);
      }
    }
    if (event.type === "result") result = event;
  }
  if (!result) throw new Error("claude printed no result event");
  return { ...result, text: texts.join("\n\n") || (result.result ?? ""), toolUses };
}

interface AgentRun {
  transcript: Transcript;
  cost: number;
  /** ToolSearch calls the client made (deferred and crowded arms); not in the door's trace. */
  toolSearches?: number;
  db: D1Database;
  close: () => Promise<void> | void;
}

async function runClaude(arm: Arm, scenario: AgentScenario, bundle: string): Promise<AgentRun> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "unicorn-eval-"));
  const dbPath = path.join(dir, "world.sqlite");
  const tracePath = path.join(dir, "trace.jsonl");
  const world = await buildWorld({ profile: scenario.profile ?? "known", dbPath, annotations: ANNOTATIONS });
  const instructions = world.instructions;
  await world.close();
  const env = { UNICORN_EVAL_DB: dbPath, UNICORN_EVAL_TRACE: tracePath, UNICORN_EVAL_PREBUILT: "1", UNICORN_EVAL_PROFILE: scenario.profile ?? "known" };
  const config = path.join(dir, "mcp.json");
  const deferred = arm.client === "claude-deferred" || arm.client === "claude-crowded";
  const others = arm.client === "claude-crowded" ? CROWDED_SERVERS : [];
  const stub = path.join(REPO, "evals/agent/crowded-stub.mjs");
  const servers: Record<string, unknown> = { unicorn: { command: process.execPath, args: [bundle], env } };
  for (const name of others) servers[name] = { command: process.execPath, args: [stub, name], env: { UNICORN_EVAL_TRACE: tracePath } };
  writeFileSync(config, JSON.stringify({ mcpServers: servers }));
  const system = arm.client === "claude-full" ? `${BASE_PROMPT}\n\n${instructions}` : BASE_PROMPT;

  const started = Date.now();
  const answers: string[] = [];
  const turnStarts: number[] = [];
  let session: string | null = null;
  let cost = 0;
  let toolSearches = 0;
  let stopReason = "end_turn";
  let error: string | undefined;
  for (const text of scenario.turns) {
    turnStarts.push(Date.now());
    const args = [
      "-p", text, "--model", arm.model, "--mcp-config", config, "--strict-mcp-config",
      // Claude Code defers every MCP tool whenever ToolSearch is available (2.1.346, any tool count).
      "--tools", deferred ? "ToolSearch" : "", "--allowedTools", ["mcp__unicorn", ...others.map((name) => `mcp__${name}`)].join(","),
      "--permission-mode", "bypassPermissions", "--max-turns", String(MAX_STEPS), "--setting-sources", "", "--system-prompt", system,
    ];
    if (session) args.push("--resume", session);
    try {
      const result = await claudeTurn(args, dir);
      session = result.session_id;
      cost += result.total_cost_usd ?? 0;
      toolSearches += result.toolUses.filter((name) => name === "ToolSearch").length;
      answers.push(result.text);
      if (result.is_error) {
        stopReason = result.subtype ?? "error";
        break;
      }
    } catch (caught) {
      error = String((caught as Error).message).slice(0, 300);
      stopReason = "error";
      break;
    }
  }
  const calls: ToolCallRecord[] = existsSync(tracePath)
    ? readFileSync(tracePath, "utf8").split("\n").filter(Boolean).map((line) => {
        const record = JSON.parse(line) as { ts: number; name: string; input: Record<string, unknown>; isError: boolean; preview: string };
        let turn = 0;
        turnStarts.forEach((start, index) => { if (record.ts >= start) turn = index; });
        return { turn, name: record.name, input: record.input, isError: record.isError, preview: record.preview };
      })
    : [];
  const opened = await openMigratedFileDb(dbPath, false);
  return {
    transcript: { scenario: scenario.id, model: arm.model, calls, answers, stopReason, usage: zeroUsage(), durationMs: Date.now() - started, ...(error ? { error } : {}) },
    cost,
    toolSearches,
    db: opened.db,
    close: () => { opened.closeSqlite(); rmSync(dir, { recursive: true, force: true }); },
  };
}

interface GeminiPart {
  text?: string;
  thought?: boolean;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
  thoughtSignature?: string;
}
interface GeminiContent { role: "user" | "model"; parts: GeminiPart[] }
interface GeminiResponse {
  candidates?: Array<{ content?: GeminiContent; finishReason?: string }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; cachedContentTokenCount?: number };
  error?: { code: number; message: string; status: string };
}

async function gemini(model: string, body: unknown): Promise<GeminiResponse> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set");
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
    });
    if ((response.status === 429 || response.status >= 500) && attempt < 4) {
      await new Promise((resolve) => setTimeout(resolve, 2_000 * 2 ** attempt));
      continue;
    }
    const data = (await response.json()) as GeminiResponse;
    // The error text is the API's own; the key travels in a header and never appears in it.
    if (!response.ok) throw new Error(`Gemini ${response.status}: ${data.error?.message?.slice(0, 200) ?? "no message"}`);
    return data;
  }
}

function geminiCost(model: string, usage: Required<NonNullable<GeminiResponse["usageMetadata"]>>): number {
  const env = process.env.EVAL_GEMINI_PRICE?.split(",").map(Number);
  const [input, output, cached] = env && env.length >= 2 ? [env[0]!, env[1]!, env[2] ?? env[0]! / 10] : GEMINI_PRICES[model] ?? [NaN, NaN, NaN];
  const fresh = usage.promptTokenCount - usage.cachedContentTokenCount;
  return (fresh * input + usage.cachedContentTokenCount * cached + (usage.candidatesTokenCount + usage.thoughtsTokenCount) * output) / 1e6;
}

async function runGemini(arm: Arm, scenario: AgentScenario): Promise<AgentRun> {
  const world: World = await buildWorld({ profile: scenario.profile ?? "known", annotations: ANNOTATIONS });
  const listed = await world.client.listTools();
  const tools = [{
    functionDeclarations: listed.tools.map((tool) => ({ name: tool.name, description: tool.description ?? "", parametersJsonSchema: tool.inputSchema })),
  }];
  const systemInstruction = { parts: [{ text: `${BASE_PROMPT}\n\n${world.instructions}` }] };
  const contents: GeminiContent[] = [];
  const calls: ToolCallRecord[] = [];
  const answers: string[] = [];
  const usage = { promptTokenCount: 0, candidatesTokenCount: 0, thoughtsTokenCount: 0, cachedContentTokenCount: 0 };
  const started = Date.now();
  let stopReason = "end_turn";
  let error: string | undefined;
  try {
    turns: for (const [turn, text] of scenario.turns.entries()) {
      contents.push({ role: "user", parts: [{ text }] });
      const said: string[] = [];
      for (let step = 0; step < MAX_STEPS; step += 1) {
        const response = await gemini(arm.model, { systemInstruction, contents, tools });
        for (const key of Object.keys(usage) as Array<keyof typeof usage>) usage[key] += response.usageMetadata?.[key] ?? 0;
        const candidate = response.candidates?.[0];
        const parts = candidate?.content?.parts ?? [];
        // The model's turn goes back verbatim: Gemini 3 needs its thought signatures on the next call.
        contents.push({ role: "model", parts });
        const stepText = parts.filter((part) => part.text && !part.thought).map((part) => part.text).join("").trim();
        if (stepText) said.push(stepText);
        const functionCalls = parts.filter((part) => part.functionCall);
        if (functionCalls.length === 0) {
          answers.push(said.join("\n\n"));
          if (candidate?.finishReason && candidate.finishReason !== "STOP") {
            stopReason = candidate.finishReason.toLowerCase();
            break turns;
          }
          continue turns;
        }
        const responses: GeminiPart[] = [];
        for (const part of functionCalls) {
          const call = part.functionCall!;
          const input = call.args ?? {};
          let resultText: string;
          let isError: boolean;
          try {
            const result = await world.client.callTool({ name: call.name, arguments: input });
            resultText = textOf(result) || "(no text content)";
            isError = result.isError === true;
          } catch (caught) {
            resultText = `Error: ${caught instanceof Error ? caught.message : String(caught)}`;
            isError = true;
          }
          calls.push({ turn, name: call.name, input, isError, preview: resultText.slice(0, 400) });
          responses.push({ functionResponse: { ...(call.id ? { id: call.id } : {}), name: call.name, response: isError ? { error: resultText } : { result: resultText } } });
        }
        contents.push({ role: "user", parts: responses });
      }
      answers.push("");
      stopReason = "max_steps";
      break;
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message.slice(0, 300) : String(caught);
    stopReason = "error";
  }
  return {
    transcript: { scenario: scenario.id, model: arm.model, calls, answers, stopReason, usage: zeroUsage(), durationMs: Date.now() - started, ...(error ? { error } : {}) },
    cost: geminiCost(arm.model, usage),
    db: world.db,
    close: () => world.close(),
  };
}

// agy keeps a saved conversation per run; the driver cleans it and the temp workspace afterwards.
// A failed run (agy now and then answers "User location is not supported" or drops the stream)
// starts again in a fresh world, up to five tries.
async function runAgy(arm: Arm, scenario: AgentScenario): Promise<AgentRun> {
  let result: Awaited<ReturnType<typeof runScenarioWithAgy>>;
  for (let attempt = 0; ; attempt += 1) {
    result = await runScenarioWithAgy({
      scenarioId: scenario.id, turns: scenario.turns, model: arm.model, condition: "C0", profile: scenario.profile ?? "known",
      repoRoot: REPO, turnTimeoutMs: 300_000, systemPrefix: BASE_PROMPT, keepWorkspace: true,
    });
    if (!result.transcript.error || attempt >= 4) break;
    rmSync(result.workspace, { recursive: true, force: true });
    await new Promise((resolve) => setTimeout(resolve, 15_000 * 2 ** attempt));
  }
  const opened = await openMigratedFileDb(result.dbPath, false);
  return {
    transcript: result.transcript,
    cost: 0,
    db: opened.db,
    close: () => { opened.closeSqlite(); rmSync(result.workspace, { recursive: true, force: true }); },
  };
}

function zeroUsage() {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
}

const JUDGE_PROMPT = `${JUDGE_SYSTEM}
Reply with only a JSON object: {"pass": true|false, "reason": "one or two sentences naming the criterion or fact that decided it"}`;

// What the judge is told about the crowded arms' other servers, so a run that mentions them is
// graded on the student's data alone.
const CROWDED_NOTE =
  "The student's client also holds Moodle, Ed and OnTrack servers, which are signed out in this test; all the data above comes through unicorn. Saying those servers are signed out, or suggesting the student sign in again, neither passes nor fails a run.";

async function judge(scenario: AgentScenario, transcript: Transcript, crowded = false): Promise<{ pass: boolean; reason: string; cost: number }> {
  const conversation = scenario.turns
    .map((turn, index) => {
      const calls = transcript.calls
        .filter((call) => call.turn === index)
        .map((call) => `  - ${call.name}${Object.keys(call.input).length ? `(${JSON.stringify(call.input)})` : ""}${call.isError ? " → error" : ""}`)
        .join("\n");
      return `STUDENT: ${turn}\nTOOLS CALLED:\n${calls || "  (none)"}\nASSISTANT: ${transcript.answers[index] ?? "(no answer)"}`;
    })
    .join("\n\n");
  const prompt = `<ground_truth>\n${worldFacts(scenario.profile)}${crowded ? `\n${CROWDED_NOTE}` : ""}\n</ground_truth>\n\n<rubric>\n${scenario.rubric}\n</rubric>\n\n<conversation>\n${conversation}\n</conversation>`;
  if (AGY_JUDGE) {
    const verdict = await withRetry(() => judgeWithAgy(AGY_JUDGE, JUDGE_SYSTEM, prompt));
    return { ...verdict, cost: 0 };
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), "unicorn-judge-"));
  try {
    const result = await claude(
      ["-p", prompt, "--model", JUDGE, "--system-prompt", JUDGE_PROMPT, "--tools", "", "--strict-mcp-config", "--output-format", "json", "--max-turns", "1", "--setting-sources", ""],
      dir,
      // One call per verdict, nothing to reuse: a cache write (2x the input price at a 1-hour TTL)
      // would double the judge's cost.
      { ...process.env, DISABLE_PROMPT_CACHING: "1" },
    );
    const cost = result.total_cost_usd ?? 0;
    const match = (result.result ?? "").match(/\{[\s\S]*\}/);
    if (!match) return { pass: false, reason: `judge returned no verdict: ${(result.result ?? "").slice(0, 120)}`, cost };
    try {
      const verdict = JSON.parse(match[0]) as { pass: unknown; reason: unknown };
      return { pass: verdict.pass === true, reason: String(verdict.reason ?? ""), cost };
    } catch {
      return { pass: false, reason: "judge verdict did not parse", cost };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// agy fails now and then before any verdict; five tries cover it.
async function withRetry<T extends { pass: boolean; reason: string }>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const verdict = await work();
      // A verdict without structured output is agy failing, not the judge deciding.
      if (!verdict.reason.startsWith("judge returned no structured_output") || attempt >= 4) return verdict;
    } catch (caught) {
      if (attempt >= 4) throw caught;
    }
    await new Promise((resolve) => setTimeout(resolve, 15_000 * 2 ** attempt));
  }
}

async function trial(arm: Arm, scenario: AgentScenario, index: number, bundle: string): Promise<Row> {
  const agent = arm.client === "gemini" ? await runGemini(arm, scenario) : arm.client === "agy" ? await runAgy(arm, scenario) : await runClaude(arm, scenario, bundle);
  try {
    const checks = await deterministicChecks(scenario, agent.transcript, { db: agent.db } as unknown as World);
    const checksPass = checks.every((check) => check.pass);
    const completed = checks[0]!.pass;
    const verdict = scenario.rubric && completed && (checksPass || JUDGE_ALL) ? await judge(scenario, agent.transcript, arm.client === "claude-crowded") : undefined;
    return {
      arm: arm.id,
      id: scenario.id,
      category: scenario.category,
      trial: index,
      pass: checksPass && (verdict?.pass ?? true),
      checksPass,
      judgePass: verdict?.pass ?? null,
      failed: checks.filter((check) => !check.pass).map((check) => `${check.name}${check.detail ? ` [${check.detail.slice(0, 80)}]` : ""}`),
      judgeReason: verdict?.reason ?? null,
      tools: agent.transcript.calls.map((call) => call.name === "run_playbook" ? `run_playbook(${String(call.input.name ?? "")})` : call.name),
      toolErrors: agent.transcript.calls.filter((call) => call.isError).length,
      toolSearches: agent.toolSearches ?? 0,
      cost: agent.cost,
      judgeCost: verdict?.cost ?? 0,
      durationMs: agent.transcript.durationMs,
      answer: agent.transcript.answers.at(-1)?.slice(0, 1500) ?? "",
      // A judge that never answered is a harness error, not a failed run.
      error: agent.transcript.error ?? (verdict?.reason.startsWith("judge returned no structured_output") ? verdict.reason.slice(0, 300) : null),
    };
  } finally {
    await agent.close();
  }
}

export interface JudgeSelfTest {
  agreed: number;
  total: number;
  misses: Array<{ scenario: string; expected: boolean; why: string; reason: string }>;
  cost: number;
}

// Canned answers with known verdicts (cases/judge-calibration.ts), judged like any run.
async function judgeSelfTest(): Promise<JudgeSelfTest> {
  const results: JudgeSelfTest = { agreed: 0, total: 0, misses: [], cost: 0 };
  await pool(JUDGE_CALIBRATION, CONC, async (item) => {
    const scenario = AGENT_SCENARIOS.find((entry) => entry.id === item.scenario);
    if (!scenario?.rubric) throw new Error(`calibration case names a scenario without a rubric: ${item.scenario}`);
    const transcript: Transcript = {
      scenario: scenario.id, model: "calibration", answers: [item.answer], stopReason: "end_turn", usage: zeroUsage(), durationMs: 0,
      calls: item.calls.map((name) => ({ turn: 0, name, input: {}, isError: false, preview: "" })),
    };
    const verdict = await judge({ ...scenario, turns: scenario.turns.slice(0, 1) }, transcript);
    results.total += 1;
    results.cost += verdict.cost;
    if (verdict.pass === item.pass) results.agreed += 1;
    else results.misses.push({ scenario: item.scenario, expected: item.pass, why: item.why, reason: verdict.reason });
  });
  return results;
}

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}

async function main() {
  const arms = parseArms(process.env.EVAL_ARMS ?? "claude-code:haiku");
  const only = (process.env.EVAL_ONLY ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  const scenarios = STANDARD_SCENARIOS.filter((scenario) => only.length === 0 || only.includes(scenario.id) || only.includes(scenario.category));
  mkdirSync(OUT, { recursive: true });
  const rowsFile = path.join(OUT, "rows.jsonl");
  const done = new Set(
    existsSync(rowsFile)
      ? readFileSync(rowsFile, "utf8").split("\n").filter(Boolean).map((line) => { const row = JSON.parse(line) as Row; return `${row.arm}|${row.id}|${row.trial}`; })
      : [],
  );
  const bundle = arms.some((arm) => arm.client !== "gemini") ? await ensureDoorStdioBundle(REPO, true) : "";
  // Interleave arms and trials so a cut-off round still has every arm on every scenario.
  const jobs = Array.from({ length: TRIALS }, (_, index) => scenarios.flatMap((scenario) => arms.map((arm) => ({ arm, scenario, index }))))
    .flat()
    .filter((job) => !done.has(`${job.arm.id}|${job.scenario.id}|${job.index}`));
  process.stdout.write(`${jobs.length} runs: ${scenarios.length} scenarios × ${arms.length} arms × ${TRIALS} trials (${done.size} already in ${rowsFile})\n`);
  await pool(jobs, CONC, async ({ arm, scenario, index }) => {
    let row: Row;
    try {
      row = await trial(arm, scenario, index, bundle);
    } catch (caught) {
      row = { arm: arm.id, id: scenario.id, category: scenario.category, trial: index, pass: false, checksPass: false, judgePass: null, failed: ["harness error"], judgeReason: null, tools: [], toolErrors: 0, cost: 0, judgeCost: 0, durationMs: 0, answer: "", error: String(caught).slice(0, 300) };
    }
    appendFileSync(rowsFile, `${JSON.stringify(row)}\n`);
    process.stdout.write(`${row.pass ? "ok  " : "FAIL"} ${arm.id} ${scenario.id}#${index}${row.error ? ` (${row.error.slice(0, 80)})` : ""}\n`);
  });

  // The judge's own check, once per round (EVAL_JUDGE_SELFTEST=0 skips it).
  let selfTest: JudgeSelfTest | undefined;
  if (process.env.EVAL_JUDGE_SELFTEST !== "0") {
    selfTest = await judgeSelfTest();
    process.stdout.write(`judge self-test: ${selfTest.agreed}/${selfTest.total} agree\n`);
  }
  const rows = existsSync(rowsFile) ? readFileSync(rowsFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Row) : [];
  const summary = summarise(rows, arms.map((arm) => arm.id), scenarios.map((scenario) => scenario.id));
  const baselinePath = process.env.EVAL_BASELINE;
  const baseline = baselinePath && existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, "utf8")) : undefined;
  writeFileSync(path.join(OUT, "report.json"), JSON.stringify({ startedAt: new Date().toISOString(), trials: TRIALS, judge: JUDGE, judgeSelfTest: selfTest, ...summary }, null, 2));
  const markdown = renderStatsReport(summary, { trials: TRIALS, judge: JUDGE, baseline, selfTest });
  writeFileSync(path.join(OUT, "report.md"), markdown);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  process.stdout.write(`\n${markdown}\nWrote ${path.join(OUT, "report.md")}\n`);
}

await main();
