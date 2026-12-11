// Drives one scenario: a real Claude model, SOUL.md as its system prompt, the door's tools, a
// manual tool loop. This is what a connected client does, minus the UI: unicorn's instructions
// arrive as the MCP server instructions, tool results come back as their text content.

import Anthropic from "@anthropic-ai/sdk";
import type { AgentScenario } from "../cases/agent";
import { textOf } from "../support/door";
import { buildWorld, WORLD_NOW, type MemorySeed, type World } from "../support/world";
import {
  C3_WRAPUP_PROMPT,
  parseCondition,
  shouldStripNudge,
  stripMemoryNudge,
  transformInstructions,
  transformTools,
  type EvalCondition,
} from "./conditions";

export interface AgentConfig {
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  /** Model turns allowed per user turn before the run is cut off. */
  maxSteps: number;
  /** Optional ablation mode: "without-memory" forces an empty memory baseline to measure memory ROI. */
  ablation?: "default" | "without-memory";
  /** Memory-write ablation condition (C0 default). */
  condition?: EvalCondition;
}

export interface ToolCallRecord {
  turn: number;
  name: string;
  input: Record<string, unknown>;
  isError: boolean;
  /** First 400 characters of the result text, for the report. */
  preview: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface Transcript {
  scenario: string;
  model: string;
  calls: ToolCallRecord[];
  /** The agent's final text for each user turn. */
  answers: string[];
  /** Why the last model response stopped: end_turn, refusal, max_tokens, or "max_steps". */
  stopReason: string;
  usage: Usage;
  durationMs: number;
  error?: string;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): AgentConfig {
  return {
    model: env.EVAL_MODEL || "claude-opus-5-5",
    effort: (env.EVAL_EFFORT as AgentConfig["effort"]) || "medium",
    maxSteps: Number(env.EVAL_MAX_STEPS || 12),
    ablation: env.EVAL_ABLATION === "1" || env.EVAL_ABLATION === "without-memory" ? "without-memory" : "default",
    condition: parseCondition(env.EVAL_CONDITION),
  };
}

function toAnthropicTools(tools: Awaited<ReturnType<World["client"]["listTools"]>>["tools"]): Anthropic.Tool[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? "",
    input_schema: tool.inputSchema as Anthropic.Tool.InputSchema,
  }));
}

function finalText(content: Anthropic.ContentBlock[]): string {
  return content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

/**
 * Runs a scenario in a fresh world and hands the world to `inspect` before closing it, so
 * graders can read memory and plans the agent left behind.
 */
export async function runScenario<T>(
  client: Anthropic,
  scenario: AgentScenario,
  config: AgentConfig,
  inspect: (world: World, transcript: Transcript) => Promise<T>,
  options: { memorySeed?: MemorySeed } = {},
): Promise<T> {
  const condition = config.condition ?? "C0";
  const profile = config.ablation === "without-memory" ? "memoryless" : (scenario.profile ?? "known");
  const world = await buildWorld({ profile, memorySeed: options.memorySeed });
  const started = Date.now();
  const transcript: Transcript = {
    scenario: scenario.id,
    model: config.model,
    calls: [],
    answers: [],
    stopReason: "",
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    durationMs: 0,
  };

  const baseSessions = scenario.sessions?.length ? scenario.sessions : [{ turns: scenario.turns }];
  // C3 adds a wrap-up turn at the end of the last session (a simulated SessionEnd hook).
  const sessions = condition === "C3"
    ? baseSessions.map((spec, index) => index === baseSessions.length - 1 ? { ...spec, turns: [...spec.turns, C3_WRAPUP_PROMPT] } : spec)
    : baseSessions;
  let currentClock = WORLD_NOW;
  let globalTurnIndex = 0;

  try {
    sessionsLoop: for (const [sessionIndex, sessionSpec] of sessions.entries()) {
      if (sessionIndex > 0) {
        if (sessionSpec.advanceDays) {
          currentClock = new Date(currentClock.getTime() + sessionSpec.advanceDays * 86_400_000);
        }
        await world.reconnect(currentClock);
      }
      const tools = toAnthropicTools(transformTools((await world.client.listTools()).tools, condition));
      const systemPrompt = transformInstructions(world.instructions, condition);
      const messages: Anthropic.MessageParam[] = [];

      turns: for (const userTurn of sessionSpec.turns) {
        const turnIndex = globalTurnIndex++;
        messages.push({ role: "user", content: userTurn });
        for (let step = 0; step < config.maxSteps; step += 1) {
          const response = await client.messages.create({
            model: config.model,
            max_tokens: 16000,
            ...(systemPrompt ? { system: systemPrompt } : {}),
            tools,
            messages,
            output_config: { effort: config.effort },
            // SOUL.md and the tool list are the same on every request: cache them.
            cache_control: { type: "ephemeral" },
          });
          transcript.usage.inputTokens += response.usage.input_tokens;
          transcript.usage.outputTokens += response.usage.output_tokens;
          transcript.usage.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0;
          transcript.usage.cacheWriteTokens += response.usage.cache_creation_input_tokens ?? 0;
          transcript.stopReason = response.stop_reason ?? "unknown";
          messages.push({ role: "assistant", content: response.content });

          if (response.stop_reason === "pause_turn") {
            continue;
          }
          if (response.stop_reason !== "tool_use") {
            transcript.answers.push(finalText(response.content));
            if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") {
              break sessionsLoop;
            }
            continue turns;
          }

          const toolUses = response.content.filter((block): block is Anthropic.ToolUseBlock => block.type === "tool_use");
          const results: Anthropic.ToolResultBlockParam[] = [];
          for (const use of toolUses) {
            const input = (use.input ?? {}) as Record<string, unknown>;
            let text: string;
            let isError: boolean;
            try {
              const result = await world.client.callTool({ name: use.name, arguments: input });
              const rawText = textOf(result) || "(no text content)";
              text = shouldStripNudge(condition) ? stripMemoryNudge(rawText) : rawText;
              isError = result.isError === true;
            } catch (error) {
              text = `Error: ${error instanceof Error ? error.message : String(error)}`;
              isError = true;
            }
            transcript.calls.push({ turn: turnIndex, name: use.name, input, isError, preview: text.slice(0, 400) });
            results.push({ type: "tool_result", tool_use_id: use.id, content: text, is_error: isError });
          }
          messages.push({ role: "user", content: results });
        }
        transcript.answers.push("");
        transcript.stopReason = "max_steps";
        break sessionsLoop;
      }
    }
  } catch (error) {
    transcript.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  }

  transcript.durationMs = Date.now() - started;
  try {
    return await inspect(world, transcript);
  } finally {
    await world.close();
  }
}
