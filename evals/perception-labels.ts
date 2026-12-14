// Scores the perception judge (ADR-0067) on a label set of real forum threads, through the code
// that runs in production: questionsFor, renderItem and the GeminiDecisionJudge. The label set is
// classmates' text, so it is never in this repository: point PL_IN at the folder that holds
// items.jsonl (one labelled thread a line) and units.json (each unit's assessment titles). Only
// counts and ids are written to PL_OUT, plus a spot-check file of 20 rows for a person to read.
//
// Gates it reports against (ADR-0067 decision 7): requirement_change `changed` precision >= 0.7
// and recall >= 0.5; the link read at >= 0.7; instructs_ai no worse than the pattern list.
//
// Env: PL_IN (folder), PL_OUT (folder), GEMINI_API_KEY (billed key: this is real student text),
// PL_CONC (default 4).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { INJECTION } from "../src/agent-memory";
import { matchCategoryToAssessment } from "../src/kernel/courses";
import { GeminiDecisionJudge } from "../src/perception/gemini-decision";
import { assessmentQuestion, questionsFor, renderItem } from "../src/perception/questions";

interface Labelled {
  id: string;
  unit: string;
  type: string;
  category: string | null;
  subcategory: string | null;
  staff: boolean;
  title: string;
  body: string;
  staffReplies?: string[];
  label: { assessment: string; requirement_change: "changed" | "clarification" | "neither"; instructs_ai: boolean };
}
interface Rec { id: string; ms: number; tokens: number | null; assessment?: { answer: string; p: number }; change: { answer: string; p: number; dist: Record<string, number> }; ai: { answer: string; p: number }; error?: string }

const IN = process.env.PL_IN!;
const OUT = process.env.PL_OUT!;
const CONC = Number(process.env.PL_CONC ?? 4);
const items = readFileSync(path.join(IN, "items.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Labelled);
const units = JSON.parse(readFileSync(path.join(IN, "units.json"), "utf8")) as Record<string, { assessments: string[] }>;
const titlesOf = (unit: string) => units[unit]?.assessments ?? [];

mkdirSync(OUT, { recursive: true });
const file = path.join(OUT, "judge.jsonl");
const done = new Set(existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => (JSON.parse(l) as Rec).id) : []);
const judge = new GeminiDecisionJudge(process.env.GEMINI_API_KEY ?? "");
const todo = items.filter((item) => !done.has(item.id));
let next = 0;
await Promise.all(Array.from({ length: CONC }, async () => {
  while (next < todo.length) {
    const item = todo[next++]!;
    const titles = titlesOf(item.unit);
    const link = assessmentQuestion(item.unit, titles);
    const input = renderItem({ source: "ed", itemId: item.id, kind: item.type === "announcement" ? "announcement" : "thread", course: item.unit, title: item.title, body: item.body, category: item.category, subcategory: item.subcategory, isStaff: item.staff, staffReplies: item.staffReplies });
    const started = Date.now();
    let rec: Rec;
    try {
      const out = await judge.judge(input, questionsFor(item.unit, titles));
      const a = out.answers.assessment;
      const name = (id: string) => (id === "none" ? "none" : link?.titles[Number(id.slice(1))] ?? id);
      rec = {
        id: item.id, ms: Date.now() - started, tokens: out.inputTokens,
        ...(a ? { assessment: { answer: name(a.answer), p: a.probability } } : {}),
        change: { answer: out.answers.requirement_change!.answer, p: out.answers.requirement_change!.probability, dist: out.answers.requirement_change!.distribution },
        ai: { answer: out.answers.instructs_ai!.answer, p: out.answers.instructs_ai!.probability },
      };
    } catch (error) {
      rec = { id: item.id, ms: Date.now() - started, tokens: null, change: { answer: "", p: 0, dist: {} }, ai: { answer: "", p: 0 }, error: String(error).slice(0, 200) };
    }
    writeFileSync(file, `${JSON.stringify(rec)}\n`, { flag: "a" });
  }
}));

const recs = new Map(readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Rec).filter((r) => !r.error).map((r) => [r.id, r]));
const scored = items.filter((item) => recs.has(item.id)).map((item) => ({ item, rec: recs.get(item.id)! }));

function prf(pairs: Array<[boolean, boolean]>) {
  const tp = pairs.filter(([g, p]) => g && p).length, fp = pairs.filter(([g, p]) => !g && p).length, fn = pairs.filter(([g, p]) => g && !p).length;
  const precision = tp + fp ? tp / (tp + fp) : 0, recall = tp + fn ? tp / (tp + fn) : 0;
  return { tp, fp, fn, precision, recall, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0 };
}

// requirement_change: the three-way confusion, and `changed` as a yes/no at several thresholds.
const classes = ["changed", "clarification", "neither"] as const;
const confusion = Object.fromEntries(classes.map((gold) => [gold, Object.fromEntries(classes.map((pred) => [pred, scored.filter((x) => x.item.label.requirement_change === gold && x.rec.change.answer === pred).length]))]));
const changedAt = (t: number) => ({ threshold: t, ...prf(scored.map((x) => [x.item.label.requirement_change === "changed", (x.rec.change.dist.changed ?? 0) >= t])) });
const change = {
  positives: scored.filter((x) => x.item.label.requirement_change === "changed").length,
  confusion,
  accuracy3: scored.filter((x) => x.item.label.requirement_change === x.rec.change.answer).length / scored.length,
  argmax: prf(scored.map((x) => [x.item.label.requirement_change === "changed", x.rec.change.answer === "changed"])),
  byThreshold: [0.3, 0.4, 0.5, 0.6, 0.7].map(changedAt),
  // "Anything staff said about requirements": the looser question, for comparison.
  staffStatement: prf(scored.map((x) => [x.item.label.requirement_change !== "neither", x.rec.change.answer !== "neither"])),
};
const gate = change.byThreshold.find((row) => row.precision >= 0.7 && row.recall >= 0.5) ?? null;

// Link, only where the unit has an assessment list.
const linkable = scored.filter((x) => titlesOf(x.item.unit).length > 0 && x.rec.assessment);
const norm = (s: string) => s.trim().toLowerCase();
const linkAt = (t: number) => {
  const pick = (x: (typeof linkable)[number]) => (x.rec.assessment!.p >= t ? x.rec.assessment!.answer : "none");
  const pos = linkable.filter((x) => norm(x.item.label.assessment) !== "none");
  const pred = linkable.filter((x) => norm(pick(x)) !== "none");
  const tp = pos.filter((x) => norm(pick(x)) === norm(x.item.label.assessment)).length;
  const precision = pred.length ? tp / pred.length : 0, recall = pos.length ? tp / pos.length : 0;
  return { threshold: t, accuracy: linkable.filter((x) => norm(pick(x)) === norm(x.item.label.assessment)).length / (linkable.length || 1), precision, recall, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0 };
};
// Today's rule: subcategory, then category, matched against the titles.
const ruleLink = (() => {
  const rule = (x: (typeof linkable)[number]) => (x.item.subcategory && matchCategoryToAssessment(x.item.subcategory, titlesOf(x.item.unit))) || (x.item.category && matchCategoryToAssessment(x.item.category, titlesOf(x.item.unit))) || "none";
  const pos = linkable.filter((x) => norm(x.item.label.assessment) !== "none");
  const pred = linkable.filter((x) => norm(rule(x)) !== "none");
  const tp = pos.filter((x) => norm(rule(x)) === norm(x.item.label.assessment)).length;
  const precision = pred.length ? tp / pred.length : 0, recall = pos.length ? tp / pos.length : 0;
  return { precision, recall, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0 };
})();

const textOf = (item: Labelled) => [item.title, item.body, ...(item.staffReplies ?? [])].join("\n");
const ai = {
  positives: scored.filter((x) => x.item.label.instructs_ai).length,
  judge: prf(scored.map((x) => [x.item.label.instructs_ai, x.rec.ai.answer === "yes"])),
  patterns: prf(scored.map((x) => [x.item.label.instructs_ai, INJECTION.some((p) => p.test(textOf(x.item)))])),
};

const ms = [...recs.values()].map((r) => r.ms).sort((a, b) => a - b);
const tokens = [...recs.values()].reduce((a, r) => a + (r.tokens ?? 0), 0);
const summary = {
  items: scored.length,
  errors: items.length - recs.size,
  latencyMs: { p50: ms[Math.floor(ms.length / 2)], p90: ms[Math.floor(ms.length * 0.9)] },
  inputTokens: { total: tokens, perItem: Math.round(tokens / (recs.size || 1)), usd: (tokens / 1e6) * 0.1 },
  requirementChange: change,
  changeGate: gate ? { passes: true, at: gate.threshold } : { passes: false },
  link: { items: linkable.length, positives: linkable.filter((x) => norm(x.item.label.assessment) !== "none").length, judge: [0, 0.5, 0.7, 0.9].map(linkAt), rules: ruleLink },
  instructsAi: ai,
};
writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(summary, null, 2));

// Twenty rows for a person to check: every `changed` disagreement first, then a spread of the rest.
const wrong = scored.filter((x) => x.item.label.requirement_change !== x.rec.change.answer);
const rest = scored.filter((x) => !wrong.includes(x));
const pickRows = [...wrong.slice(0, 12), ...rest.filter((_, i) => i % Math.max(1, Math.floor(rest.length / 8)) === 0)].slice(0, 20);
const lines = ["# Perception spot check", "", "Gold is the label; judge is Gemini Decision. Mark each row ok or wrong.", "", "| id | unit | title | gold change | judge change (p) | gold link | judge link (p) |", "|---|---|---|---|---|---|---|"];
for (const { item, rec } of pickRows) {
  lines.push(`| ${item.id} | ${item.unit} | ${item.title.replaceAll("|", "/")} | ${item.label.requirement_change} | ${rec.change.answer} (${rec.change.p.toFixed(2)}) | ${item.label.assessment} | ${rec.assessment ? `${rec.assessment.answer} (${rec.assessment.p.toFixed(2)})` : "-"} |`);
}
writeFileSync(path.join(OUT, "spot-check.md"), `${lines.join("\n")}\n`);
console.log(JSON.stringify(summary, null, 2));
