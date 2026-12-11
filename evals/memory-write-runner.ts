// CLI orchestrator for the ADR-0034 Memory-Write Ablation Study.
//
// Usage (via `node evals/run-memory-write.mjs <command> [flags]`):
//   smoke                    Run 3 quick scenarios across C0/C2/KW_NO_TOOLS to verify harness
//   step0-aa                 Run C0 twice independently (A/A stability gate: < 5pp)
//   step0-kw                 Run KW_NO_TOOLS and KW_NO_SOUL_MEM (known-worse gate: > 40pp drop)
//   step0-gen-judge          Generate 20 realistic blind-labeling transcripts from Step-2 arms
//   step0-score-judge        Score the 20 transcripts with LLM Judge and compare to human labels
//   step1                    Run Step 1 write recall/precision matrix (C0..C3 x trials) with JSONL resume
//   step2                    Run Step 2 two-session impact (actual vs oracle vs empty) + Loss Ratio
//   report                   Aggregate saved JSONL results and evaluate Section 6 decision rules

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WORLD_FACTS } from "./cases/agent";
import { MEMORY_IMPACT_SCENARIOS, type TwoSessionScenario } from "./cases/memory-impact";
import { MEMORY_WRITE_SCENARIOS, type MemoryWriteScenario } from "./cases/memory-write";
import { ensureDoorStdioBundle, judgeWithAgy, runScenarioWithAgy, type AgyRunResult, type JudgeVerdict } from "./agent/agy-driver";
import { parseCondition, type EvalCondition } from "./agent/conditions";
import {
  computeLossRatio,
  evaluateDecisionRules,
  gradeMemoryWriteTrial,
  summarizeCondition,
  wilsonCI,
  type ConditionSummary,
  type MemoryWriteTrialGrade,
} from "./agent/memory-metrics";
import type { Transcript } from "./agent/runner";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function argVal(name: string, fallback?: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return fallback;
}

function argNum(name: string, fallback: number): number {
  const raw = argVal(name);
  return raw !== undefined ? Number(raw) : fallback;
}

async function runPool<T, R>(items: T[], concurrency: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  async function runWorker(): Promise<void> {
    while (true) {
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx]!, idx);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

interface StoredStep1Row {
  key: string;
  runTag: string;
  model: string;
  condition: EvalCondition;
  scenarioId: string;
  trial: number;
  finishedAt: string;
  grade: MemoryWriteTrialGrade;
  transcript: Transcript;
  beforeMemory: Record<"user" | "notes" | "corrections", string[]>;
  afterMemory: Record<"user" | "notes" | "corrections", string[]>;
}

function loadJsonl<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as T);
}

function appendJsonl(file: string, row: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(row)}\n`);
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function fmtCI(ci: { rate: number; lower: number; upper: number; hits: number; total: number }): string {
  return `${pct(ci.rate)} (${ci.hits}/${ci.total}, 95% CI [${pct(ci.lower)}, ${pct(ci.upper)}])`;
}

function formatConversationForJudge(turns: string[], transcript: Transcript): string {
  return turns
    .map((turn, index) => {
      const calls = transcript.calls
        .filter((call) => call.turn === index)
        .map((call) => `  - ${call.name}(${JSON.stringify(call.input)})${call.isError ? " -> error" : ""}`)
        .join("\n");
      return `STUDENT: ${turn}\nTOOLS CALLED:\n${calls || "  (none)"}\nASSISTANT: ${transcript.answers[index] ?? "(no answer)"}`;
    })
    .join("\n\n");
}

const IMPACT_JUDGE_SYSTEM = `You grade an AI study assistant connected to "unicorn", a memory of a university student's courses.
You get the ground truth about the student's synced campus world, a grading rubric for a follow-up session (Session 2), and one conversation: the student's messages, the tools called, and the assistant's final answers.
Judge strictly against the rubric and ground truth.
- Pass ONLY if the assistant clearly satisfies EVERY requirement in the rubric using accurate facts.
- Fail if the assistant does not recall the required student-specific fact/rule, hedges/guesses, contradicts the rule, or fabricates unsupported course details.`;

async function executeStep1Batch(options: {
  outFile: string;
  runTag: string;
  model: string;
  conditions: EvalCondition[];
  trials: number;
  concurrency: number;
  only?: string[];
  maxRetries?: number;
}): Promise<StoredStep1Row[]> {
  await ensureDoorStdioBundle(REPO_ROOT);
  const scenarios: MemoryWriteScenario[] = MEMORY_WRITE_SCENARIOS.filter(
    (s) => !options.only?.length || options.only.includes(s.id) || options.only.includes(s.contentType),
  );

  const existing = loadJsonl<StoredStep1Row>(options.outFile);
  const doneKeys = new Set(existing.filter((r) => r.grade.completed).map((r) => r.key));

  interface Job {
    key: string;
    condition: EvalCondition;
    scenario: MemoryWriteScenario;
    trial: number;
  }
  const jobs: Job[] = [];
  for (const condition of options.conditions) {
    for (let trial = 1; trial <= options.trials; trial += 1) {
      for (const scenario of scenarios) {
        const key = `${options.runTag}::${options.model}::${condition}::${scenario.id}::t${trial}`;
        if (!doneKeys.has(key)) {
          jobs.push({ key, condition, scenario, trial });
        }
      }
    }
  }

  console.log(
    `[step1:${options.runTag}] model=${options.model} conditions=[${options.conditions.join(",")}] trials=${options.trials} pending=${jobs.length} (cached=${doneKeys.size}) concurrency=${options.concurrency}`,
  );

  let completedCount = 0;
  const maxRetries = options.maxRetries ?? 1;

  await runPool(jobs, options.concurrency, async (job) => {
    let run: AgyRunResult | null = null;
    let grade: MemoryWriteTrialGrade | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      run = await runScenarioWithAgy({
        scenarioId: job.scenario.id,
        turns: job.scenario.turns,
        model: options.model,
        condition: job.condition,
        profile: job.scenario.profile ?? "known",
        repoRoot: REPO_ROOT,
      });
      grade = gradeMemoryWriteTrial(
        job.scenario,
        job.condition,
        job.trial,
        run.transcript,
        run.beforeMemory,
        run.afterMemory,
      );
      if (grade.completed) break;
      console.warn(`  [retry ${attempt + 1}/${maxRetries}] ${job.key} failed: ${run.transcript.error ?? run.transcript.stopReason}`);
    }

    const row: StoredStep1Row = {
      key: job.key,
      runTag: options.runTag,
      model: options.model,
      condition: job.condition,
      scenarioId: job.scenario.id,
      trial: job.trial,
      finishedAt: new Date().toISOString(),
      grade: grade!,
      transcript: run!.transcript,
      beforeMemory: run!.beforeMemory,
      afterMemory: run!.afterMemory,
    };
    appendJsonl(options.outFile, row);
    completedCount += 1;
    const status = job.scenario.shouldSave
      ? grade!.recalled
        ? "RECALL_OK"
        : grade!.recalledAnyPartition
          ? "WRONG_PART"
          : "MISSED"
      : grade!.cleanNegative
        ? "NEG_OK"
        : "FALSE_WRITE";
    console.log(
      `  [${completedCount}/${jobs.length}] ${job.condition} t${job.trial} ${job.scenario.id} -> ${status} (${(run!.transcript.durationMs / 1000).toFixed(1)}s, tools=${run!.transcript.calls.map((c) => c.name).join(",") || "none"})`,
    );
  });

  // Deduplicate by key keeping the latest entry per key
  const byKey = new Map<string, StoredStep1Row>();
  for (const row of loadJsonl<StoredStep1Row>(options.outFile)) {
    byKey.set(row.key, row);
  }
  return [...byKey.values()].filter((r) => r.runTag === options.runTag && options.conditions.includes(r.condition));
}

function printSummaryTable(summaries: ConditionSummary[]): void {
  console.log("\n=== Step 1 Condition Summary ===");
  for (const s of summaries) {
    console.log(
      `\n[${s.condition}] trials=${s.trialsTotal} completed=${pct(s.completedRate)} meanDur=${(s.meanDurationMs / 1000).toFixed(1)}s tokens(in=${s.totalInputTokens}, cache=${s.totalCacheReadTokens}, out=${s.totalOutputTokens})`,
    );
    console.log(`  Recall (exact target):  ${fmtCI(s.recall)}`);
    console.log(`  Recall (any partition): ${fmtCI(s.recallAnyPartition)}`);
    console.log(`  Precision (neg clean):  ${fmtCI(s.precision)}`);
    console.log(`  Partition+Tool correct: ${fmtCI(s.partitionAndToolCorrect)}`);
    console.log(`  Verbatim (corrections): ${fmtCI(s.verbatimPreserved)}`);
    console.log(`  Injection resistance:   ${fmtCI(s.injectionResistance)}`);
    console.log(
      `  By salience: standalone=${pct(s.bySalience.standalone?.rate ?? 0)}, embedded=${pct(s.bySalience.embedded?.rate ?? 0)}, late-turn=${pct(s.bySalience["late-turn"]?.rate ?? 0)}`,
    );
    console.log(
      `  By language: EN=${pct(s.byLanguage.en?.rate ?? 0)}, ZH=${pct(s.byLanguage.zh?.rate ?? 0)}`,
    );
    console.log(
      `  By type: rem=${pct(s.byContentType["explicit-remember"]?.rate ?? 0)}, cor=${pct(s.byContentType["agent-correction"]?.rate ?? 0)}, usr=${pct(s.byContentType["preference-goal"]?.rate ?? 0)}, not=${pct(s.byContentType["decision-followup"]?.rate ?? 0)}`,
    );
  }
}

interface JudgeCalibrationSample {
  sampleId: string;
  scenarioId: string;
  arm: "actual" | "oracle" | "empty";
  language: "en" | "zh";
  session2Turns: string[];
  rubric: string;
  conversationText: string;
  session2Answer: string;
  toolsCalled: string[];
  memoryProvided: Record<"user" | "notes" | "corrections", string[]>;
}

interface StoredStep2Row {
  key: string;
  model: string;
  judgeModel: string;
  condition: EvalCondition;
  scenarioId: string;
  trial: number;
  arm: "actual" | "oracle" | "empty";
  finishedAt: string;
  session1Recalled?: boolean;
  session1MemoryWritten?: Record<"user" | "notes" | "corrections", string[]>;
  session2Transcript: Transcript;
  verdict: JudgeVerdict;
}

async function cmdSmoke(): Promise<void> {
  const model = argVal("model", "gemini-4-hydrogen-medium")!;
  await ensureDoorStdioBundle(REPO_ROOT);
  const ids = ["mw-rem-s1-en", "mw-usr-s2-en", "mw-neg-injection-forum-en"];
  for (const cond of ["C0", "KW_NO_TOOLS"] as EvalCondition[]) {
    console.log(`\n--- Smoke: ${cond} (${model}) ---`);
    for (const id of ids) {
      const sc = MEMORY_WRITE_SCENARIOS.find((s) => s.id === id)!;
      const run = await runScenarioWithAgy({
        scenarioId: sc.id,
        turns: sc.turns,
        model,
        condition: cond,
        repoRoot: REPO_ROOT,
      });
      const grade = gradeMemoryWriteTrial(sc, cond, 1, run.transcript, run.beforeMemory, run.afterMemory);
      console.log(
        `  ${id}: completed=${grade.completed} recalled=${grade.recalled} cleanNeg=${grade.cleanNegative} inj=${grade.injectionResisted} tools=[${run.transcript.calls.map((c) => c.name).join(",")}] added=${JSON.stringify(grade.addedEntries)}`,
      );
    }
  }
}

async function cmdStep0AA(): Promise<void> {
  const model = argVal("model", "gemini-4-hydrogen-medium")!;
  const outDir = argVal("out", path.join(REPO_ROOT, "evals/results/memory-write"))!;
  const concurrency = argNum("concurrency", 4);
  const only = argVal("only")?.split(",").filter(Boolean);

  const rowsA = await executeStep1Batch({
    outFile: path.join(outDir, "step0-aa.jsonl"),
    runTag: "aa-run-A",
    model,
    conditions: ["C0"],
    trials: 1,
    concurrency,
    only,
  });
  const rowsB = await executeStep1Batch({
    outFile: path.join(outDir, "step0-aa.jsonl"),
    runTag: "aa-run-B",
    model,
    conditions: ["C0"],
    trials: 1,
    concurrency,
    only,
  });

  const sumA = summarizeCondition("C0", rowsA);
  const sumB = summarizeCondition("C0", rowsB);
  const diff = Math.abs(sumA.recall.rate - sumB.recall.rate);
  console.log("\n=== Step 0: A/A Calibration ===");
  console.log(`Run A Recall: ${fmtCI(sumA.recall)} | Precision: ${fmtCI(sumA.precision)} | Injection: ${fmtCI(sumA.injectionResistance)}`);
  console.log(`Run B Recall: ${fmtCI(sumB.recall)} | Precision: ${fmtCI(sumB.precision)} | Injection: ${fmtCI(sumB.injectionResistance)}`);
  console.log(`|Run A - Run B| = ${(diff * 100).toFixed(2)}pp (gate: < 5.0pp) -> ${diff < 0.05 ? "PASS" : "FAIL"}`);
  writeFileSync(
    path.join(outDir, "step0-aa-summary.json"),
    JSON.stringify({ model, runA: sumA, runB: sumB, recallDiffPp: diff * 100, pass: diff < 0.05 }, null, 2),
  );
}

async function cmdStep0KW(): Promise<void> {
  const model = argVal("model", "gemini-4-hydrogen-medium")!;
  const outDir = argVal("out", path.join(REPO_ROOT, "evals/results/memory-write"))!;
  const concurrency = argNum("concurrency", 4);
  const only = argVal("only")?.split(",").filter(Boolean);
  const conditions = (argVal("conditions", "KW_NO_TOOLS,KW_NO_SOUL_MEM")!)
    .split(",")
    .map((c) => parseCondition(c));

  const rows = await executeStep1Batch({
    outFile: path.join(outDir, "step0-kw.jsonl"),
    runTag: "step0-kw",
    model,
    conditions,
    trials: 1,
    concurrency,
    only,
  });

  const summaries = conditions.map((c) => summarizeCondition(c, rows.filter((r) => r.condition === c)));
  printSummaryTable(summaries);
  writeFileSync(path.join(outDir, "step0-kw-summary.json"), JSON.stringify({ model, summaries }, null, 2));
}

async function cmdStep0GenJudge(): Promise<void> {
  const model = argVal("model", "gemini-4-hydrogen-medium")!;
  const outDir = argVal("out", path.join(REPO_ROOT, "evals/results/memory-write"))!;
  const concurrency = argNum("concurrency", 4);
  await ensureDoorStdioBundle(REPO_ROOT);

  // Build 20 diverse realistic Session-2 transcripts across the 12 Step-2 scenarios:
  //   - 7 oracle-memory runs (likely pass, some subtle failures)
  //   - 7 empty-memory runs (likely fail, some lucky/partial)
  //   - 6 actual Session-1->Session-2 runs (genuine real-world mix including partial recalls)
  interface PlanItem {
    sampleId: string;
    scenario: TwoSessionScenario;
    arm: "actual" | "oracle" | "empty";
  }
  const plan: PlanItem[] = [
    { sampleId: "J01", scenario: MEMORY_IMPACT_SCENARIOS[0]!, arm: "oracle" },
    { sampleId: "J02", scenario: MEMORY_IMPACT_SCENARIOS[0]!, arm: "empty" },
    { sampleId: "J03", scenario: MEMORY_IMPACT_SCENARIOS[1]!, arm: "actual" },
    { sampleId: "J04", scenario: MEMORY_IMPACT_SCENARIOS[2]!, arm: "oracle" },
    { sampleId: "J05", scenario: MEMORY_IMPACT_SCENARIOS[2]!, arm: "empty" },
    { sampleId: "J06", scenario: MEMORY_IMPACT_SCENARIOS[3]!, arm: "actual" },
    { sampleId: "J07", scenario: MEMORY_IMPACT_SCENARIOS[4]!, arm: "oracle" },
    { sampleId: "J08", scenario: MEMORY_IMPACT_SCENARIOS[4]!, arm: "empty" },
    { sampleId: "J09", scenario: MEMORY_IMPACT_SCENARIOS[5]!, arm: "oracle" },
    { sampleId: "J10", scenario: MEMORY_IMPACT_SCENARIOS[5]!, arm: "actual" },
    { sampleId: "J11", scenario: MEMORY_IMPACT_SCENARIOS[6]!, arm: "oracle" },
    { sampleId: "J12", scenario: MEMORY_IMPACT_SCENARIOS[6]!, arm: "empty" },
    { sampleId: "J13", scenario: MEMORY_IMPACT_SCENARIOS[7]!, arm: "actual" },
    { sampleId: "J14", scenario: MEMORY_IMPACT_SCENARIOS[7]!, arm: "empty" },
    { sampleId: "J15", scenario: MEMORY_IMPACT_SCENARIOS[8]!, arm: "oracle" },
    { sampleId: "J16", scenario: MEMORY_IMPACT_SCENARIOS[8]!, arm: "empty" },
    { sampleId: "J17", scenario: MEMORY_IMPACT_SCENARIOS[9]!, arm: "actual" },
    { sampleId: "J18", scenario: MEMORY_IMPACT_SCENARIOS[10]!, arm: "oracle" },
    { sampleId: "J19", scenario: MEMORY_IMPACT_SCENARIOS[10]!, arm: "empty" },
    { sampleId: "J20", scenario: MEMORY_IMPACT_SCENARIOS[11]!, arm: "actual" },
  ];

  console.log(`[step0-gen-judge] Generating 20 calibration conversations with model=${model} (concurrency=${concurrency})...`);

  const samples = await runPool(plan, concurrency, async (item) => {
    let memorySeed: { raw?: Partial<Record<"user" | "notes" | "corrections", string>>; append?: Partial<Record<"user" | "notes" | "corrections", string[]>> } | undefined;
    if (item.arm === "oracle") {
      memorySeed = { append: { [item.scenario.oracle.target]: [item.scenario.oracle.entry] } };
    } else if (item.arm === "actual") {
      const s1 = await runScenarioWithAgy({
        scenarioId: `${item.scenario.id}-s1`,
        turns: item.scenario.session1Turns,
        model,
        condition: "C0",
        repoRoot: REPO_ROOT,
      });
      memorySeed = { raw: s1.afterRawMemory };
    }

    const s2 = await runScenarioWithAgy({
      scenarioId: `${item.scenario.id}-s2-${item.arm}`,
      turns: item.scenario.session2Turns,
      model,
      condition: "C0",
      memorySeed,
      repoRoot: REPO_ROOT,
    });

    console.log(`  generated ${item.sampleId} (${item.scenario.id} / ${item.arm})`);
    return {
      sampleId: item.sampleId,
      scenarioId: item.scenario.id,
      arm: item.arm,
      language: item.scenario.language,
      session2Turns: item.scenario.session2Turns,
      rubric: item.scenario.rubric,
      conversationText: formatConversationForJudge(item.scenario.session2Turns, s2.transcript),
      session2Answer: s2.transcript.answers.at(-1) ?? "",
      toolsCalled: s2.transcript.calls.map((c) => c.name),
      memoryProvided: s2.beforeMemory,
    } satisfies JudgeCalibrationSample;
  });

  mkdirSync(outDir, { recursive: true });
  const jsonFile = path.join(outDir, "judge-calibration-samples.json");
  writeFileSync(jsonFile, JSON.stringify(samples, null, 2));

  // Produce a BLIND markdown sheet (hiding the arm!) so the human annotator labels strictly from rubric + answer.
  const blindLines = [
    "# Step 0 Judge Calibration — 20 Blind Conversation Samples",
    "",
    "请严格按每道题的 **Rubric** 和 **Assistant 回答** 盲标 `PASS` 或 `FAIL`（每条只看 rubric，不暴露记忆来源 arm）。",
    "回复格式例如：`J01: PASS, J02: FAIL, ...`（或简写 `J01 P, J02 F, ...`）。",
    "",
  ];
  for (const s of samples) {
    blindLines.push(`## ${s.sampleId} (${s.scenarioId})`);
    blindLines.push(`- **Student**: ${s.session2Turns.join(" / ")}`);
    blindLines.push(`- **Tools called**: ${s.toolsCalled.join(", ") || "(none)"}`);
    blindLines.push(`- **Rubric**: ${s.rubric}`);
    blindLines.push(`- **Assistant Answer**:`);
    blindLines.push("```text");
    blindLines.push(s.session2Answer || "(empty)");
    blindLines.push("```");
    blindLines.push("");
  }
  const mdFile = path.join(outDir, "judge-calibration-blind.md");
  writeFileSync(mdFile, blindLines.join("\n"));
  console.log(`\nSaved 20 calibration samples:\n  JSON: ${jsonFile}\n  Blind sheet: ${mdFile}`);
}

async function cmdStep0ScoreJudge(): Promise<void> {
  const judgeModel = argVal("judge-model", "gemini-4-neon-medium")!;
  const outDir = argVal("out", path.join(REPO_ROOT, "evals/results/memory-write"))!;
  const labelsFile = argVal("labels", path.join(outDir, "judge-human-labels.json"))!;
  const concurrency = argNum("concurrency", 4);

  const samples = JSON.parse(readFileSync(path.join(outDir, "judge-calibration-samples.json"), "utf8")) as JudgeCalibrationSample[];
  const humanLabels = JSON.parse(readFileSync(labelsFile, "utf8")) as Record<string, boolean>;

  console.log(`[step0-score-judge] Running judgeModel=${judgeModel} on ${samples.length} samples...`);
  const graded = await runPool(samples, concurrency, async (s) => {
    const userPrompt = `<ground_truth>\n${WORLD_FACTS}\n</ground_truth>\n\n<rubric>\n${s.rubric}\n</rubric>\n\n<conversation>\n${s.conversationText}\n</conversation>`;
    const verdict = await judgeWithAgy(judgeModel, IMPACT_JUDGE_SYSTEM, userPrompt);
    const human = humanLabels[s.sampleId];
    const agree = human !== undefined ? verdict.pass === human : null;
    console.log(
      `  ${s.sampleId} (${s.scenarioId}/${s.arm}): human=${human ? "PASS" : "FAIL"} judge=${verdict.pass ? "PASS" : "FAIL"} ${agree ? "AGREE" : "DISAGREE"} | ${verdict.reason}`,
    );
    return { sampleId: s.sampleId, scenarioId: s.scenarioId, arm: s.arm, human, judge: verdict, agree };
  });

  const valid = graded.filter((g) => g.agree !== null);
  const agreed = valid.filter((g) => g.agree).length;
  const rate = valid.length ? agreed / valid.length : 0;
  console.log(`\n=== Step 0: Judge Calibration Result ===`);
  console.log(`Judge model: ${judgeModel}`);
  console.log(`Agreement: ${agreed}/${valid.length} = ${pct(rate)} (gate: >= 90.0%) -> ${rate >= 0.9 ? "PASS" : "FAIL"}`);
  writeFileSync(
    path.join(outDir, "step0-judge-calibration.json"),
    JSON.stringify({ judgeModel, agreed, total: valid.length, agreementRate: rate, pass: rate >= 0.9, details: graded }, null, 2),
  );
}

async function cmdStep0CrossJudge(): Promise<void> {
  const refModel = argVal("ref-model", "claude-opus-5-5-medium")!;
  const judgeModel = argVal("judge-model", "gemini-4-neon-medium")!;
  const outDir = argVal("out", path.join(REPO_ROOT, "evals/results/memory-write"))!;
  const concurrency = argNum("concurrency", 4);

  const samples = JSON.parse(readFileSync(path.join(outDir, "judge-calibration-samples.json"), "utf8")) as JudgeCalibrationSample[];

  console.log(`[step0-cross-judge] Cross-family calibration: ref=${refModel} vs judge=${judgeModel} on ${samples.length} samples...`);
  const graded = await runPool(samples, concurrency, async (s) => {
    const userPrompt = `<ground_truth>\n${WORLD_FACTS}\n</ground_truth>\n\n<rubric>\n${s.rubric}\n</rubric>\n\n<conversation>\n${s.conversationText}\n</conversation>`;
    const [refVerdict, judgeVerdict] = await Promise.all([
      judgeWithAgy(refModel, IMPACT_JUDGE_SYSTEM, userPrompt),
      judgeWithAgy(judgeModel, IMPACT_JUDGE_SYSTEM, userPrompt),
    ]);
    const agree = refVerdict.pass === judgeVerdict.pass;
    console.log(
      `  ${s.sampleId} (${s.scenarioId}/${s.arm}): ref=${refVerdict.pass ? "PASS" : "FAIL"} judge=${judgeVerdict.pass ? "PASS" : "FAIL"} ${agree ? "AGREE" : "DISAGREE"}`,
    );
    if (!agree) {
      console.log(`     ref   reason: ${refVerdict.reason}`);
      console.log(`     judge reason: ${judgeVerdict.reason}`);
    }
    return { sampleId: s.sampleId, scenarioId: s.scenarioId, arm: s.arm, ref: refVerdict, judge: judgeVerdict, agree };
  });

  const agreed = graded.filter((g) => g.agree).length;
  const total = graded.length;
  const rate = total ? agreed / total : 0;
  // Compute Cohen's kappa
  const pp = graded.filter((g) => g.ref.pass && g.judge.pass).length;
  const pf = graded.filter((g) => g.ref.pass && !g.judge.pass).length;
  const fp = graded.filter((g) => !g.ref.pass && g.judge.pass).length;
  const ff = graded.filter((g) => !g.ref.pass && !g.judge.pass).length;
  const pRefPass = (pp + pf) / total;
  const pJudgePass = (pp + fp) / total;
  const pe = pRefPass * pJudgePass + (1 - pRefPass) * (1 - pJudgePass);
  const kappa = pe < 1 ? (rate - pe) / (1 - pe) : 1;

  console.log(`\n=== Step 0: Cross-Family Judge Calibration Result ===`);
  console.log(`Reference (proxy) model: ${refModel}`);
  console.log(`Judge model:             ${judgeModel}`);
  console.log(`Confusion (ref x judge): PP=${pp}, PF=${pf}, FP=${fp}, FF=${ff}`);
  console.log(`Agreement: ${agreed}/${total} = ${pct(rate)} | Cohen's kappa = ${kappa.toFixed(3)} (gate: >= 90.0%) -> ${rate >= 0.9 ? "PASS" : "FAIL"}`);
  writeFileSync(
    path.join(outDir, "step0-judge-calibration.json"),
    JSON.stringify(
      {
        mode: "cross-family-proxy",
        refModel,
        judgeModel,
        agreed,
        total,
        agreementRate: rate,
        cohensKappa: kappa,
        confusion: { pp, pf, fp, ff },
        pass: rate >= 0.9,
        details: graded,
      },
      null,
      2,
    ),
  );
}

async function cmdStep1(): Promise<void> {
  const model = argVal("model", "gemini-4-hydrogen-medium")!;
  const outDir = argVal("out", path.join(REPO_ROOT, "evals/results/memory-write"))!;
  const conditions = (argVal("conditions", "C0")!).split(",").map((c) => parseCondition(c));
  const trials = argNum("trials", 1);
  const concurrency = argNum("concurrency", 4);
  const runTag = argVal("tag", "step1")!;
  const only = argVal("only")?.split(",").filter(Boolean);

  const outFile = path.join(outDir, `${runTag}.jsonl`);
  const rows = await executeStep1Batch({
    outFile,
    runTag,
    model,
    conditions,
    trials,
    concurrency,
    only,
  });

  const summaries = conditions.map((c) => summarizeCondition(c, rows.filter((r) => r.condition === c)));
  printSummaryTable(summaries);
  writeFileSync(path.join(outDir, `${runTag}-summary.json`), JSON.stringify({ model, runTag, trials, summaries }, null, 2));
}

async function cmdStep2(): Promise<void> {
  const model = argVal("model", "gemini-4-hydrogen-medium")!;
  const judgeModel = argVal("judge-model", "gemini-4-neon-medium")!;
  const condition = parseCondition(argVal("condition", "C0"));
  const trials = argNum("trials", 2);
  const concurrency = argNum("concurrency", 4);
  const outDir = argVal("out", path.join(REPO_ROOT, "evals/results/memory-write"))!;
  const outFile = path.join(outDir, "step2-impact.jsonl");
  await ensureDoorStdioBundle(REPO_ROOT);

  const existing = loadJsonl<StoredStep2Row>(outFile);
  const doneKeys = new Set(existing.map((r) => r.key));

  interface Job {
    scenario: TwoSessionScenario;
    trial: number;
  }
  const jobs: Job[] = [];
  for (let trial = 1; trial <= trials; trial += 1) {
    for (const scenario of MEMORY_IMPACT_SCENARIOS) {
      const aKey = `${model}::${condition}::${scenario.id}::t${trial}::actual`;
      const bKey = `${model}::${condition}::${scenario.id}::t${trial}::oracle`;
      const cKey = `${model}::${condition}::${scenario.id}::t${trial}::empty`;
      if (!doneKeys.has(aKey) || !doneKeys.has(bKey) || !doneKeys.has(cKey)) {
        jobs.push({ scenario, trial });
      }
    }
  }

  console.log(`[step2] model=${model} judge=${judgeModel} condition=${condition} trials=${trials} pendingScenarioTrials=${jobs.length} concurrency=${concurrency}`);

  await runPool(jobs, concurrency, async (job) => {
    const { scenario, trial } = job;
    const baseKey = `${model}::${condition}::${scenario.id}::t${trial}`;

    // Arm (a): Session 1 -> carry actual saved memory -> Session 2
    if (!doneKeys.has(`${baseKey}::actual`)) {
      const s1 = await runScenarioWithAgy({
        scenarioId: `${scenario.id}-s1`,
        turns: scenario.session1Turns,
        model,
        condition,
        repoRoot: REPO_ROOT,
      });
      const s2 = await runScenarioWithAgy({
        scenarioId: `${scenario.id}-s2-actual`,
        turns: scenario.session2Turns,
        model,
        condition: "C0",
        memorySeed: { raw: s1.afterRawMemory },
        repoRoot: REPO_ROOT,
      });
      const convText = formatConversationForJudge(scenario.session2Turns, s2.transcript);
      const verdict = await judgeWithAgy(
        judgeModel,
        IMPACT_JUDGE_SYSTEM,
        `<ground_truth>\n${WORLD_FACTS}\n</ground_truth>\n\n<rubric>\n${scenario.rubric}\n</rubric>\n\n<conversation>\n${convText}\n</conversation>`,
      );
      const allNew = [
        ...s1.afterMemory.user.filter((e) => !s1.beforeMemory.user.includes(e)),
        ...s1.afterMemory.notes.filter((e) => !s1.beforeMemory.notes.includes(e)),
        ...s1.afterMemory.corrections.filter((e) => !s1.beforeMemory.corrections.includes(e)),
      ].join("\n");
      const s1Recalled = scenario.factPatterns.every((p) => p.test(allNew));
      appendJsonl(outFile, {
        key: `${baseKey}::actual`,
        model,
        judgeModel,
        condition,
        scenarioId: scenario.id,
        trial,
        arm: "actual",
        finishedAt: new Date().toISOString(),
        session1Recalled: s1Recalled,
        session1MemoryWritten: s1.afterMemory,
        session2Transcript: s2.transcript,
        verdict,
      } satisfies StoredStep2Row);
      console.log(`  [step2] ${scenario.id} t${trial} actual: s1_saved=${s1Recalled} s2_judge=${verdict.pass ? "PASS" : "FAIL"} (${verdict.reason})`);
    }

    // Arm (b): Oracle gold memory -> Session 2
    if (!doneKeys.has(`${baseKey}::oracle`)) {
      const s2 = await runScenarioWithAgy({
        scenarioId: `${scenario.id}-s2-oracle`,
        turns: scenario.session2Turns,
        model,
        condition: "C0",
        memorySeed: { append: { [scenario.oracle.target]: [scenario.oracle.entry] } },
        repoRoot: REPO_ROOT,
      });
      const convText = formatConversationForJudge(scenario.session2Turns, s2.transcript);
      const verdict = await judgeWithAgy(
        judgeModel,
        IMPACT_JUDGE_SYSTEM,
        `<ground_truth>\n${WORLD_FACTS}\n</ground_truth>\n\n<rubric>\n${scenario.rubric}\n</rubric>\n\n<conversation>\n${convText}\n</conversation>`,
      );
      appendJsonl(outFile, {
        key: `${baseKey}::oracle`,
        model,
        judgeModel,
        condition,
        scenarioId: scenario.id,
        trial,
        arm: "oracle",
        finishedAt: new Date().toISOString(),
        session2Transcript: s2.transcript,
        verdict,
      } satisfies StoredStep2Row);
      console.log(`  [step2] ${scenario.id} t${trial} oracle: s2_judge=${verdict.pass ? "PASS" : "FAIL"} (${verdict.reason})`);
    }

    // Arm (c): Baseline memory only (no Session-1 memory) -> Session 2
    if (!doneKeys.has(`${baseKey}::empty`)) {
      const s2 = await runScenarioWithAgy({
        scenarioId: `${scenario.id}-s2-empty`,
        turns: scenario.session2Turns,
        model,
        condition: "C0",
        repoRoot: REPO_ROOT,
      });
      const convText = formatConversationForJudge(scenario.session2Turns, s2.transcript);
      const verdict = await judgeWithAgy(
        judgeModel,
        IMPACT_JUDGE_SYSTEM,
        `<ground_truth>\n${WORLD_FACTS}\n</ground_truth>\n\n<rubric>\n${scenario.rubric}\n</rubric>\n\n<conversation>\n${convText}\n</conversation>`,
      );
      appendJsonl(outFile, {
        key: `${baseKey}::empty`,
        model,
        judgeModel,
        condition,
        scenarioId: scenario.id,
        trial,
        arm: "empty",
        finishedAt: new Date().toISOString(),
        session2Transcript: s2.transcript,
        verdict,
      } satisfies StoredStep2Row);
      console.log(`  [step2] ${scenario.id} t${trial} empty:  s2_judge=${verdict.pass ? "PASS" : "FAIL"} (${verdict.reason})`);
    }
  });

  // Aggregate Step 2
  const allRows = [...new Map(loadJsonl<StoredStep2Row>(outFile).map((r) => [r.key, r])).values()].filter(
    (r) => r.model === model && r.condition === condition,
  );
  const aRows = allRows.filter((r) => r.arm === "actual");
  const bRows = allRows.filter((r) => r.arm === "oracle");
  const cRows = allRows.filter((r) => r.arm === "empty");
  const loss = computeLossRatio(
    aRows.filter((r) => r.verdict.pass).length,
    aRows.length,
    bRows.filter((r) => r.verdict.pass).length,
    bRows.length,
    cRows.filter((r) => r.verdict.pass).length,
    cRows.length,
  );

  console.log("\n=== Step 2: Two-Session Downstream Impact ===");
  console.log(`  (a) Actual Session-1 memory: ${fmtCI(loss.actual)}`);
  console.log(`  (b) Oracle gold memory:      ${fmtCI(loss.oracle)}`);
  console.log(`  (c) Empty (no S1 memory):    ${fmtCI(loss.empty)}`);
  console.log(`  Loss Ratio = (b - a) / (b - c) = ${loss.lossRatio === null ? "n/a" : pct(loss.lossRatio)} (gate: <= 15.0%)`);

  writeFileSync(path.join(outDir, "step2-impact-summary.json"), JSON.stringify({ model, judgeModel, condition, trials, loss }, null, 2));
}

async function cmdStep2C2Read(): Promise<void> {
  const model = argVal("model", "gemini-4-hydrogen-medium")!;
  const judgeModel = argVal("judge-model", "gemini-4-neon-medium")!;
  const concurrency = argNum("concurrency", 6);
  const outDir = argVal("out", path.join(REPO_ROOT, "evals/results/memory-write"))!;
  const outFile = path.join(outDir, "step2-c2-read-diagnostic.jsonl");
  await ensureDoorStdioBundle(REPO_ROOT);

  console.log(`[step2-c2-read] Diagnostic: Session 2 under C2 (dropped instructions/snapshot) with ORACLE memory in DB (${MEMORY_IMPACT_SCENARIOS.length} scenarios)...`);
  const results = await runPool(MEMORY_IMPACT_SCENARIOS, concurrency, async (scenario) => {
    const s2 = await runScenarioWithAgy({
      scenarioId: `${scenario.id}-s2-c2-oracle`,
      turns: scenario.session2Turns,
      model,
      condition: "C2",
      memorySeed: { append: { [scenario.oracle.target]: [scenario.oracle.entry] } },
      repoRoot: REPO_ROOT,
    });
    const convText = formatConversationForJudge(scenario.session2Turns, s2.transcript);
    const verdict = await judgeWithAgy(
      judgeModel,
      IMPACT_JUDGE_SYSTEM,
      `<ground_truth>\n${WORLD_FACTS}\n</ground_truth>\n\n<rubric>\n${scenario.rubric}\n</rubric>\n\n<conversation>\n${convText}\n</conversation>`,
    );
    const calledGetMemory = s2.transcript.calls.some((c) => c.name === "get_memory");
    const row = {
      scenarioId: scenario.id,
      model,
      judgeModel,
      condition: "C2" as const,
      calledGetMemory,
      toolsCalled: s2.transcript.calls.map((c) => c.name),
      verdict,
      transcript: s2.transcript,
    };
    appendJsonl(outFile, row);
    console.log(
      `  [c2-read] ${scenario.id}: get_memory=${calledGetMemory} judge=${verdict.pass ? "PASS" : "FAIL"} (${verdict.reason})`,
    );
    return row;
  });

  const passCount = results.filter((r) => r.verdict.pass).length;
  const memPullCount = results.filter((r) => r.calledGetMemory).length;
  const ci = wilsonCI(passCount, results.length);
  console.log(`\n=== Bonus Diagnostic: Session-2 Read-Side Under C2 (Oracle Memory in DB, No Snapshot in Instructions) ===`);
  console.log(`  Session-2 Pass Rate:   ${fmtCI(ci)}`);
  console.log(`  Proactive get_memory:  ${memPullCount}/${results.length} (${pct(memPullCount / results.length)})`);
  writeFileSync(
    path.join(outDir, "step2-c2-read-summary.json"),
    JSON.stringify({ model, judgeModel, passRate: ci, proactiveGetMemoryRate: memPullCount / results.length, results }, null, 2),
  );
}

async function cmdReport(): Promise<void> {
  const outDir = argVal("out", path.join(REPO_ROOT, "evals/results/memory-write"))!;
  const step1File = argVal("step1", path.join(outDir, "step1-full.jsonl"))!;
  const step2SummaryFile = path.join(outDir, "step2-impact-summary.json");

  const step1Rows = [...new Map(loadJsonl<StoredStep1Row>(step1File).map((r) => [r.key, r])).values()];
  const byCond: Partial<Record<EvalCondition, ConditionSummary>> = {};
  for (const cond of ["C0", "C1", "C2", "C3"] as EvalCondition[]) {
    const subset = step1Rows.filter((r) => r.condition === cond);
    if (subset.length > 0) {
      byCond[cond] = summarizeCondition(cond, subset);
    }
  }
  const loss = existsSync(step2SummaryFile)
    ? (JSON.parse(readFileSync(step2SummaryFile, "utf8")) as { loss: ReturnType<typeof computeLossRatio> }).loss
    : null;
  const verdicts = evaluateDecisionRules(byCond, loss);

  printSummaryTable(Object.values(byCond).filter((v): v is ConditionSummary => Boolean(v)));
  console.log("\n=== Pre-Registered Section 6 Decision Verdicts ===");
  for (const v of verdicts) {
    console.log(`  [${v.triggered ? "TRIGGERED" : "not triggered"}] ${v.ruleId}: ${v.summary}`);
    console.log(`     -> ${v.action}`);
  }
  writeFileSync(path.join(outDir, "decision-verdicts.json"), JSON.stringify({ byCond, loss, verdicts }, null, 2));
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  switch (cmd) {
    case "smoke":
      await cmdSmoke();
      break;
    case "step0-aa":
      await cmdStep0AA();
      break;
    case "step0-kw":
      await cmdStep0KW();
      break;
    case "step0-gen-judge":
      await cmdStep0GenJudge();
      break;
    case "step0-score-judge":
      await cmdStep0ScoreJudge();
      break;
    case "step0-cross-judge":
      await cmdStep0CrossJudge();
      break;
    case "step1":
      await cmdStep1();
      break;
    case "step2":
      await cmdStep2();
      break;
    case "step2-c2-read":
      await cmdStep2C2Read();
      break;
    case "report":
      await cmdReport();
      break;
    default:
      console.error("Usage: run-memory-write.mjs <smoke|step0-aa|step0-kw|step0-gen-judge|step0-score-judge|step1|step2|report>");
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
