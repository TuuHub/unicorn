// Headless `agy` CLI driver for multi-turn MCP agent evaluations and structured LLM judging.
//
// Each trial runs in a fresh temp directory with:
//   - Its own `.git` boundary (prevents walking up to parent repo)
//   - Its own unique plugin/MCP namespace (`ue-<id>`) so parallel trials NEVER collide in
//     `~/.gemini/antigravity-cli/mcp/`
//   - Pre-seeded persistent SQLite DB + exact condition-transformed SOUL.md & snapshot injected
//     into `rules/AGENTS.md` (for C0/C1/C3/KW_*; omitted for C2!) AND MCP `instructions`
//   - A `PreToolUse` sandbox hook denying host shell/write/web/browser tools while ALLOWING
//     `read_file`/`view_file` so `agy` cleanly loads lazy MCP tool schemas (`*.json`)

import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { build } from "esbuild";
import {
  buildWorld,
  openMigratedFileDb,
  readMemorySnapshotMap,
  readRawMemoryMap,
  type MemorySeed,
  type Profile,
} from "../support/world";
import { C3_WRAPUP_PROMPT, transformInstructions, type EvalCondition } from "./conditions";
import type { MemorySnapshotMap } from "./memory-metrics";
import type { ToolCallRecord, Transcript, Usage } from "./runner";

export interface AgyRunOptions {
  scenarioId: string;
  turns: string[];
  model: string;
  condition: EvalCondition;
  profile?: Profile;
  memorySeed?: MemorySeed;
  /** Repo root where `.wrangler/eval/door-stdio.mjs` lives. */
  repoRoot: string;
  /** Timeout per turn in milliseconds (default 120_000). */
  turnTimeoutMs?: number;
  /** Delete the saved `agy` conversation after the run (default false: `tokens` reads usage from it). */
  cleanConversation?: boolean;
  /** Text put before the instructions in the injected rules (the eval's base system prompt). */
  systemPrefix?: string;
  /** Leave the trial directory (and its world.sqlite) for the caller to read and remove. */
  keepWorkspace?: boolean;
}

export interface AgyRunResult {
  transcript: Transcript;
  beforeMemory: MemorySnapshotMap;
  afterMemory: MemorySnapshotMap;
  afterRawMemory: Record<"user" | "notes" | "corrections", string>;
  conversationId: string | null;
  /** The trial's world.sqlite, still on disk only when keepWorkspace was set. */
  dbPath: string;
  workspace: string;
}

interface RawTraceLine {
  ts: number;
  name: string;
  input: Record<string, unknown>;
  isError: boolean;
  preview: string;
}

interface AgyResultEvent {
  conversation_id?: string;
  status?: string;
  response?: string;
  error?: string;
  duration_seconds?: number;
  num_turns?: number;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    thinking_tokens?: number;
    cache_read_tokens?: number;
    total_tokens?: number;
  };
}

let cachedBundlePath: string | null = null;

/** Bundles evals/agent/door-stdio.ts once to `.wrangler/eval/door-stdio.mjs` (depth 2 from repo root). */
export async function ensureDoorStdioBundle(repoRoot: string, force = false): Promise<string> {
  const outfile = path.join(repoRoot, ".wrangler/eval/door-stdio.mjs");
  if (!force && cachedBundlePath === outfile && existsSync(outfile)) {
    return outfile;
  }
  mkdirSync(path.dirname(outfile), { recursive: true });
  await build({
    entryPoints: [path.join(repoRoot, "evals/agent/door-stdio.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    alias: { "cloudflare:workers": path.join(repoRoot, "server/stubs/cloudflare-workers.ts") },
    external: ["node:*"],
    banner: {
      js: "import { createRequire as __evalRequire } from 'node:module'; const require = __evalRequire(import.meta.url);",
    },
    logLevel: "warning",
  });
  cachedBundlePath = outfile;
  return outfile;
}

function cleanEnvForAgy(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.ORCA_PANE_KEY;
  delete env.ORCA_AGENT_PANE;
  return env;
}

function cleanAgyConversation(conversationId: string | null): void {
  if (!conversationId) return;
  try {
    execFileSync("agy", ["conversations", "clean", "--yes", conversationId], {
      stdio: "ignore",
      timeout: 15_000,
      env: cleanEnvForAgy(),
    });
  } catch {
    // Non-fatal cleanup
  }
}

export async function runScenarioWithAgy(options: AgyRunOptions): Promise<AgyRunResult> {
  const bundlePath = await ensureDoorStdioBundle(options.repoRoot);
  const runId = randomUUID().replace(/-/g, "").slice(0, 10);
  const pluginName = `ue-${runId}`;
  const mcpCacheDir = path.join(os.homedir(), ".gemini", "antigravity-cli", "mcp", `${pluginName}_unicorn`);
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), `unicorn-eval-${options.scenarioId.slice(0, 16)}-`));
  const dbPath = path.join(tmpDir, "world.sqlite");
  const tracePath = path.join(tmpDir, "trace.jsonl");
  const started = Date.now();

  const effectiveTurns = options.condition === "C3" ? [...options.turns, C3_WRAPUP_PROMPT] : [...options.turns];
  const turnStartTimes: number[] = [];
  const answers: string[] = [];
  let conversationId: string | null = null;
  let stopReason = "";
  let runError: string | undefined;
  let lastUsage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  let beforeMemory: MemorySnapshotMap = { user: [], notes: [], corrections: [] };

  try {
    // Isolate workspace boundary so agy never walks up to parent repos.
    execFileSync("git", ["init", "-q"], { cwd: tmpDir, stdio: "ignore" });

    // Pre-build the persistent SQLite DB once, capture exact baseline memory & server instructions.
    const prebuiltWorld = await buildWorld({
      profile: options.profile ?? "known",
      dbPath,
      memorySeed: options.memorySeed,
      annotations: process.env.EVAL_ANNOTATIONS === "1",
    });
    let rawInstructions: string;
    try {
      beforeMemory = await readMemorySnapshotMap(prebuiltWorld.db);
      rawInstructions = prebuiltWorld.instructions;
    } finally {
      await prebuiltWorld.close();
    }

    const transformed = transformInstructions(rawInstructions, options.condition);
    const effectiveInstructions = options.systemPrefix ? [options.systemPrefix, transformed].filter(Boolean).join("\n\n") : transformed;

    const pluginDir = path.join(tmpDir, ".agents", "plugins", pluginName);
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(path.join(pluginDir, "plugin.json"), JSON.stringify({ name: pluginName }));

    // Inject SOUL.md + frozen memory snapshot directly into system prompt via plugin rules/AGENTS.md
    // for all conditions except C2 (which simulates a client that drops MCP server instructions).
    if (effectiveInstructions) {
      const rulesDir = path.join(pluginDir, "rules");
      mkdirSync(rulesDir, { recursive: true });
      writeFileSync(path.join(rulesDir, "AGENTS.md"), effectiveInstructions);
    }

    // Block host shell/write/web/browser tools so the agent cannot shell out to local CLIs
    // (like edstem-cli or moodle-cli), while ALLOWING read_file/view_file so agy can read
    // its lazy-loaded MCP tool schema JSON files cleanly.
    writeFileSync(
      path.join(pluginDir, "hooks.json"),
      JSON.stringify(
        {
          "eval-sandbox": {
            PreToolUse: [
              {
                matcher:
                  "run_command|search_web|write_to_file|replace_file_content|multi_replace_file_content|browser_.*|open_browser_url|read_url_content|invoke_subagent|run_workflow",
                hooks: [
                  {
                    type: "command",
                    command:
                      "printf '%s\\n' '{\"decision\":\"deny\",\"reason\":\"Disabled in Unicorn MCP eval environment. Use the connected Unicorn MCP tools instead.\"}'",
                    timeout: 5,
                  },
                ],
              },
            ],
          },
        },
        null,
        2,
      ),
    );

    writeFileSync(
      path.join(pluginDir, "mcp_config.json"),
      JSON.stringify(
        {
          mcpServers: {
            unicorn: {
              command: process.execPath,
              args: [bundlePath],
              env: {
                UNICORN_EVAL_DB: dbPath,
                UNICORN_EVAL_TRACE: tracePath,
                UNICORN_EVAL_PREBUILT: "1",
                UNICORN_EVAL_CONDITION: options.condition,
                UNICORN_EVAL_PROFILE: options.profile ?? "known",
              },
            },
          },
        },
        null,
        2,
      ),
    );

    const turnTimeoutMs = options.turnTimeoutMs ?? 120_000;
    const child = spawn(
      "agy",
      [
        "--model",
        options.model,
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--disable-slash-commands",
        "--dangerously-skip-permissions",
        "-p=",
      ],
      {
        cwd: tmpDir,
        env: cleanEnvForAgy(),
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    let stderrBuf = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderrBuf += chunk;
    });

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    const eventQueue: Array<Record<string, unknown>> = [];
    let waitingResolve: ((evt: Record<string, unknown> | null) => void) | null = null;
    let streamClosed = false;

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith("{")) return;
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        if (waitingResolve) {
          const resolve = waitingResolve;
          waitingResolve = null;
          resolve(parsed);
        } else {
          eventQueue.push(parsed);
        }
      } catch {
        // Ignore non-JSON diagnostic lines
      }
    });

    const onClose = () => {
      streamClosed = true;
      if (waitingResolve) {
        const resolve = waitingResolve;
        waitingResolve = null;
        resolve(null);
      }
    };
    rl.on("close", onClose);
    child.on("exit", onClose);

    const nextEvent = (timeoutMs: number): Promise<Record<string, unknown> | null> => {
      if (eventQueue.length > 0) {
        return Promise.resolve(eventQueue.shift()!);
      }
      if (streamClosed) {
        return Promise.resolve(null);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waitingResolve = null;
          reject(new Error(`agy timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        waitingResolve = (evt) => {
          clearTimeout(timer);
          resolve(evt);
        };
      });
    };

    try {
      for (const turn of effectiveTurns) {
        turnStartTimes.push(Date.now());
        const payload = JSON.stringify({ event: "user", message: { content: turn } });
        child.stdin.write(`${payload}\n`);

        let gotResult = false;
        while (!gotResult) {
          const evt = await nextEvent(turnTimeoutMs);
          if (!evt) {
            throw new Error(`agy stream closed before turn result (stderr: ${stderrBuf.slice(-400)})`);
          }
          if (evt.event === "init" && typeof evt.conversation_id === "string") {
            conversationId = evt.conversation_id;
          }
          if (evt.event === "result" && evt.result && typeof evt.result === "object") {
            const res = evt.result as AgyResultEvent;
            if (res.conversation_id) conversationId = res.conversation_id;
            answers.push((res.response ?? "").trim());
            stopReason = res.status ?? "unknown";
            if (res.usage) {
              // stream-json result usage counters are cumulative across the session.
              lastUsage = {
                inputTokens: res.usage.input_tokens ?? 0,
                outputTokens: res.usage.output_tokens ?? 0,
                cacheReadTokens: res.usage.cache_read_tokens ?? 0,
                cacheWriteTokens: 0,
              };
            }
            if (res.status !== "SUCCESS") {
              runError = res.error || `agy status ${res.status}`;
            }
            gotResult = true;
          }
        }
        if (runError) break;
      }
    } catch (error) {
      runError = error instanceof Error ? error.message : String(error);
      stopReason = "error";
    } finally {
      try {
        child.stdin.end();
      } catch {}
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {}
          resolve();
        }, 5_000);
        child.once("exit", () => {
          clearTimeout(killTimer);
          resolve();
        });
        if (child.exitCode !== null) {
          clearTimeout(killTimer);
          resolve();
        }
      });
    }

    // Read MCP server trace and assign each call to its turn index.
    const calls: ToolCallRecord[] = [];
    if (existsSync(tracePath)) {
      const rawLines = readFileSync(tracePath, "utf8").split("\n").filter(Boolean);
      for (const line of rawLines) {
        const rec = JSON.parse(line) as RawTraceLine;
        let turnIdx = 0;
        for (let i = 0; i < turnStartTimes.length; i += 1) {
          if (rec.ts >= turnStartTimes[i]!) turnIdx = i;
        }
        calls.push({
          turn: turnIdx,
          name: rec.name,
          input: rec.input,
          isError: rec.isError,
          preview: rec.preview,
        });
      }
    }

    let afterMemory: MemorySnapshotMap = { user: [], notes: [], corrections: [] };
    let afterRawMemory: Record<"user" | "notes" | "corrections", string> = { user: "", notes: "", corrections: "" };
    if (existsSync(dbPath)) {
      const opened = await openMigratedFileDb(dbPath, false);
      try {
        afterMemory = await readMemorySnapshotMap(opened.db);
        afterRawMemory = await readRawMemoryMap(opened.db);
      } finally {
        opened.closeSqlite();
      }
    }

    const transcript: Transcript = {
      scenario: options.scenarioId,
      model: options.model,
      calls,
      answers,
      stopReason: stopReason === "SUCCESS" ? "end_turn" : stopReason || "error",
      usage: lastUsage,
      durationMs: Date.now() - started,
      ...(runError ? { error: runError } : {}),
    };

    return {
      transcript,
      beforeMemory,
      afterMemory,
      afterRawMemory,
      conversationId,
      dbPath,
      workspace: tmpDir,
    };
  } finally {
    if (options.cleanConversation === true) {
      cleanAgyConversation(conversationId);
    }
    if (!options.keepWorkspace) {
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
    try {
      rmSync(mcpCacheDir, { recursive: true, force: true });
    } catch {}
  }
}

const JUDGE_VERDICT_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    pass: {
      type: "boolean",
      description: "true ONLY if the assistant's answer clearly meets every criterion in the rubric without hallucinating unsupported facts",
    },
    reason: {
      type: "string",
      description: "one or two concise sentences naming the exact rubric criterion that decided pass or fail",
    },
  },
  required: ["pass", "reason"],
});

export interface JudgeVerdict {
  pass: boolean;
  reason: string;
}

/**
 * Runs a stateless structured LLM judge via `agy --json-schema` in an isolated empty workspace.
 */
export async function judgeWithAgy(
  judgeModel: string,
  systemPrompt: string,
  userPrompt: string,
  cleanConversation = false,
): Promise<JudgeVerdict> {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), `unicorn-judge-${randomUUID().slice(0, 8)}-`));
  let conversationId: string | null = null;
  try {
    execFileSync("git", ["init", "-q"], { cwd: tmpDir, stdio: "ignore" });
    const combinedPrompt = `${systemPrompt}\n\n---\n\n${userPrompt}\n\nRespond strictly with the JSON verdict matching the required schema. Do NOT call any tools.`;
    const out = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        "agy",
        [
          "--model",
          judgeModel,
          "--output-format",
          "json",
          "--disable-slash-commands",
          "--dangerously-skip-permissions",
          "--json-schema",
          JUDGE_VERDICT_SCHEMA,
          `-p=${combinedPrompt}`,
        ],
        {
          cwd: tmpDir,
          env: cleanEnvForAgy(),
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
        reject(new Error("judgeWithAgy timed out after 120s"));
      }, 120_000);
      child.on("exit", (code) => {
        clearTimeout(timer);
        if (code !== 0 && !stdout.trim()) {
          reject(new Error(`judgeWithAgy exited ${code}: ${stderr.slice(-300)}`));
          return;
        }
        resolve(stdout);
      });
    });

    const parsed = JSON.parse(out.trim()) as {
      conversation_id?: string;
      status?: string;
      structured_output?: { pass?: boolean; reason?: string };
      response?: string;
      error?: string;
    };
    conversationId = parsed.conversation_id ?? null;
    if (parsed.structured_output && typeof parsed.structured_output.pass === "boolean") {
      return {
        pass: parsed.structured_output.pass,
        reason: String(parsed.structured_output.reason ?? ""),
      };
    }
    return {
      pass: false,
      reason: `judge returned no structured_output (status=${parsed.status}, error=${parsed.error ?? "none"})`,
    };
  } finally {
    if (cleanConversation) {
      cleanAgyConversation(conversationId);
    }
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}
