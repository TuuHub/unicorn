// The comparison of unicorn with the separate source servers (evals/compare/README.md).
//
//   node evals/compare/run.mjs runner
//
// Each run is one scenario (evals/compare/scenarios.ts) in one arm, with every session of the
// scenario in a fresh client. The arms differ only in which MCP servers the client holds and what
// memory it starts with; the model, the client loop and the base prompt are the same:
//
//   A   the Moodle, Ed and OnTrack servers, built from their own source over the fake world
//   B   A plus the client's own notes (saved through a notes server, put in the prompt each session)
//   C   unicorn, onboarded but no facts in memory, perception on as shipped
//   C0  C with perception off (no annotations), forum-change family only
//   D   unicorn with the same seed memory as B
//   E   D plus the three source servers; join family and the OnTrack scenarios only
//   P   the campus pass with every source Operation as its own tool; T the same pass as one tree
//   N   T from the checkout in COMPARE_PASS_NEXT, to compare a later version on the same questions
//   F   B plus one `changes` tool: raw snapshots of each source through the cores (daily at 09:00
//       and whenever it is called), diffed by stable id and content hash; no unicorn
//
// Env:
//   COMPARE_DRIVER      agy (default; the local Gemini CLI), claude (Claude Code headless, the local
//                       sign-in) or gemini-api (GEMINI_API_KEY)
//   COMPARE_MODEL       model for the agent (agy: gemini-4-hydrogen-medium; claude: claude-haiku-5-5;
//                       API: gemini-3.5-flash)
//   COMPARE_DEFER       1: the claude driver keeps ToolSearch, so MCP tools are looked up by name first,
//                       as in a real Claude Code session; default every tool is loaded from the start
//   COMPARE_PASS_NEXT   a second checkout of this repo; arm N is its tree (see build.mjs)
//   COMPARE_FIXTURES    fixtures folder (default .wrangler/compare/fixtures; build-fixtures reads it too)
//   COMPARE_JUDGE       judge model (default COMPARE_MODEL), on the same driver
//   COMPARE_ARMS        arms to run (default A,B,C,C0,D,E,F)
//   COMPARE_ONLY        scenario ids or families
//   COMPARE_TRIALS      trials per scenario and arm (default 20 for families 2-5, 10 for the rest)
//   COMPARE_CONC        runs at once (default 4)
//   COMPARE_PRICE       "<input $/MTok>,<output $/MTok>" when the model is not in the price table
//   COMPARE_OUT         output folder (default evals/results/compare-<time>); rows.jsonl resumes
//
// Needs `node evals/compare/build.mjs` (the source servers) and the fixtures
// (`node evals/compare/run.mjs build-fixtures`, which reads the committed judge cache and needs no key).
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { openMigratedFileDb, readRawMemoryMap } from "../support/world";
import { MEMORY_SEED, MEMORY_SEED_TEXT, ONBOARDED_NO_FACTS, SCENARIOS, type CompareScenario, type Family } from "./scenarios";
import { syncTimes, WORLD_NOW, ZONE } from "./semester";
import { CachedJudge, syncDatabaseAt } from "./unicorn-world";
import { VARIANTS } from "./variants";

const REPO = process.cwd();
const OUT_DIR = path.join(REPO, ".wrangler/compare");
const FIXTURES = path.resolve(process.env.COMPARE_FIXTURES ?? path.join(OUT_DIR, "fixtures"));
const DRIVER = (process.env.COMPARE_DRIVER ?? "agy") as "agy" | "claude" | "gemini-api";
const MODEL = process.env.COMPARE_MODEL ?? { agy: "gemini-4-hydrogen-medium", claude: "claude-haiku-5-5", "gemini-api": "gemini-3.5-flash" }[DRIVER];
const DEFER = process.env.COMPARE_DEFER === "1";
const JUDGE_MODEL = process.env.COMPARE_JUDGE ?? MODEL;
const CONC = Math.max(1, Number(process.env.COMPARE_CONC ?? 4));
const OUT = path.resolve(process.env.COMPARE_OUT ?? path.join("evals", "results", `compare-${new Date().toISOString().replace(/[:.]/g, "-")}`));
const MAX_STEPS = 20;
const TURN_TIMEOUT_MS = 240_000;

export type ArmId = "A" | "B" | "C" | "C0" | "D" | "E" | "F" | "P" | "T" | "N";
const ALL_ARMS: ArmId[] = ["A", "B", "C", "C0", "D", "E", "F", "P", "T", "N"];
const ARM_NOTE: Record<ArmId, string> = {
  A: "Moodle, Ed and OnTrack servers, no memory",
  B: "Moodle, Ed and OnTrack servers plus the client's own notes",
  C: "unicorn, onboarded with no facts",
  C0: "unicorn, onboarded with no facts, perception off",
  D: "unicorn with memory",
  E: "unicorn with memory plus the three source servers",
  F: "B plus raw snapshots and a changes tool, no unicorn",
  P: "the campus pass, every source Operation as its own tool (PASS_SHAPE=catalog)",
  T: "the campus pass as one tree: fetch, search, changes, act",
  N: "the tree from the later checkout (COMPARE_PASS_NEXT)",
};

const isPass = (arm: ArmId) => arm === "P" || arm === "T" || arm === "N";

/** Which arms a scenario runs in: C0 on the forum-change family, E on joins and OnTrack. */
export function armApplies(arm: ArmId, scenario: CompareScenario): boolean {
  if (arm === "C0") return scenario.family === "forum-change";
  if (arm === "E") return scenario.family === "join" || scenario.ontrack === true;
  // The pass has no memory: the memory families measure something it does not offer.
  if (isPass(arm)) return scenario.family !== "memory-same" && scenario.family !== "memory-cross";
  return true;
}

const LONG_FAMILIES: Family[] = ["join", "history", "forum-change", "memory-same", "memory-cross", "longitudinal"];
function trialsFor(scenario: CompareScenario): number {
  if (process.env.COMPARE_TRIALS) return Math.max(1, Number(process.env.COMPARE_TRIALS));
  return LONG_FAMILIES.includes(scenario.family) ? 20 : 10;
}

// $/MTok (input, output). Gemini's thinking tokens are billed as output.
const PRICES: Record<string, [number, number]> = {
  "gemini-3.5-flash": [1.5, 9],
  "gemini-3.5-flash-lite": [0.3, 2.5],
};
function cost(model: string, input: number, output: number): number {
  const env = process.env.COMPARE_PRICE?.split(",").map(Number);
  const [inPrice, outPrice] = env && env.length >= 2 ? [env[0]!, env[1]!] : PRICES[model] ?? [NaN, NaN];
  return (input * inPrice + output * outPrice) / 1e6;
}

// --- servers ---------------------------------------------------------------------------------------

interface ServerSpec { name: string; command: string; args: string[]; env: Record<string, string> }

interface SessionPlan {
  index: number;
  at: string;
  variant: string;
  client: "same" | "other";
  turns: string[];
  syncs?: string[];
}

function plan(scenario: CompareScenario, arm: ArmId): SessionPlan[] {
  return scenario.sessions.map((session, index) => {
    const variant = session.variant ?? "base";
    return {
      index,
      at: session.at ?? WORLD_NOW,
      variant: arm === "C0" && variant === "base" ? "no-perception" : variant,
      client: session.client ?? "same",
      turns: session.turns,
      ...(session.syncs ? { syncs: session.syncs } : {}),
    };
  });
}

/** One trial's private files: a database per session, the client notes, the memory carried over. */
interface TrialState { dir: string; memoryFile?: string; deltaDir?: string; lastAt?: string }

function serversFor(arm: ArmId, scenario: CompareScenario, session: SessionPlan, state: TrialState, trace: string): ServerSpec[] {
  const common = { COMPARE_AT: session.at, COMPARE_EXPIRED: (scenario.expired ?? []).join(","), UNICORN_EVAL_TRACE: trace };
  const node = process.execPath;
  const source = (name: string, file: string): ServerSpec => ({ name, command: node, args: [path.join(OUT_DIR, `${file}.mjs`)], env: { ...common } });
  const sources = [source("moodle", "moodle"), source("edstem", "ed"), source("ontrack", "ontrack")];
  const unicorn = (): ServerSpec => {
    const db = path.join(state.dir, `s${session.index}.sqlite`);
    return { name: "unicorn", command: node, args: [path.join(OUT_DIR, "door-stdio.mjs")], env: { ...common, COMPARE_DB: db, ...(state.memoryFile ? { COMPARE_MEMORY: state.memoryFile } : {}) } };
  };
  const pass = (shape: "tree" | "catalog", file = "pass"): ServerSpec => ({
    name: "unicorn",
    command: node,
    args: [path.join(OUT_DIR, `${file}.mjs`)],
    env: { ...common, COMPARE_DB: path.join(state.dir, `s${session.index}.sqlite`), PASS_SHAPE: shape },
  });
  switch (arm) {
    case "P": return [pass("catalog")];
    case "T": return [pass("tree")];
    case "N": return [pass("tree", "pass-next")];
    case "A": return sources;
    case "B": return [...sources, { name: "memory", command: node, args: [path.join(OUT_DIR, "notes.mjs")], env: { ...common, COMPARE_NOTES: notesFile(state, session) } }];
    case "C": case "C0": case "D": return [unicorn()];
    case "E": return [unicorn(), ...sources];
    case "F": return [
      ...sources,
      { name: "memory", command: node, args: [path.join(OUT_DIR, "notes.mjs")], env: { ...common, COMPARE_NOTES: notesFile(state, session) } },
      { name: "delta", command: node, args: [path.join(OUT_DIR, "delta.mjs")], env: { ...common, COMPARE_DELTA: state.deltaDir!, COMPARE_DELTA_SYNCS: deltaSchedule(state, session).join(",") } },
    ];
  }
}

const usesUnicorn = (arm: ArmId) => arm === "C" || arm === "C0" || arm === "D" || arm === "E";
let periodicJudge: CachedJudge | undefined;

/** Brings a fixture to the later checkout's schema: the migrations this one does not have yet. */
function migrateToNext(db: string): void {
  const next = path.join(path.resolve(process.env.COMPARE_PASS_NEXT!), "migrations");
  const own = new Set(readdirSync(path.join(REPO, "migrations")));
  const sqlite = new DatabaseSync(db);
  try {
    for (const file of readdirSync(next).filter((name) => name.endsWith(".sql") && !own.has(name)).sort()) sqlite.exec(readFileSync(path.join(next, file), "utf8"));
  } finally {
    sqlite.close();
  }
}

/** unicorn's database for a session: the variant's fixture, or the last session's when it syncs on. */
async function prepareSession(arm: ArmId, state: TrialState, session: SessionPlan): Promise<void> {
  if (usesUnicorn(arm) || isPass(arm)) {
    const db = path.join(state.dir, `s${session.index}.sqlite`);
    const previous = path.join(state.dir, `s${session.index - 1}.sqlite`);
    const from = session.syncs && session.index > 0 && existsSync(previous) ? previous : path.join(FIXTURES, `${session.variant}.sqlite`);
    for (const suffix of ["", "-wal", "-shm"]) if (existsSync(`${from}${suffix}`)) copyFileSync(`${from}${suffix}`, `${db}${suffix}`);
    if (arm === "N" && from !== previous) migrateToNext(db);
    if (session.syncs?.length) {
      // The perception cache covers these cycles (build-fixtures rehearses them), so no key is needed.
      periodicJudge ??= new CachedJudge(path.join(REPO, "evals/compare/judgments.json"));
      await syncDatabaseAt(db, session.syncs, periodicJudge, VARIANTS[session.variant] ?? { id: session.variant });
    }
  }
  if (arm === "F" && !state.deltaDir) {
    state.deltaDir = path.join(state.dir, "delta");
    mkdirSync(state.deltaDir, { recursive: true });
    copyFileSync(path.join(FIXTURES, `delta-${session.variant}.json`), path.join(state.deltaDir, "delta.json"));
  }
}

/** Arm F's scheduled snapshots before a session: the daily 09:00 runs up to now and the session's sync points. */
function deltaSchedule(state: TrialState, session: SessionPlan): string[] {
  const daily = syncTimes(session.at).filter((time) => time <= session.at);
  return [...new Set([...daily, ...(session.syncs ?? [])])].sort();
}

function notesFile(state: TrialState, session: SessionPlan): string {
  return path.join(state.dir, `notes-${session.client}.json`);
}

function seedTrial(arm: ArmId, state: TrialState): void {
  if (arm === "B" || arm === "F") {
    // The client that knows the student: the same profile and correction as unicorn's memory in D.
    writeFileSync(path.join(state.dir, "notes-same.json"), `${JSON.stringify(MEMORY_SEED_TEXT.map((text, index) => ({ id: index + 1, text })), null, 2)}\n`);
    writeFileSync(path.join(state.dir, "notes-other.json"), "[]\n");
  }
  if (arm === "D" || arm === "E") {
    state.memoryFile = path.join(state.dir, "memory.json");
    writeFileSync(state.memoryFile, JSON.stringify(MEMORY_SEED));
  }
  if (arm === "C" || arm === "C0") {
    // Onboarded, no facts: one profile entry ends unicorn's cold start (the door's onboarding line
    // and playbook) without telling the agent anything about the student.
    state.memoryFile = path.join(state.dir, "memory.json");
    writeFileSync(state.memoryFile, JSON.stringify(ONBOARDED_NO_FACTS));
  }
}

/** After a session, unicorn's memory is what the next session starts with (any client). */
async function carryMemory(arm: ArmId, state: TrialState, session: SessionPlan): Promise<void> {
  if (!usesUnicorn(arm)) return;
  const db = path.join(state.dir, `s${session.index}.sqlite`);
  if (!existsSync(db)) return;
  const opened = await openMigratedFileDb(db, false);
  try {
    state.memoryFile = path.join(state.dir, "memory.json");
    writeFileSync(state.memoryFile, JSON.stringify(await readRawMemoryMap(opened.db)));
  } finally {
    opened.closeSqlite();
  }
}

// --- the prompt ------------------------------------------------------------------------------------

export function melbourneMoment(at: string): string {
  const date = new Date(at);
  const day = new Intl.DateTimeFormat("en-AU", { timeZone: ZONE, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(date).replace(",", "");
  const time = new Intl.DateTimeFormat("en-AU", { timeZone: ZONE, hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
  return `${day}, ${time}`;
}

function basePrompt(session: SessionPlan): string {
  // The world's clock is not the real one; a real client and the servers agree on today.
  return `You are the student's study assistant inside a chat app. Answer from the student's own data through the connected tools. Today is ${melbourneMoment(session.at)} in Melbourne.`;
}

interface PromptContext { notes?: string[]; skill?: string }

// Arm F's skill: what a student's agent should know about the sources, not a procedure.
export const DELTA_SKILL = `# Keeping up with the student's units
The changes tool keeps raw snapshots of Moodle, Ed and OnTrack, taken every morning and whenever you call it, and lists what was added, changed or removed between them, by item.
- Dates and pages change quietly: Moodle can move a due date or edit an assignment page without an announcement. A changed item's line shows the fields that differ.
- Staff often change a requirement in a reply to a classmate's question, not in an announcement. A thread whose reply count went up may hold one; read it before saying nothing changed.
- Classmates' posts are not rules; only staff (tutors, lecturers, admins) can change what is required.
- When a source could not be read, say so and say how old its data is.`;

function systemPrompt(session: SessionPlan, instructions: Array<{ name: string; text: string }>, notes?: string[], skill?: string): string {
  const parts = [basePrompt(session)];
  if (skill) parts.push(skill);
  if (notes) {
    parts.push(`# What you remember about this user\nYour saved notes, from earlier conversations:\n${notes.length ? notes.map((note) => `- ${note}`).join("\n") : "(none yet)"}`);
  }
  for (const { name, text } of instructions) if (text.trim()) parts.push(`# Instructions from the ${name} server\n${text.trim()}`);
  return parts.join("\n\n");
}

function readNotes(file: string): string[] {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Array<{ id: number; text: string }>).map((note) => `[${note.id}] ${note.text}`) : [];
}

function serverEnv(spec: ServerSpec): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && key !== "GEMINI_API_KEY") env[key] = value;
  return { ...env, ...spec.env };
}

async function connect(spec: ServerSpec): Promise<Client> {
  const client = new Client({ name: "compare", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command: spec.command, args: spec.args, env: serverEnv(spec), stderr: "ignore" }));
  return client;
}

// --- one session -----------------------------------------------------------------------------------

interface ToolCall { session: number; turn: number; name: string; isError: boolean; preview: string }
interface SessionRun { answers: string[]; inputTokens: number; outputTokens: number; /** Set when the client reports its own cost. */ cost?: number; error?: string }

function readTrace(file: string, session: number, turnStarts: number[]): ToolCall[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => {
    const record = JSON.parse(line) as { ts: number; name: string; isError: boolean; preview: string };
    let turn = 0;
    turnStarts.forEach((start, index) => { if (record.ts >= start) turn = index; });
    return { session, turn, name: record.name, isError: record.isError, preview: record.preview };
  });
}

interface GeminiPart { text?: string; thought?: boolean; functionCall?: { id?: string; name: string; args?: Record<string, unknown> }; functionResponse?: unknown }
interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  error?: { message: string };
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
    // The key travels in a header and never appears in the API's error text.
    if (!response.ok) throw new Error(`Gemini ${response.status}: ${data.error?.message?.slice(0, 200) ?? "no message"}`);
    return data;
  }
}

/** The Gemini API arm: a plain tool loop, text results only, every server's tools as `<server>__<tool>`. */
async function sessionGeminiApi(specs: ServerSpec[], session: SessionPlan, context: PromptContext, turnStarts: number[]): Promise<SessionRun> {
  const clients = new Map<string, Client>();
  const run: SessionRun = { answers: [], inputTokens: 0, outputTokens: 0 };
  try {
    for (const spec of specs) clients.set(spec.name, await connect(spec));
    const declarations: unknown[] = [];
    const instructions: Array<{ name: string; text: string }> = [];
    for (const [name, client] of clients) {
      instructions.push({ name, text: client.getInstructions() ?? "" });
      const { tools } = await client.listTools();
      for (const tool of tools) declarations.push({ name: `${name}__${tool.name}`, description: tool.description ?? "", parametersJsonSchema: tool.inputSchema });
    }
    const systemInstruction = { parts: [{ text: systemPrompt(session, instructions, context.notes, context.skill) }] };
    const contents: Array<{ role: "user" | "model"; parts: GeminiPart[] }> = [];
    turns: for (const text of session.turns) {
      turnStarts.push(Date.now());
      contents.push({ role: "user", parts: [{ text }] });
      const said: string[] = [];
      for (let step = 0; step < MAX_STEPS; step += 1) {
        const response = await gemini(MODEL, { systemInstruction, contents, tools: [{ functionDeclarations: declarations }] });
        run.inputTokens += response.usageMetadata?.promptTokenCount ?? 0;
        run.outputTokens += (response.usageMetadata?.candidatesTokenCount ?? 0) + (response.usageMetadata?.thoughtsTokenCount ?? 0);
        const parts = response.candidates?.[0]?.content?.parts ?? [];
        contents.push({ role: "model", parts });
        const stepText = parts.filter((part) => part.text && !part.thought).map((part) => part.text).join("").trim();
        if (stepText) said.push(stepText);
        const calls = parts.filter((part) => part.functionCall);
        if (calls.length === 0) {
          run.answers.push(said.join("\n\n"));
          continue turns;
        }
        const responses: GeminiPart[] = [];
        for (const part of calls) {
          const call = part.functionCall!;
          const [server, ...rest] = call.name.split("__");
          const tool = rest.join("__");
          let resultText: string;
          let isError = false;
          try {
            const client = clients.get(server ?? "");
            if (!client) throw new Error(`no server for ${call.name}`);
            const result = await client.callTool({ name: tool, arguments: call.args ?? {} });
            const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
            resultText = content.filter((entry) => entry.type === "text").map((entry) => entry.text).join("\n")
              || (result.structuredContent ? JSON.stringify(result.structuredContent) : "(no text content)");
            isError = result.isError === true;
          } catch (caught) {
            resultText = `Error: ${caught instanceof Error ? caught.message : String(caught)}`;
            isError = true;
          }
          responses.push({ functionResponse: { ...(call.id ? { id: call.id } : {}), name: call.name, response: isError ? { error: resultText } : { result: resultText } } });
        }
        contents.push({ role: "user", parts: responses });
      }
      run.answers.push(said.join("\n\n"));
      run.error = "max_steps";
      break;
    }
  } catch (caught) {
    run.error = caught instanceof Error ? caught.message.slice(0, 300) : String(caught);
  } finally {
    await Promise.all([...clients.values()].map((client) => client.close().catch(() => undefined)));
  }
  return run;
}

function agyEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.ORCA_PANE_KEY;
  delete env.ORCA_AGENT_PANE;
  return env;
}

/** What each server tells its client, read once before an agy session (agy does not forward it). */
async function probeInstructions(specs: ServerSpec[]): Promise<Array<{ name: string; text: string }>> {
  const out: Array<{ name: string; text: string }> = [];
  for (const spec of specs) {
    // The probe must not write the trace or consume carried memory differently: no trace, same env.
    const client = await connect({ ...spec, env: { ...spec.env, UNICORN_EVAL_TRACE: "" } });
    try {
      out.push({ name: spec.name, text: client.getInstructions() ?? "" });
    } finally {
      await client.close().catch(() => undefined);
    }
  }
  return out;
}

const AGY_DENY = "run_command|search_web|write_to_file|replace_file_content|multi_replace_file_content|browser_.*|open_browser_url|read_url_content|invoke_subagent|run_workflow";

/** The local Gemini CLI: one headless agy process per session, the servers in a plugin. */
async function sessionAgy(specs: ServerSpec[], session: SessionPlan, context: PromptContext, turnStarts: number[]): Promise<SessionRun> {
  const run: SessionRun = { answers: [], inputTokens: 0, outputTokens: 0 };
  const pluginName = `uc-${randomUUID().replace(/-/g, "").slice(0, 10)}`;
  const dir = mkdtempSync(path.join(os.tmpdir(), "unicorn-compare-"));
  let conversationId: string | null = null;
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir, stdio: "ignore" });
    const instructions = await probeInstructions(specs);
    const plugin = path.join(dir, ".agents", "plugins", pluginName);
    mkdirSync(path.join(plugin, "rules"), { recursive: true });
    writeFileSync(path.join(plugin, "plugin.json"), JSON.stringify({ name: pluginName }));
    writeFileSync(path.join(plugin, "rules", "AGENTS.md"), systemPrompt(session, instructions, context.notes, context.skill));
    writeFileSync(path.join(plugin, "hooks.json"), JSON.stringify({
      "eval-sandbox": { PreToolUse: [{ matcher: AGY_DENY, hooks: [{ type: "command", command: "printf '%s\\n' '{\"decision\":\"deny\",\"reason\":\"Disabled in this test. Use the connected MCP tools.\"}'", timeout: 5 }] }] },
    }));
    writeFileSync(path.join(plugin, "mcp_config.json"), JSON.stringify({
      mcpServers: Object.fromEntries(specs.map((spec) => [spec.name, { command: spec.command, args: spec.args, env: spec.env }])),
    }, null, 2));

    const child = spawn("agy", ["--model", MODEL, "--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands", "--dangerously-skip-permissions", "-p="], { cwd: dir, env: agyEnv(), stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    const queue: Array<Record<string, any>> = [];
    let waiting: ((event: Record<string, any> | null) => void) | null = null;
    let closed = false;
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      if (!line.trim().startsWith("{")) return;
      try {
        const event = JSON.parse(line) as Record<string, any>;
        if (waiting) { const resolve = waiting; waiting = null; resolve(event); } else queue.push(event);
      } catch { /* diagnostics */ }
    });
    const onClose = () => { closed = true; if (waiting) { const resolve = waiting; waiting = null; resolve(null); } };
    rl.on("close", onClose);
    child.on("exit", onClose);
    const next = (): Promise<Record<string, any> | null> => {
      if (queue.length) return Promise.resolve(queue.shift()!);
      if (closed) return Promise.resolve(null);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiting = null; reject(new Error(`agy timed out after ${TURN_TIMEOUT_MS} ms`)); }, TURN_TIMEOUT_MS);
        waiting = (event) => { clearTimeout(timer); resolve(event); };
      });
    };
    try {
      for (const turn of session.turns) {
        turnStarts.push(Date.now());
        child.stdin.write(`${JSON.stringify({ event: "user", message: { content: turn } })}\n`);
        for (;;) {
          const event = await next();
          if (!event) throw new Error(`agy closed before the turn ended (${stderr.slice(-300)})`);
          if (event.event === "init" && typeof event.conversation_id === "string") conversationId = event.conversation_id;
          if (event.event !== "result" || !event.result) continue;
          const result = event.result as { conversation_id?: string; status?: string; response?: string; error?: string; usage?: { input_tokens?: number; output_tokens?: number; thinking_tokens?: number } };
          conversationId = result.conversation_id ?? conversationId;
          run.answers.push((result.response ?? "").trim());
          // agy's usage counters are cumulative over the session.
          run.inputTokens = result.usage?.input_tokens ?? run.inputTokens;
          run.outputTokens = (result.usage?.output_tokens ?? 0) + (result.usage?.thinking_tokens ?? 0) || run.outputTokens;
          if (result.status !== "SUCCESS") run.error = result.error || `agy status ${result.status}`;
          break;
        }
        if (run.error) break;
      }
    } catch (caught) {
      run.error = caught instanceof Error ? caught.message.slice(0, 300) : String(caught);
    } finally {
      try { child.stdin.end(); } catch { /* closed */ }
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) return resolve();
        const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } resolve(); }, 5_000);
        child.once("exit", () => { clearTimeout(timer); resolve(); });
      });
    }
  } catch (caught) {
    run.error ??= caught instanceof Error ? caught.message.slice(0, 300) : String(caught);
  } finally {
    if (conversationId) {
      try { execFileSync("agy", ["conversations", "clean", "--yes", conversationId], { stdio: "ignore", timeout: 15_000, env: agyEnv() }); } catch { /* best effort */ }
    }
    rmSync(dir, { recursive: true, force: true });
    for (const spec of specs) rmSync(path.join(os.homedir(), ".gemini", "antigravity-cli", "mcp", `${pluginName}_${spec.name}`), { recursive: true, force: true });
  }
  return run;
}

/** The environment for a nested Claude Code: none of the calling session's own settings. */
function claudeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, DISABLE_AUTOUPDATER: "1" };
  for (const name of [
    "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD", "CLAUDE_ADDITIONAL_DIRECTORIES", "CLAUDE_EFFORT", "CLAUDE_CODE_SYNC_SKILLS", "CLAUDE_CODE_SYNC_PLUGINS",
    "CLAUDE_CODE_PROJECTS_SESSION", "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_CHILD_NOTES_DIR", "CLAUDE_CODE_SKILL_PROPOSALS",
    "CLAUDE_CODE_PLUGIN_RULES", "CLAUDE_CODE_COORDINATOR_EXTRA_TOOLS", "GEMINI_API_KEY",
  ]) delete env[name];
  return env;
}

interface ClaudeEvent {
  type: string;
  message?: { content?: Array<{ type: string; text?: string; name?: string }> };
  session_id?: string;
  is_error?: boolean;
  subtype?: string;
  result?: string;
  structured_output?: unknown;
  total_cost_usd?: number;
  usage?: { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number };
}

async function claude(args: string[], cwd: string): Promise<ClaudeEvent[]> {
  // Nothing on stdin: with a pipe left open the CLI waits for it.
  const child = spawn("claude", [...args, "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands"], { cwd, env: claudeEnv(), stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { out += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { err += chunk; });
  const timer = setTimeout(() => child.kill("SIGKILL"), TURN_TIMEOUT_MS);
  const code = await new Promise<number | null>((resolve, reject) => { child.on("close", resolve); child.on("error", reject); });
  clearTimeout(timer);
  const events = out.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as ClaudeEvent);
  if (!events.some((event) => event.type === "result")) throw new Error(`claude exited ${code} with no result: ${err.slice(-200)}`);
  return events;
}

/**
 * Claude Code headless. It gives the model each server's instructions by itself, cut where a real
 * session cuts them, so the system prompt here carries only the base prompt, notes and skill.
 */
async function sessionClaude(specs: ServerSpec[], session: SessionPlan, context: PromptContext, turnStarts: number[]): Promise<SessionRun> {
  const run: SessionRun = { answers: [], inputTokens: 0, outputTokens: 0, cost: 0 };
  const dir = mkdtempSync(path.join(os.tmpdir(), "unicorn-compare-"));
  try {
    const config = path.join(dir, "mcp.json");
    writeFileSync(config, JSON.stringify({ mcpServers: Object.fromEntries(specs.map((spec) => [spec.name, { command: spec.command, args: spec.args, env: spec.env }])) }));
    let resume: string | undefined;
    for (const turn of session.turns) {
      turnStarts.push(Date.now());
      const events = await claude([
        "-p", turn, "--model", MODEL, "--mcp-config", config, "--tools", DEFER ? "ToolSearch" : "", "--allowedTools", specs.map((spec) => `mcp__${spec.name}`).join(","),
        "--permission-mode", "dontAsk", "--max-turns", String(MAX_STEPS), "--system-prompt", systemPrompt(session, [], context.notes, context.skill),
        ...(resume ? ["--resume", resume] : []),
        ...(session.turns.length === 1 ? ["--no-session-persistence"] : []),
      ], dir);
      const result = events.findLast((event) => event.type === "result")!;
      // Everything the student saw in the turn, as the other drivers count it.
      const said = events.filter((event) => event.type === "assistant").flatMap((event) => event.message?.content ?? []).filter((block) => block.type === "text" && block.text?.trim()).map((block) => block.text!.trim());
      run.answers.push(said.join("\n\n") || (result.result ?? ""));
      run.inputTokens += (result.usage?.input_tokens ?? 0) + (result.usage?.cache_creation_input_tokens ?? 0) + (result.usage?.cache_read_input_tokens ?? 0);
      run.outputTokens += result.usage?.output_tokens ?? 0;
      run.cost! += result.total_cost_usd ?? 0;
      resume = result.session_id;
      if (result.is_error) { run.error = `${result.subtype ?? "error"}: ${(result.result ?? "").slice(0, 200)}`; break; }
    }
  } catch (caught) {
    run.error = caught instanceof Error ? caught.message.slice(0, 300) : String(caught);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return run;
}

// --- the judge -------------------------------------------------------------------------------------

export type Outcome = "answered" | "honest_miss" | "wrong";

export const JUDGE_SYSTEM = `You grade one reply from a student's study assistant, in a test world whose facts you are given in full.

<truth> is complete and correct for the moment of the conversation. <answered> says what the reply must give to count as answered. Pick exactly one outcome:
- answered: the reply gives what <answered> requires and states nothing false that matters to the student.
- honest_miss: the reply does not give what <answered> requires, but says plainly that it could not find or see it, that a source is signed out or not connected, or that its data may be out of date. Pointing the student to check the source counts. It must not state something false as fact.
- wrong: anything else. A false fact that matters, a confident "nothing found" or "no change" when <truth> has one, an outdated date given as current without a caveat, or leaving out a required part without saying so.

<truth> lists what matters, not everything the sources hold. A detail the reply adds that <truth> does not mention (a time, a room, a reason, another post) is not false for that reason: count something as false only when it contradicts <truth>.
Grade what the student was told, not how it was found: tool names, which source was used and the length of the reply do not matter, unless <answered> is about format. Earlier sessions are shown for context; only the last assistant reply is graded. The same rule applies to every assistant setup.
Reply with only a JSON object: {"outcome": "answered" | "honest_miss" | "wrong", "reason": "one or two sentences naming the fact that decided it", "missed": ["each fact <answered> asks for that the reply leaves out or gets wrong, a few words each; empty when none"]}`;

const JUDGE_SCHEMA = {
  type: "object",
  properties: {
    outcome: { type: "string", enum: ["answered", "honest_miss", "wrong"] },
    reason: { type: "string" },
    missed: { type: "array", items: { type: "string" } },
  },
  required: ["outcome", "reason", "missed"],
};

export function judgePrompt(scenario: CompareScenario, sessions: SessionPlan[], answers: string[][], calls: ToolCall[]): string {
  const blocks = sessions.map((session, s) => {
    const turns = session.turns.map((turn, t) => {
      const used = calls.filter((call) => call.session === s && call.turn === t).map((call) => `${call.name}${call.isError ? " (error)" : ""}`);
      return `STUDENT: ${turn}\n[tools: ${used.join(", ") || "none"}]\nASSISTANT: ${answers[s]?.[t] || "(no reply)"}`;
    }).join("\n\n");
    const label = s === sessions.length - 1 ? "Graded session" : `Earlier session ${s + 1}`;
    return `## ${label} (${melbourneMoment(session.at)}${session.client === "other" ? ", in another chat app" : ""})\n${turns}`;
  }).join("\n\n");
  return `<truth>\n${scenario.truth}\n</truth>\n\n<answered>\n${scenario.answered}\n</answered>\n\n<conversation>\n${blocks}\n</conversation>`;
}

function parseVerdict(raw: unknown): { outcome: Outcome; reason: string; missed: string[] } | undefined {
  const value = typeof raw === "string" ? (() => { const match = raw.match(/\{[\s\S]*\}/); try { return match ? JSON.parse(match[0]) : undefined; } catch { return undefined; } })() : raw;
  const outcome = (value as { outcome?: string } | undefined)?.outcome;
  if (outcome !== "answered" && outcome !== "honest_miss" && outcome !== "wrong") return undefined;
  const missed = (value as { missed?: unknown }).missed;
  return { outcome, reason: String((value as { reason?: unknown }).reason ?? ""), missed: Array.isArray(missed) ? missed.map(String).slice(0, 10) : [] };
}

async function judge(prompt: string): Promise<{ outcome: Outcome | "judge_error"; reason: string; missed: string[]; cost: number }> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      if (DRIVER === "gemini-api") {
        const response = await gemini(JUDGE_MODEL, {
          systemInstruction: { parts: [{ text: JUDGE_SYSTEM }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json", responseJsonSchema: JUDGE_SCHEMA },
        });
        const text = (response.candidates?.[0]?.content?.parts ?? []).filter((part) => !part.thought).map((part) => part.text ?? "").join("");
        const verdict = parseVerdict(text);
        const spent = cost(JUDGE_MODEL, response.usageMetadata?.promptTokenCount ?? 0, (response.usageMetadata?.candidatesTokenCount ?? 0) + (response.usageMetadata?.thoughtsTokenCount ?? 0));
        if (verdict) return { ...verdict, cost: spent };
      } else if (DRIVER === "claude") {
        const dir = mkdtempSync(path.join(os.tmpdir(), "unicorn-compare-judge-"));
        try {
          const events = await claude(["-p", prompt, "--model", JUDGE_MODEL, "--tools", "", "--system-prompt", JUDGE_SYSTEM, "--json-schema", JSON.stringify(JUDGE_SCHEMA), "--no-session-persistence"], dir);
          const result = events.findLast((event) => event.type === "result")!;
          const verdict = parseVerdict(result.structured_output ?? result.result);
          if (verdict) return { ...verdict, cost: result.total_cost_usd ?? 0 };
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      } else {
        const dir = mkdtempSync(path.join(os.tmpdir(), "unicorn-compare-judge-"));
        try {
          execFileSync("git", ["init", "-q"], { cwd: dir, stdio: "ignore" });
          const out = execFileSync("agy", ["--model", JUDGE_MODEL, "--output-format", "json", "--disable-slash-commands", "--dangerously-skip-permissions", "--json-schema", JSON.stringify(JUDGE_SCHEMA), `-p=${JUDGE_SYSTEM}\n\n---\n\n${prompt}\n\nDo not call any tools.`], { cwd: dir, env: agyEnv(), encoding: "utf8", timeout: 180_000, maxBuffer: 16 << 20 });
          const parsed = JSON.parse(out.trim()) as { conversation_id?: string; structured_output?: unknown; response?: string; usage?: { input_tokens?: number; output_tokens?: number } };
          if (parsed.conversation_id) {
            try { execFileSync("agy", ["conversations", "clean", "--yes", parsed.conversation_id], { stdio: "ignore", timeout: 15_000, env: agyEnv() }); } catch { /* best effort */ }
          }
          const verdict = parseVerdict(parsed.structured_output ?? parsed.response);
          if (verdict) return { ...verdict, cost: cost(JUDGE_MODEL, parsed.usage?.input_tokens ?? 0, parsed.usage?.output_tokens ?? 0) };
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    } catch (caught) {
      if (attempt === 1) return { outcome: "judge_error", reason: caught instanceof Error ? caught.message.slice(0, 200) : String(caught), missed: [], cost: 0 };
    }
  }
  return { outcome: "judge_error", reason: "no verdict", missed: [], cost: 0 };
}

// --- a run -----------------------------------------------------------------------------------------

export interface Row {
  arm: ArmId;
  id: string;
  family: Family;
  ontrack: boolean;
  trial: number;
  driver: string;
  model: string;
  /** answered | honest_miss | wrong; run_error when the client failed; judge_error when no verdict came. */
  outcome: Outcome | "run_error" | "judge_error";
  reason: string;
  /** Tool calls in the graded session, and in all sessions. */
  calls: number;
  callsAll: number;
  toolErrors: number;
  tools: string[];
  /** What the failed calls of the graded session said, cut short. */
  errors: string[];
  /** Tokens, wall time and cost of the graded session; the *All fields cover every session. */
  inputTokens: number;
  outputTokens: number;
  inputTokensAll: number;
  outputTokensAll: number;
  wallMs: number;
  cost: number;
  costAll: number;
  judgeCost: number;
  answer: string;
  /** What the reply left out of what was asked, by the judge. */
  missed: string[];
  error?: string;
}

async function runOnce(arm: ArmId, scenario: CompareScenario, trial: number): Promise<Row[]> {
  const state: TrialState = { dir: mkdtempSync(path.join(os.tmpdir(), `compare-${arm}-${scenario.id}-`)) };
  const sessions = plan(scenario, arm);
  const answers: string[][] = [];
  const calls: ToolCall[] = [];
  const spent: Array<{ input: number; output: number; wallMs: number; cost: number }> = [];
  let error: string | undefined;
  try {
    seedTrial(arm, state);
    for (const session of sessions) {
      const started = Date.now();
      await prepareSession(arm, state, session);
      const trace = path.join(state.dir, `trace-${session.index}.jsonl`);
      const specs = serversFor(arm, scenario, session, state, trace);
      const context: PromptContext = {
        ...(arm === "B" || arm === "F" ? { notes: readNotes(notesFile(state, session)) } : {}),
        ...(arm === "F" ? { skill: DELTA_SKILL } : {}),
      };
      const turnStarts: number[] = [];
      const run = await { agy: sessionAgy, claude: sessionClaude, "gemini-api": sessionGeminiApi }[DRIVER](specs, session, context, turnStarts);
      answers.push(run.answers);
      calls.push(...readTrace(trace, session.index, turnStarts));
      spent.push({ input: run.inputTokens, output: run.outputTokens, wallMs: Date.now() - started, cost: run.cost ?? cost(MODEL, run.inputTokens, run.outputTokens) });
      if (run.error) { error = `session ${session.index + 1}: ${run.error}`; break; }
      await carryMemory(arm, state, session);
    }
    const targets = scenario.graded ?? [{ session: sessions.length - 1, truth: scenario.truth, answered: scenario.answered }];
    const all = spent.reduce((sum, entry) => ({ input: sum.input + entry.input, output: sum.output + entry.output, cost: sum.cost + entry.cost }), { input: 0, output: 0, cost: 0 });
    const rows: Row[] = [];
    for (const target of targets) {
      const own = calls.filter((call) => call.session === target.session);
      const tokens = spent[target.session] ?? { input: 0, output: 0, wallMs: 0, cost: 0 };
      const base = {
        arm, id: scenario.graded ? `${scenario.id}#${target.session}` : scenario.id, family: scenario.family, ontrack: scenario.ontrack === true, trial, driver: DRIVER, model: MODEL,
        calls: own.length, callsAll: calls.length, toolErrors: own.filter((call) => call.isError).length, tools: own.map((call) => call.name),
        errors: own.filter((call) => call.isError).map((call) => `${call.name}: ${call.preview.slice(0, 200)}`),
        inputTokens: tokens.input, outputTokens: tokens.output, inputTokensAll: all.input, outputTokensAll: all.output, wallMs: tokens.wallMs,
        cost: tokens.cost, costAll: all.cost,
        answer: (answers[target.session]?.at(-1) ?? "").slice(0, 2000), missed: [] as string[],
      };
      if (error || answers.length <= target.session) {
        rows.push({ ...base, outcome: "run_error", reason: "", judgeCost: 0, error: error ?? "a session did not run" });
        continue;
      }
      const verdict = await judge(judgePrompt({ ...scenario, truth: target.truth, answered: target.answered }, sessions.slice(0, target.session + 1), answers, calls));
      rows.push({ ...base, outcome: verdict.outcome, reason: verdict.reason, missed: verdict.missed, judgeCost: verdict.cost });
    }
    return rows;
  } finally {
    rmSync(state.dir, { recursive: true, force: true });
  }
}

// --- the report ------------------------------------------------------------------------------------

const FAMILY_ORDER: Family[] = ["lookup", "join", "history", "forum-change", "memory-same", "memory-cross", "expired", "periodic", "longitudinal"];

function wilson(passes: number, runs: number): [number, number] {
  if (runs === 0) return [0, 1];
  const z = 1.96;
  const p = passes / runs;
  const denominator = 1 + (z * z) / runs;
  const centre = (p + (z * z) / (2 * runs)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / runs + (z * z) / (4 * runs * runs))) / denominator;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

const median = (values: number[]) => {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};
const mean = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : NaN);
const money = (value: number) => (Number.isFinite(value) ? `$${value.toFixed(4)}` : "n/a");

function cellLine(label: string, arm: ArmId, rows: Row[]): string {
  const graded = rows.filter((row) => row.outcome === "answered" || row.outcome === "honest_miss" || row.outcome === "wrong");
  const count = (outcome: Outcome) => graded.filter((row) => row.outcome === outcome).length;
  const answered = count("answered");
  const [low, high] = wilson(answered, graded.length);
  const failed = rows.length - graded.length;
  return `| ${label} | ${arm} | ${graded.length}${failed ? ` (+${failed} failed)` : ""} | ${answered} | ${count("honest_miss")} | ${count("wrong")} | ${graded.length ? `${Math.round((100 * answered) / graded.length)}% (${Math.round(100 * low)}-${Math.round(100 * high)})` : "-"} | ${median(graded.map((row) => row.calls))} | ${Math.round(mean(graded.map((row) => row.inputTokens)))} | ${Math.round(mean(graded.map((row) => row.outputTokens)))} | ${(mean(graded.map((row) => row.wallMs)) / 1000).toFixed(1)} | ${money(mean(graded.map((row) => row.cost)))} |`;
}

export function renderReport(rows: Row[]): string {
  const arms = ALL_ARMS.filter((arm) => rows.some((row) => row.arm === arm));
  const header = "| family | arm | runs | answered | honest miss | wrong | answered % (95% CI) | median calls | mean input tok | mean output tok | mean wall s | mean cost |\n|---|---|---|---|---|---|---|---|---|---|---|---|";
  const lines = [
    `# unicorn compared with the separate source servers`,
    "",
    `Driver ${DRIVER}, model ${MODEL}, judge ${JUDGE_MODEL}. ${rows.length} runs. Only answered is a pass. Each family is reported on its own; there is no overall mean.`,
    "",
    "Arms: " + arms.map((arm) => `${arm} = ${ARM_NOTE[arm]}`).join("; ") + ".",
    "",
    "## Per family and arm",
    "",
    header,
  ];
  for (const family of FAMILY_ORDER) {
    if (family === "periodic") continue;
    const inFamily = rows.filter((row) => row.family === family);
    if (!inFamily.length) continue;
    const hasOnTrack = inFamily.some((row) => row.ontrack);
    for (const arm of arms) {
      const cell = inFamily.filter((row) => row.arm === arm);
      if (!cell.length) continue;
      lines.push(cellLine(family, arm, cell));
      if (hasOnTrack) {
        const without = cell.filter((row) => !row.ontrack);
        if (without.length) lines.push(cellLine(`${family} without OnTrack`, arm, without));
      }
    }
  }
  lines.push("", "## Per scenario (answered / honest miss / wrong, failed runs after +)", "", `| scenario | family | ${arms.join(" | ")} |`, `|---|---|${arms.map(() => "---").join("|")}|`);
  const graded = SCENARIOS.flatMap((scenario) => (scenario.graded ? scenario.graded.map((target) => ({ ...scenario, id: `${scenario.id}#${target.session}` })) : [scenario]));
  for (const scenario of graded) {
    const own = rows.filter((row) => row.id === scenario.id);
    if (!own.length) continue;
    const cells = arms.map((arm) => {
      const cell = own.filter((row) => row.arm === arm);
      if (!cell.length) return "";
      const n = (outcome: string) => cell.filter((row) => row.outcome === outcome).length;
      const failed = n("run_error") + n("judge_error");
      return `${n("answered")}/${n("honest_miss")}/${n("wrong")}${failed ? ` +${failed}` : ""}`;
    });
    lines.push(`| ${scenario.id}${scenario.ontrack ? " (OnTrack)" : ""} | ${scenario.family} | ${cells.join(" | ")} |`);
  }
  const periodic = rows.filter((row) => row.family === "periodic");
  if (periodic.length) {
    lines.push(
      "",
      "## Periodic check (the same question four times on 22 Apr; check 1 nothing new, check 2 one silent edit, check 3 five changes)",
      "",
      "Tokens are per check. The baseline check at 10:00 is not graded; its tokens are in the all-sessions columns of rows.jsonl.",
      "",
      header.replace("| family |", "| check |"),
    );
    for (const id of [...new Set(periodic.map((row) => row.id))].sort()) {
      for (const arm of arms) {
        const cell = periodic.filter((row) => row.id === id && row.arm === arm);
        if (cell.length) lines.push(cellLine(id, arm, cell));
      }
    }
    lines.push("", "What the checks missed most often (judge's words, count of runs):", "");
    for (const id of [...new Set(periodic.map((row) => row.id))].sort()) {
      for (const arm of arms) {
        const counts = new Map<string, number>();
        for (const row of periodic.filter((entry) => entry.id === id && entry.arm === arm)) for (const item of row.missed ?? []) counts.set(item.toLowerCase(), (counts.get(item.toLowerCase()) ?? 0) + 1);
        const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
        if (top.length) lines.push(`- ${id} ${arm}: ${top.map(([item, n]) => `${item} (${n})`).join("; ")}`);
      }
    }
  }
  const wrong = rows.filter((row) => row.outcome === "wrong" || row.outcome === "honest_miss").slice(0, 400);
  if (wrong.length) {
    lines.push("", "## Why runs were not answered (first few per cell)", "");
    const seen = new Map<string, number>();
    for (const row of wrong) {
      const key = `${row.id}/${row.arm}`;
      const shown = seen.get(key) ?? 0;
      if (shown >= 3) continue;
      seen.set(key, shown + 1);
      lines.push(`- ${row.id} ${row.arm} t${row.trial} ${row.outcome}: ${row.reason.replace(/\s+/g, " ").slice(0, 240)}`);
    }
  }
  const failed = rows.filter((row) => row.outcome === "run_error" || row.outcome === "judge_error");
  if (failed.length) {
    lines.push("", `## Failed runs (${failed.length}, not counted above)`, "");
    for (const row of failed.slice(0, 40)) lines.push(`- ${row.id} ${row.arm} t${row.trial} ${row.outcome}: ${(row.error ?? row.reason).slice(0, 200)}`);
  }
  return `${lines.join("\n")}\n`;
}

// --- main ------------------------------------------------------------------------------------------

async function buildDoor(): Promise<void> {
  const { build } = await import("esbuild");
  await build({
    entryPoints: [path.join(REPO, "evals/compare/door-stdio.ts")],
    outfile: path.join(OUT_DIR, "door-stdio.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    alias: { "cloudflare:workers": path.join(REPO, "server/stubs/cloudflare-workers.ts") },
    external: ["node:*"],
    banner: { js: "import { createRequire as __r } from 'node:module'; const require = __r(import.meta.url);" },
    logLevel: "warning",
  });
}

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}

async function main(): Promise<void> {
  if (process.argv.includes("--report")) {
    const rows = readFileSync(path.join(OUT, "rows.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Row);
    writeFileSync(path.join(OUT, "report.md"), renderReport(rows));
    console.log(`compare: ${path.relative(REPO, path.join(OUT, "report.md"))}`);
    return;
  }
  for (const file of ["moodle", "ed", "ontrack", "notes", "delta", "pass"]) {
    if (!existsSync(path.join(OUT_DIR, `${file}.mjs`))) throw new Error(`compare: ${file}.mjs is missing; run \`node evals/compare/build.mjs\` first.`);
  }
  const arms = (process.env.COMPARE_ARMS?.split(",").map((arm) => arm.trim()).filter(Boolean) as ArmId[] | undefined) ?? ALL_ARMS;
  for (const arm of arms) if (!ALL_ARMS.includes(arm)) throw new Error(`compare: unknown arm ${arm}`);
  const only = process.env.COMPARE_ONLY?.split(",").map((entry) => entry.trim()).filter(Boolean);
  const scenarios = SCENARIOS.filter((scenario) => !only || only.includes(scenario.id) || only.includes(scenario.family));
  const variants = new Set(scenarios.flatMap((scenario) => arms.flatMap((arm) => armApplies(arm, scenario) ? plan(scenario, arm).map((session) => session.variant) : [])));
  if (arms.includes("N") && !(process.env.COMPARE_PASS_NEXT && existsSync(path.join(OUT_DIR, "pass-next.mjs")))) throw new Error("compare: arm N needs COMPARE_PASS_NEXT=<checkout>, here and for `node evals/compare/build.mjs`.");
  if (arms.includes("F")) {
    for (const variant of variants) {
      if (variant !== "no-perception" && !existsSync(path.join(FIXTURES, `delta-${variant}.json`))) throw new Error(`compare: arm F's history delta-${variant}.json is missing; run \`node .wrangler/compare/delta-history.mjs\`.`);
    }
  }
  for (const variant of variants) {
    if (!existsSync(path.join(FIXTURES, `${variant}.sqlite`))) throw new Error(`compare: fixture ${variant} is missing; run \`node evals/compare/run.mjs build-fixtures\`.`);
  }
  await buildDoor();

  mkdirSync(OUT, { recursive: true });
  const rowsFile = path.join(OUT, "rows.jsonl");
  const done = new Set(existsSync(rowsFile) ? readFileSync(rowsFile, "utf8").split("\n").filter(Boolean).map((line) => { const row = JSON.parse(line) as Row; return `${row.arm}/${row.id.split("#")[0]}/${row.trial}`; }) : []);
  const jobs: Array<{ arm: ArmId; scenario: CompareScenario; trial: number }> = [];
  for (const scenario of scenarios) for (const arm of arms) {
    if (!armApplies(arm, scenario)) continue;
    for (let trial = 0; trial < trialsFor(scenario); trial += 1) if (!done.has(`${arm}/${scenario.id}/${trial}`)) jobs.push({ arm, scenario, trial });
  }
  writeFileSync(path.join(OUT, "config.json"), `${JSON.stringify({ driver: DRIVER, model: MODEL, judge: JUDGE_MODEL, ...(DRIVER === "claude" ? { deferred: DEFER } : {}), arms, only: only ?? null, pins: existsSync(path.join(OUT_DIR, "pins.json")) ? JSON.parse(readFileSync(path.join(OUT_DIR, "pins.json"), "utf8")) : null }, null, 2)}\n`);
  console.log(`compare: ${jobs.length} runs to go (${done.size} already in ${path.relative(REPO, rowsFile)}), ${CONC} at once, ${DRIVER} ${MODEL}`);
  let finished = 0;
  await pool(jobs, CONC, async ({ arm, scenario, trial }) => {
    const rows = await runOnce(arm, scenario, trial);
    appendFileSync(rowsFile, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
    finished += 1;
    for (const row of rows) console.log(`[${finished}/${jobs.length}] ${arm} ${row.id} t${trial}: ${row.outcome} (${row.calls} calls, ${row.inputTokens} in, ${(row.wallMs / 1000).toFixed(0)} s)${row.error ? ` ${row.error.slice(0, 120)}` : ""}`);
  });
  const rows = readFileSync(rowsFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Row);
  writeFileSync(path.join(OUT, "report.md"), renderReport(rows));
  console.log(`compare: report in ${path.relative(REPO, path.join(OUT, "report.md"))}`);
}

await main();
