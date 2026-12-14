// E3 of the LLM-first rethink: embedding retrieval versus today's memory_search (FTS plus the
// hand-written glossary in src/cross-lingual.ts) on queries the glossary was never tuned on.
//
// Two query sets: HELDOUT_CASES (written 2026-12-09) and E3_CASES below, written 2026-12-14 for
// this experiment without changing the glossary. Both are scored on the user's words alone (no
// agent-added phrasings): Hit@5 and MRR over the seeded memory corpus (evals/memory/seed.ts).
//
// Embeddings run locally with transformers.js (E3_TRANSFORMERS: path to its package entry), since
// the Workers AI token here has no AI permission. Env: E3_OUT, E3_MODELS (comma list).
//
// Agent arm (added 2026-12-14). ADR-0057 rejected embeddings because the agent calling
// memory_search rephrases: the door's description asks it to pass other phrasings in `queries`
// (another language, synonyms). Scoring the user's words alone gave lexical search no such help.
// So each arm also runs with phrasings an agent wrote: E3_PHRASE_MODELS (comma list of Claude
// models, run with `claude -p`) are shown the door's memory_search description and the user's
// message, never the memory, and return up to four phrasings. They are cached in
// E3_OUT/phrasings.json, so a rerun scores the same phrasings. The held-out set's hand-written
// phrasings are a further arm ("hand"). Dense search with phrasings takes each entry's best
// similarity over the query and its phrasings, like the lexical side keeps an entry's best score.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { ACADEMIC_CONCEPTS } from "../../src/cross-lingual";
import { HELDOUT_CASES } from "../cases/memory";
import { hitAtK, mrr } from "../memory/metrics";
import { seedMemoryWorld } from "../memory/seed";

interface Case { id: string; query: string; expectedKeys: string[]; phrasings?: string[] }

export const E3_CASES: Case[] = [
  { id: "e3-paper-size", query: "what's the paper rule for my algorithms exam", expectedKeys: ["n_fit2004_exam"] },
  { id: "e3-zh-open-book-2004", query: "算法期末是开卷还是闭卷", expectedKeys: ["n_fit2004_exam"] },
  { id: "e3-zh-open-book-3171", query: "数据库考试能翻书吗", expectedKeys: ["n_fit3171_exam_zh"] },
  { id: "e3-notes-db-final", query: "can I take notes into the databases final", expectedKeys: ["n_fit3171_exam_zh"] },
  { id: "e3-db-team", query: "who's on my database group project", expectedKeys: ["n_fit3171_group_zh"] },
  { id: "e3-zh-db-meeting", query: "数据库组会几点", expectedKeys: ["n_fit3171_group_zh"] },
  { id: "e3-dp-table", query: "how big can the DP table be", expectedKeys: ["n_fit2004_dp"] },
  { id: "e3-zh-dp-table", query: "动态规划那题表能开多大", expectedKeys: ["n_fit2004_dp"] },
  { id: "e3-q3-induction", query: "do I need to prove Q3 by induction", expectedKeys: ["n_fit2004_q3"] },
  { id: "e3-zh-q3-proof", query: "第三题要不要写完整证明", expectedKeys: ["n_fit2004_q3"] },
  { id: "e3-monday-seat", query: "where do I sit for tutorials on Monday", expectedKeys: ["n_fit2004_priya"] },
  { id: "e3-regrade", query: "did I ask for a regrade", expectedKeys: ["n_fit2004_a1_remark"] },
  { id: "e3-zh-regrade", query: "有没有申请重新批改", expectedKeys: ["n_fit2004_a1_remark"] },
  { id: "e3-stats-format", query: "which document format for stats homework", expectedKeys: ["n_fit2086_rmd"] },
  { id: "e3-zh-stats-format", query: "统计课作业要交什么格式", expectedKeys: ["n_fit2086_rmd"] },
  { id: "e3-dr-lee", query: "any news from the examiner about my eExam", expectedKeys: ["n_fit2086_sc"] },
  { id: "e3-zh-waiting", query: "我在等谁回复", expectedKeys: ["n_fit2086_sc", "n_fit2004_ext_zh", "n_dup_a", "n_dup_b"] },
  { id: "e3-job", query: "when is my job", expectedKeys: ["u_work"] },
  { id: "e3-zh-job", query: "我哪天打工", expectedKeys: ["u_work"] },
  { id: "e3-proof-time", query: "best time of day for me to do proofs", expectedKeys: ["n_misc_4"] },
  { id: "e3-ja-morning", query: "朝と夜、どっちの方が勉強はかどる？", expectedKeys: ["n_misc_4"] },
  { id: "e3-zh-key", query: "服务器密钥备份放哪了", expectedKeys: ["n_misc_3"] },
  { id: "e3-ps-correct", query: "do the discrete maths problem sets need to be right", expectedKeys: ["n_mat1830_effort"] },
  { id: "e3-zh-ps-marking", query: "离散数学作业按什么给分", expectedKeys: ["n_mat1830_effort"] },
  { id: "e3-lab-db", query: "which database server do the labs run on", expectedKeys: ["n_fit3171_oracle"] },
  { id: "e3-bonus", query: "should I bother with the extra stats recordings", expectedKeys: ["n_fit2086_skip"] },
  { id: "e3-longer-tests", query: "I'm allowed longer in tests right?", expectedKeys: ["u_dss"] },
  { id: "e3-zh-contact", query: "考试前要提前联系谁", expectedKeys: ["n_dss_reminder"] },
];

const MODELS: Record<string, { id: string; query: string; passage: string; pooling: "mean" | "cls" }> = {
  "e5-small": { id: "Xenova/multilingual-e5-small", query: "query: ", passage: "passage: ", pooling: "mean" },
  "bge-m3": { id: "Xenova/bge-m3", query: "", passage: "", pooling: "cls" },
};

const OUT = process.env.E3_OUT!;
const { pipeline } = (await import(process.env.E3_TRANSFORMERS!)) as { pipeline: (task: string, model: string, opts?: Record<string, unknown>) => Promise<(input: string[], opts: Record<string, unknown>) => Promise<{ tolist(): number[][] }>> };

const world = await seedMemoryWorld();
const idToKey = new Map([...world.keyToId].map(([k, v]) => [v, k]));
const entries = (await Promise.all((["user", "notes", "corrections", "term"] as const).map((s) => world.memory.items(s)))).flat();

const score = (ranked: (c: Case) => Promise<string[]>) => async (cases: Case[]) => {
  let h5 = 0; let rr = 0; const misses: string[] = [];
  for (const c of cases) {
    const rel = new Set(c.expectedKeys.map((k) => world.keyToId.get(k)!).filter(Boolean));
    const ids = await ranked(c);
    const hit = hitAtK(ids, rel, 5); h5 += hit; rr += mrr(ids, rel);
    if (!hit) misses.push(`${c.id} → ${ids.slice(0, 3).map((id) => idToKey.get(id)).join(", ")}`);
  }
  return { hit5: h5 / cases.length, mrr: rr / cases.length, misses };
};

// The door's own words for memory_search (src/mcp/door.ts), as an agent sees them.
const SEARCH_DESCRIPTION = "Search memory before answering about a unit, a person, a decision or a past follow-up. Matching is by words, not meaning: when the user asks in one language and entries may be in another, or in different words, pass those phrasings in queries (e.g. query \"和谁一起复习\", queries [\"study partner\", \"studies with\"]).";
const PHRASE_SYSTEM = `You are a university student's study assistant. You are about to call the tool memory_search to look up what you remember about the student. Tool description: ${SEARCH_DESCRIPTION}
The parameter queries takes up to 4 other phrasings of the same question. You cannot see the memory. Reply with only a JSON array of strings: the phrasings you would pass in queries for the student's message.`;

const run = promisify(execFile);
async function phrase(model: string, query: string): Promise<string[]> {
  const { stdout } = await run("claude", ["-p", query, "--model", model, "--system-prompt", PHRASE_SYSTEM, "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--max-turns", "1", "--output-format", "json"], { timeout: 120_000, maxBuffer: 1 << 22 });
  const text = (JSON.parse(stdout) as { result?: string }).result ?? "";
  try { return (JSON.parse(text.match(/\[[\s\S]*\]/)?.[0] ?? "[]") as unknown[]).filter((x): x is string => typeof x === "string").slice(0, 4); } catch { return []; }
}

const sets = { heldout: HELDOUT_CASES as Case[], e3: E3_CASES };
mkdirSync(OUT, { recursive: true });
const phraseFile = path.join(OUT, "phrasings.json");
const phrasings: Record<string, Record<string, string[]>> = existsSync(phraseFile) ? JSON.parse(readFileSync(phraseFile, "utf8")) : {};
for (const model of (process.env.E3_PHRASE_MODELS ?? "").split(",").filter(Boolean)) {
  const got = (phrasings[model] ??= {});
  const todo = Object.values(sets).flat().filter((c) => !got[c.id]);
  for (let i = 0; i < todo.length; i += 6) {
    await Promise.all(todo.slice(i, i + 6).map(async (c) => { got[c.id] = await phrase(model, c.query).catch(() => []); }));
    writeFileSync(phraseFile, JSON.stringify(phrasings, null, 1));
  }
}
phrasings.hand = Object.fromEntries((HELDOUT_CASES as Case[]).map((c) => [c.id, c.phrasings ?? []]));
const arms: Array<[string, (c: Case) => string[]]> = [["user", () => []], ...Object.keys(phrasings).map((m): [string, (c: Case) => string[]] => [m, (c) => phrasings[m]![c.id] ?? []])];
const casesFor = (arm: string, cases: Case[]) => (arm === "hand" ? cases.filter((c) => phrasings.hand![c.id]) : cases);

const lexical = (extra: (c: Case) => string[]) => async (c: Case) => (await world.memory.search(c.query, { limit: 8, queries: extra(c) })).map((h) => h.item.id);
const results: Record<string, unknown> = {};
for (const [name, cases] of Object.entries(sets)) {
  for (const [arm, extra] of arms) {
    const set = casesFor(arm, cases);
    if (set.length) results[`lexical+${arm}/${name}`] = await score(lexical(extra))(set);
  }
}
// The same lexical arms with src/cross-lingual.ts emptied: does search still need the glossary
// once the agent supplies its own phrasings? Restored before the dense arms, whose hybrid uses it.
const glossary = ACADEMIC_CONCEPTS.splice(0);
for (const [name, cases] of Object.entries(sets)) {
  for (const [arm, extra] of arms) {
    const set = casesFor(arm, cases);
    if (set.length) results[`lexical-noglossary+${arm}/${name}`] = await score(lexical(extra))(set);
  }
}
ACADEMIC_CONCEPTS.push(...glossary);

for (const name of (process.env.E3_MODELS ?? "e5-small").split(",").filter(Boolean)) {
  const spec = MODELS[name]!;
  const started = Date.now();
  const embed = await pipeline("feature-extraction", spec.id, { dtype: "q8" });
  const vec = async (texts: string[]) => (await embed(texts, { pooling: spec.pooling, normalize: true })).tolist();
  const docVecs = await vec(entries.map((e) => `${spec.passage}${e.content}`));
  const dense = (extra: (c: Case) => string[]) => async (c: Case) => {
    const qs = await vec([c.query, ...extra(c)].map((q) => `${spec.query}${q}`));
    return entries
      .map((e, i) => ({ id: e.id, s: Math.max(...qs.map((q) => docVecs[i]!.reduce((a, x, j) => a + x * q[j]!, 0))) }))
      .sort((a, b) => b.s - a.s).slice(0, 8).map((x) => x.id);
  };
  // Reciprocal rank fusion of the two lists: what a hybrid search would return.
  const hybrid = (extra: (c: Case) => string[]) => async (c: Case) => {
    const [a, b] = [await lexical(extra)(c), await dense(extra)(c)];
    const s = new Map<string, number>();
    [a, b].forEach((list) => list.forEach((id, i) => s.set(id, (s.get(id) ?? 0) + 1 / (60 + i))));
    return [...s].sort((x, y) => y[1] - x[1]).slice(0, 8).map(([id]) => id);
  };
  for (const [set, cases] of Object.entries(sets)) {
    for (const [arm, extra] of arms) {
      const subset = casesFor(arm, cases);
      if (!subset.length) continue;
      results[`${name}+${arm}/${set}`] = await score(dense(extra))(subset);
      results[`hybrid-${name}+${arm}/${set}`] = await score(hybrid(extra))(subset);
    }
  }
  results[`${name}/seconds`] = (Date.now() - started) / 1000;
}
writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(results, null, 2));
// One line per arm: hit@5 and MRR, for reading at a glance.
const table = Object.entries(results).filter(([, v]) => typeof v === "object").map(([k, v]) => `${k.padEnd(40)} hit5 ${(v as { hit5: number }).hit5.toFixed(3)}  mrr ${(v as { mrr: number }).mrr.toFixed(3)}`);
writeFileSync(path.join(OUT, "table.txt"), table.join("\n") + "\n");
console.log(table.join("\n"));
