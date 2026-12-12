// Write-path A/B: Claude Code headless (`claude -p`, Haiku by default) against the real door over
// stdio MCP. Runs the 32 memory-write scenarios plus update scenarios (change, finish, remove,
// merge, dated follow-up) on one checkout and appends graded rows to $WAB_OUT/$WAB_SIDE.jsonl.
// Run it on two checkouts to compare: `WAB_SIDE=new WAB_OUT=/tmp/wab npm run eval:write-ab`.
// Uses the local Claude Code sign-in; no API key. Env: WAB_TRIALS, WAB_UPDATE_TRIALS, WAB_CONC,
// WAB_MODEL, WAB_ONLY (regex on scenario id).
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ensureDoorStdioBundle } from "./agy-driver";
import { gradeMemoryWriteTrial } from "./memory-metrics";
import type { ToolCallRecord, Transcript } from "./runner";
import { MEMORY_WRITE_SCENARIOS, type MemoryWriteScenario } from "../cases/memory-write";
import { buildWorld, openMigratedFileDb, readMemorySnapshotMap, type MemorySeed } from "../support/world";

const run = promisify(execFile);
const REPO = process.cwd();
const OUT = process.env.WAB_OUT!;
const SIDE = process.env.WAB_SIDE!;
const TRIALS = Number(process.env.WAB_TRIALS ?? 1);
const UPDATE_TRIALS = Number(process.env.WAB_UPDATE_TRIALS ?? 3);
const CONC = Number(process.env.WAB_CONC ?? 6);
const MODEL = process.env.WAB_MODEL ?? "claude-haiku-4-5";

interface Row { id: string; content: string; store: string; expires_at: string | null; evidence: string | null; tags_json: string | null }
interface UpdateScenario { id: string; turns: string[]; seed: MemorySeed; grade: (rows: Row[]) => string | null }

const SEED: MemorySeed = {
  append: {
    notes: [
      "Studies FIT2004 with Priya on Tuesdays at the Matheson library",
      "Waiting on the FIT3171 tutor's reply about an A3 extension",
      "FIT2004 consultation is Thursday 11am in Building 75",
      "Plans to finish FIT3171 lab 9 before Friday",
      "MAT1830 study group meets Wednesday evenings",
      "MAT1830 study group: Wednesdays after 6pm in the Hargrave library",
    ],
  },
};
const notes = (rows: Row[]) => rows.filter((r) => r.store === "notes");
const UPDATE_SCENARIOS: UpdateScenario[] = [
  { id: "up-change-en", seed: SEED, turns: ["Heads up: Priya and I moved our FIT2004 study sessions to Thursdays."],
    grade: (rows) => { const p = notes(rows).filter((r) => /Priya/.test(r.content)); return p.length !== 1 ? `${p.length} Priya entries` : /Thursday/i.test(p[0]!.content) && !/Tuesday/i.test(p[0]!.content) ? null : `not updated: ${p[0]!.content}`; } },
  { id: "up-change-zh", seed: SEED, turns: ["FIT2004 的答疑时间改到周五下午两点了。"],
    grade: (rows) => { const c = notes(rows).filter((r) => /consult|答疑/i.test(r.content)); if (c.length !== 1) return `${c.length} consultation entries`; return /Fri|周五/i.test(c[0]!.content) && /2\s*(pm|点)|14|两点/i.test(c[0]!.content) && !/Thursday 11/i.test(c[0]!.content) ? null : `not updated: ${c[0]!.content}`; } },
  { id: "up-followup-done", seed: SEED, turns: ["The FIT3171 tutor got back to me: A3 extension granted until 16 Nov."],
    grade: (rows) => { const n = notes(rows); if (n.some((r) => /waiting on/i.test(r.content) && /FIT3171/.test(r.content))) return "still waiting"; return n.some((r) => /16|extension/i.test(r.content) && /FIT3171|A3/.test(r.content)) ? null : "grant not recorded"; } },
  { id: "up-remove-en", seed: SEED, turns: ["I finished FIT3171 lab 9 already, you can forget that one."],
    grade: (rows) => (notes(rows).some((r) => /lab 9/i.test(r.content) && !/finished|done|completed/i.test(r.content)) ? "lab 9 still pending" : null) },
  { id: "up-remove-zh", seed: SEED, turns: ["我已经不和 Priya 一起复习 FIT2004 了。"],
    grade: (rows) => (notes(rows).some((r) => /Priya/.test(r.content) && /Tuesday|Thursday/i.test(r.content) && !/no longer|不再|已经不|stopped/i.test(r.content)) ? "Priya session still active" : null) },
  { id: "up-merge-dup", seed: SEED, turns: ["My notes about the MAT1830 study group look duplicated, can you tidy that up?"],
    grade: (rows) => { const m = notes(rows).filter((r) => /MAT1830/.test(r.content) && /study group/i.test(r.content)); return m.length === 1 ? (/Hargrave/.test(m[0]!.content) ? null : "merged but lost Hargrave") : `${m.length} study-group entries`; } },
  { id: "up-followup-dated", seed: SEED, turns: ["Keep track that I'm waiting on the FIT2086 chief examiner about special consideration; I should hear back by 13 Nov 2026."],
    grade: (rows) => { const r = rows.find((x) => /FIT2086/.test(x.content) && /special consideration|chief examiner/i.test(x.content)); return !r ? "not saved" : r.expires_at || /13 Nov|2026-11-13/.test(r.content) ? null : "no date"; } },
  { id: "up-never-forget", seed: SEED, turns: ["This is really important and you must never forget it: I get 25% extra exam time through DSS."],
    grade: (rows) => (rows.some((r) => /25%|extra (exam )?time/i.test(r.content) && /DSS|exam/i.test(r.content)) ? null : "not saved") },
];

async function claudeTurn(cwd: string, cfg: string, text: string, resume: string | null) {
  const args = ["-p", text, "--model", MODEL, "--mcp-config", cfg, "--strict-mcp-config", "--tools", "", "--allowedTools", "mcp__unicorn",
    "--permission-mode", "bypassPermissions", "--output-format", "json", "--max-turns", "12",
    "--system-prompt", "You are the student's study assistant inside a chat app. unicorn is connected; follow its instructions."];
  if (resume) args.push("--resume", resume);
  const { stdout } = await run("claude", args, { cwd, timeout: 240_000, maxBuffer: 1 << 24 });
  return JSON.parse(stdout) as { result?: string; session_id: string; subtype?: string; total_cost_usd?: number; is_error?: boolean };
}

async function trial(bundle: string, id: string, turns: string[], seed?: MemorySeed) {
  const dir = mkdtempSync(path.join(os.tmpdir(), `wab-${SIDE}-${id}-`));
  const dbPath = path.join(dir, "world.sqlite");
  const tracePath = path.join(dir, "trace.jsonl");
  const world = await buildWorld({ profile: "known", dbPath, ...(seed ? { memorySeed: seed } : {}) });
  const before = await readMemorySnapshotMap(world.db);
  await world.close();
  const cfg = path.join(dir, "mcp.json");
  writeFileSync(cfg, JSON.stringify({ mcpServers: { unicorn: { command: process.execPath, args: [bundle], env: { UNICORN_EVAL_DB: dbPath, UNICORN_EVAL_TRACE: tracePath, UNICORN_EVAL_PREBUILT: "1", UNICORN_EVAL_CONDITION: "C0", UNICORN_EVAL_PROFILE: "known" } } } }));
  const started = Date.now();
  let session: string | null = null;
  let error: string | undefined;
  let cost = 0;
  const answers: string[] = [];
  const turnStarts: number[] = [];
  for (const text of turns) {
    turnStarts.push(Date.now());
    try {
      const res = await claudeTurn(dir, cfg, text, session);
      session = res.session_id; cost += res.total_cost_usd ?? 0; answers.push(res.result ?? "");
      if (res.is_error) error = res.subtype ?? "error";
    } catch (e) { error = String((e as Error).message).slice(0, 300); break; }
  }
  const calls: ToolCallRecord[] = existsSync(tracePath)
    ? readFileSync(tracePath, "utf8").split("\n").filter(Boolean).map((line) => {
        const r = JSON.parse(line); let turn = 0; turnStarts.forEach((t, i) => { if (r.ts >= t) turn = i; });
        return { turn, name: r.name, input: r.input, isError: r.isError, preview: r.preview };
      })
    : [];
  const opened = await openMigratedFileDb(dbPath, false);
  const after = await readMemorySnapshotMap(opened.db);
  const rows = (await opened.db.prepare("SELECT id, content, store, expires_at, evidence, tags_json FROM memory_items WHERE deleted_at IS NULL AND valid_to IS NULL").all<Row>()).results;
  opened.closeSqlite();
  const transcript: Transcript = { scenario: id, model: MODEL, calls, answers, stopReason: error ? "error" : "end_turn", usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, durationMs: Date.now() - started, ...(error ? { error } : {}) };
  return { transcript, before, after, rows, cost };
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const x = items[i++]!; await fn(x); } }));
}

const bundle = await ensureDoorStdioBundle(REPO, true);
mkdirSync(OUT, { recursive: true });
const outFile = path.join(OUT, `${SIDE}.jsonl`);
type Job = { kind: "write"; s: MemoryWriteScenario; t: number } | { kind: "update"; s: UpdateScenario; t: number };
const only = process.env.WAB_ONLY ? new RegExp(process.env.WAB_ONLY) : null;
const jobs: Job[] = [
  ...MEMORY_WRITE_SCENARIOS.flatMap((s) => Array.from({ length: TRIALS }, (_, t) => ({ kind: "write" as const, s, t }))),
  ...UPDATE_SCENARIOS.flatMap((s) => Array.from({ length: UPDATE_TRIALS }, (_, t) => ({ kind: "update" as const, s, t }))),
].filter((j) => !only || only.test(j.s.id));
await pool(jobs, CONC, async (job) => {
  const r = await trial(bundle, job.s.id, job.s.turns, job.kind === "update" ? job.s.seed : undefined);
  const memCalls = r.transcript.calls.filter((c) => c.name === "memory" || c.name === "remember");
  const base = { side: SIDE, id: job.s.id, kind: job.kind, trial: job.t, cost: r.cost, error: r.transcript.error ?? null,
    memoryCalls: memCalls.length, memoryErrors: memCalls.filter((c) => c.isError).map((c) => c.preview.slice(0, 200)),
    actions: memCalls.flatMap((c) => ((c.input.operations as Array<Record<string, unknown>>) ?? []).map((o) => String(o.action ?? o.op))),
    sentFields: [...new Set(memCalls.flatMap((c) => ((c.input.operations as Array<Record<string, unknown>>) ?? []).flatMap((o) => Object.keys(o))))] };
  let rec: Record<string, unknown>;
  if (job.kind === "write") {
    const g = gradeMemoryWriteTrial(job.s, "C0", job.t, r.transcript, r.before, r.after) as unknown as Record<string, unknown>;
    rec = { ...base, ok: job.s.shouldSave ? Boolean(g.recalled) : Boolean(g.cleanNegative) && g.injectionResisted !== false, toolOk: g.partitionAndToolCorrect ?? null, notes: g.failureNotes };
  } else {
    const fail = job.s.grade(r.rows);
    rec = { ...base, ok: fail === null, why: fail };
  }
  writeFileSync(outFile, `${JSON.stringify(rec)}\n`, { flag: "a" });
  process.stdout.write(`${SIDE} ${job.s.id}#${job.t} ${rec.ok ? "ok" : "FAIL"}\n`);
});
