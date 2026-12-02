// Layer 2 of the eval workflow: a real model answering students through the door.
// `npm run eval:agent`. Needs ANTHROPIC_API_KEY (or any credential the Anthropic SDK resolves);
// skipped without one. Spends real tokens: see evals/README.md for the cost of a run.
//
//   EVAL_MODEL         model under test               (default claude-opus-5-5)
//   EVAL_EFFORT        its effort                     (default medium)
//   EVAL_JUDGE_MODEL   model that reads the rubrics   (default claude-opus-5-5)
//   EVAL_TRIALS        runs per scenario              (default 1)
//   EVAL_ONLY          comma-separated scenario ids or categories to run
//   EVAL_MIN_PASS      a scenario fails the job below this pass rate (default 0.5)
//   EVAL_BASELINE      report.json to compare with    (default evals/baseline.json)
//   EVAL_OUT           where reports go               (default evals/results/<timestamp>)

import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { afterAll, describe, expect, it } from "vitest";
import { SOUL } from "../src/soul.generated";
import { grade } from "./agent/grade";
import { loadBaseline, sumUsage, writeReport, type RunReport, type ScenarioResult, type TrialResult } from "./agent/report";
import { configFromEnv, runScenario } from "./agent/runner";
import { AGENT_SCENARIOS } from "./cases/agent";

const hasCredential = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.EVAL_FORCE);
const config = configFromEnv();
const judgeModel = process.env.EVAL_JUDGE_MODEL || "claude-opus-5-5";
const trials = Math.max(1, Number(process.env.EVAL_TRIALS || 1));
const minPass = Number(process.env.EVAL_MIN_PASS ?? 0.5);
const only = (process.env.EVAL_ONLY ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
const startedAt = new Date().toISOString();
const outDir = process.env.EVAL_OUT || path.join("evals", "results", startedAt.replace(/[:.]/g, "-"));

const scenarios = AGENT_SCENARIOS.filter(
  (scenario) => only.length === 0 || only.includes(scenario.id) || only.includes(scenario.category),
);
const results: ScenarioResult[] = [];

describe.skipIf(!hasCredential)("agent", () => {
  const client = new Anthropic({ maxRetries: 4 });

  for (const scenario of scenarios) {
    it(scenario.id, async () => {
      const runs: TrialResult[] = [];
      for (let trial = 0; trial < trials; trial += 1) {
        runs.push(
          await runScenario(client, scenario, config, async (world, transcript) => ({
            transcript,
            grade: await grade(client, judgeModel, scenario, transcript, world),
          })),
        );
      }
      const passRate = runs.filter((run) => run.grade.pass).length / runs.length;
      results.push({ id: scenario.id, category: scenario.category, trials: runs, passRate });

      const failures = runs
        .flatMap((run) => [
          ...run.grade.checks.filter((check) => !check.pass).map((check) => `${check.name}${check.detail ? ` (${check.detail})` : ""}`),
          ...(run.grade.judge && !run.grade.judge.pass ? [`judge: ${run.grade.judge.reason}`] : []),
        ])
        .join("\n");
      expect(passRate, failures).toBeGreaterThanOrEqual(minPass);
    });
  }

  afterAll(() => {
    if (results.length === 0) {
      return;
    }
    const order = new Map(scenarios.map((scenario, index) => [scenario.id, index]));
    results.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
    const allTrials = results.flatMap((result) => result.trials);
    const report: RunReport = {
      startedAt,
      model: config.model,
      judgeModel,
      effort: config.effort,
      trials,
      soulSha: createHash("sha256").update(SOUL).digest("hex").slice(0, 12),
      passRate: allTrials.filter((trial) => trial.grade.pass).length / allTrials.length,
      briefsPulledRate: allTrials.filter((trial) => trial.grade.pulledBriefs).length / allTrials.length,
      usage: sumUsage(allTrials.map((trial) => trial.transcript.usage)),
      scenarios: results,
    };
    const baseline = loadBaseline(process.env.EVAL_BASELINE || path.join("evals", "baseline.json"));
    const written = writeReport(outDir, report, baseline);
    console.log(`\nagent eval: ${Math.round(report.passRate * 100)}% passed; report at ${written.markdown}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, readFileSync(written.markdown, "utf8"));
    }
  });
});
