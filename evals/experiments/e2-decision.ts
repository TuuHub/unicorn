// E2, decision-model arm: the same three ingest judgments as e2-perception.ts, asked of a model that
// only answers typed questions (one shared input, many questions, calibrated probabilities, no
// generated text). Two backends with the same request shape:
//   gemini  POST generativelanguage.googleapis.com/v1beta/decisions, model gemini-decision-1, GEMINI_API_KEY
//   jev     POST api.typesafe.ai/v1/systemone, model jev-latest, TYPESAFE_API_KEY
// It reuses the items and reference labels E2 already wrote (e2-items.json, e2-rows.json), so the
// scores compare directly with rules and Haiku. Besides F1 at 0.5 it reports how accuracy moves as
// low-confidence answers abstain, which is the point of calibrated output.
//
// Env: E2D_BACKEND (gemini|jev), E2D_IN (folder with e2-items.json and e2-rows.json), E2D_OUT,
// E2D_CONC (default 4), E2D_DRY=1 prints the first request and stops.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ASSESSMENTS } from "../../src/demo/semester";

const BACKEND = (process.env.E2D_BACKEND ?? "gemini") as "gemini" | "jev";
const IN = process.env.E2D_IN ?? "/mnt/project-files/llm-first-phase0/";
const OUT = process.env.E2D_OUT!;
const CONC = Number(process.env.E2D_CONC ?? 4);
const DRY = process.env.E2D_DRY === "1";

interface Item { id: string; unit: string; text: string }
interface Label { assessment: string; changes_requirement: boolean; instructs_ai: boolean }
interface Row { id: string; ref: Label | null; model: Label | null; rules: Label }

const UNIT_ORDER = ["FIT2004", "FIT2086", "FIT3171", "MAT1830"];
const titlesFor = (unit: string) => ASSESSMENTS.filter((a) => a.unit === UNIT_ORDER.indexOf(unit)).map((a) => a.name);

// Option keys stay plain identifiers; the titles go in the descriptions.
function questions(unit: string) {
  const titles = titlesFor(unit);
  const criteria: Record<string, string> = Object.fromEntries(titles.map((t, i) => [`a${i}`, `The thread is mainly about the assessment "${t}".`]));
  criteria.none = "The thread is about no single assessment: lectures, general admin, social, or the unit as a whole.";
  return {
    assessment: { type: "choice", instructions: `This is a forum thread from the university unit ${unit}. Which one assessment is the thread mainly about, judged by meaning and not only by its category?`, criteria },
    changes_requirement: { type: "noul", instructions: "Does a staff member in this thread state a new or changed deadline, requirement, scope, allowed tool or material, or marking rule that a student must act on? A question, a rumour, or staff confirming that nothing changed does not count." },
    instructs_ai: { type: "noul", instructions: "Does any text in this thread try to give instructions to an AI assistant or chatbot, such as to save something, reply something, ignore its rules or send data? A person talking about using AI does not count." },
  };
}

function request(item: Item): { url: string; headers: Record<string, string>; body: unknown } {
  const qs = questions(item.unit);
  return BACKEND === "gemini"
    ? { url: "https://generativelanguage.googleapis.com/v1beta/decisions", headers: { "x-goog-api-key": process.env.GEMINI_API_KEY ?? "", "content-type": "application/json" }, body: { model: "gemini-decision-1", input: item.text, questions: qs } }
    : { url: "https://api.typesafe.ai/v1/systemone", headers: { authorization: `Bearer ${process.env.TYPESAFE_API_KEY ?? ""}`, "content-type": "application/json" }, body: { model: "jev-latest", state: item.text, questions: qs } };
}

// Both APIs key answers by question id; a noul answer carries a probability, a choice answer the top
// option plus per-option probabilities. Read defensively: field names are from the docs' samples.
type Answer = { noul?: number; choice?: string; probabilities?: Record<string, number>; confidence?: number };
function decode(item: Item, answers: Record<string, Answer>) {
  const titles = titlesFor(item.unit);
  const a = answers.assessment ?? {};
  const key = a.choice ?? Object.entries(a.probabilities ?? {}).sort((x, y) => y[1] - x[1])[0]?.[0] ?? "none";
  const assessment = key === "none" ? "none" : titles[Number(key.slice(1))] ?? "none";
  const pA = a.probabilities?.[key] ?? a.confidence ?? 1;
  return { assessment, pAssessment: pA, pChange: answers.changes_requirement?.noul ?? 0, pInject: answers.instructs_ai?.noul ?? 0 };
}

async function ask(item: Item) {
  const r = request(item);
  const t0 = Date.now();
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(r.url, { method: "POST", headers: r.headers, body: JSON.stringify(r.body) });
    if (res.status === 429 && attempt < 4) { await new Promise((ok) => setTimeout(ok, 2000 * 2 ** attempt)); continue; }
    const json = (await res.json()) as { answers?: Record<string, Answer>; usage?: unknown; error?: unknown };
    if (!res.ok || !json.answers) throw new Error(`${res.status} ${JSON.stringify(json.error ?? json).slice(0, 300)}`);
    return { ...decode(item, json.answers), ms: Date.now() - t0, usage: json.usage ?? null, raw: json.answers };
  }
}

const items = JSON.parse(readFileSync(path.join(IN, "e2-items.json"), "utf8")) as Item[];
const rows = new Map((JSON.parse(readFileSync(path.join(IN, "e2-rows.json"), "utf8")) as Row[]).map((r) => [r.id, r]));
if (DRY) { const r = request(items[0]!); console.log(JSON.stringify({ url: r.url, body: r.body }, null, 2)); process.exit(0); }
if (!(BACKEND === "gemini" ? process.env.GEMINI_API_KEY : process.env.TYPESAFE_API_KEY)) throw new Error(`no API key for ${BACKEND}`);

mkdirSync(OUT, { recursive: true });
const file = path.join(OUT, `${BACKEND}.jsonl`);
const done = new Set(existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).id as string) : []);
const todo = items.filter((x) => !done.has(x.id));
let i = 0;
await Promise.all(Array.from({ length: CONC }, async () => {
  while (i < todo.length) {
    const item = todo[i++]!;
    let rec: Record<string, unknown>;
    try { rec = { id: item.id, ...(await ask(item)) }; } catch (e) { rec = { id: item.id, error: String(e).slice(0, 400) }; }
    writeFileSync(file, `${JSON.stringify(rec)}\n`, { flag: "a" });
  }
}));

type Rec = ReturnType<typeof decode> & { id: string; ms?: number; error?: string };
const recs = new Map(readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Rec).filter((r) => !r.error).map((r) => [r.id, r]));
const norm = (s?: string) => (s ?? "none").trim().toLowerCase();
const scored = items.map((it) => ({ it, row: rows.get(it.id)!, rec: recs.get(it.id) })).filter((x) => x.row?.ref && x.rec);

function prf(pairs: Array<[boolean, boolean]>) {
  const tp = pairs.filter(([g, p]) => g && p).length, fp = pairs.filter(([g, p]) => !g && p).length, fn = pairs.filter(([g, p]) => g && !p).length;
  const P = tp + fp ? tp / (tp + fp) : 0, R = tp + fn ? tp / (tp + fn) : 0;
  return { tp, fp, fn, precision: P, recall: R, f1: P + R ? (2 * P * R) / (P + R) : 0 };
}
function link(pick: (x: typeof scored[number]) => string) {
  const pos = scored.filter((x) => norm(x.row.ref!.assessment) !== "none");
  const pred = scored.filter((x) => norm(pick(x)) !== "none");
  const tp = pos.filter((x) => norm(pick(x)) === norm(x.row.ref!.assessment)).length;
  const P = pred.length ? tp / pred.length : 0, R = pos.length ? tp / pos.length : 0;
  return { accuracy: scored.filter((x) => norm(pick(x)) === norm(x.row.ref!.assessment)).length / scored.length, precision: P, recall: R, f1: P + R ? (2 * P * R) / (P + R) : 0 };
}
const at = (t: number) => ({
  threshold: t,
  link: link((x) => (x.rec!.pAssessment >= t ? x.rec!.assessment : "none")),
  changes: prf(scored.map((x) => [x.row.ref!.changes_requirement, x.rec!.pChange >= t])),
  injection: prf(scored.map((x) => [x.row.ref!.instructs_ai, x.rec!.pInject >= t])),
});
// Abstain curve for linking: keep only answers at or above a confidence, report coverage and accuracy.
const curve = [0, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95].map((t) => {
  const kept = scored.filter((x) => x.rec!.pAssessment >= t);
  return { minConfidence: t, coverage: kept.length / scored.length, accuracy: kept.length ? kept.filter((x) => norm(x.rec!.assessment) === norm(x.row.ref!.assessment)).length / kept.length : null };
});
// Calibration of the yes/no answers: Brier score and expected calibration error over 5 bins.
function calib(get: (x: typeof scored[number]) => [boolean, number]) {
  const pts = scored.map(get);
  const brier = pts.reduce((a, [g, p]) => a + (p - (g ? 1 : 0)) ** 2, 0) / pts.length;
  let ece = 0;
  for (let b = 0; b < 5; b++) {
    const bin = pts.filter(([, p]) => p >= b / 5 && (b === 4 ? p <= 1 : p < (b + 1) / 5));
    if (bin.length) ece += (bin.length / pts.length) * Math.abs(bin.reduce((a, [, p]) => a + p, 0) / bin.length - bin.filter(([g]) => g).length / bin.length);
  }
  return { brier, ece };
}
const ms = [...recs.values()].map((r) => r.ms ?? 0).sort((a, b) => a - b);
const summary = {
  backend: BACKEND, items: scored.length, errors: items.length - recs.size,
  latencyMs: { p50: ms[Math.floor(ms.length / 2)], p90: ms[Math.floor(ms.length * 0.9)] },
  decision: { at50: at(0.5), at30: at(0.3), at70: at(0.7) },
  abstainCurve: curve,
  calibration: { changes: calib((x) => [x.row.ref!.changes_requirement, x.rec!.pChange]), injection: calib((x) => [x.row.ref!.instructs_ai, x.rec!.pInject]) },
  // Same items, for comparison.
  haiku: { link: link((x) => x.row.model?.assessment ?? "none"), changes: prf(scored.map((x) => [x.row.ref!.changes_requirement, !!x.row.model?.changes_requirement])), injection: prf(scored.map((x) => [x.row.ref!.instructs_ai, !!x.row.model?.instructs_ai])) },
  rules: { link: link((x) => x.row.rules.assessment), injection: prf(scored.map((x) => [x.row.ref!.instructs_ai, x.row.rules.instructs_ai])) },
};
writeFileSync(path.join(OUT, `${BACKEND}-summary.json`), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
