// Writes a run's results as JSON (for diffing and for the next run's baseline) and Markdown (for
// people and for the GitHub job summary), and compares pass rates with a baseline run.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import type { AgentScenario } from "../cases/agent";
import type { Grade } from "./grade";
import type { Transcript, Usage } from "./runner";

export interface TrialResult {
  transcript: Transcript;
  grade: Grade;
}

export interface ScenarioResult {
  id: string;
  category: AgentScenario["category"];
  trials: TrialResult[];
  passRate: number;
}

export interface RunReport {
  startedAt: string;
  model: string;
  judgeModel: string;
  effort: string;
  trials: number;
  soulSha: string;
  passRate: number;
  briefsPulledRate: number;
  usage: Usage;
  scenarios: ScenarioResult[];
}

// $ per million tokens; used only to print an estimate.
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
};

export function estimateCost(model: string, usage: Usage): number | null {
  const price = PRICES[model];
  if (!price) {
    return null;
  }
  const writes = usage.cacheWriteTokens * price.input * 1.25;
  return (usage.inputTokens * price.input + writes + usage.cacheReadTokens * price.cacheRead + usage.outputTokens * price.output) / 1_000_000;
}

export function sumUsage(usages: Usage[]): Usage {
  return usages.reduce(
    (total, usage) => ({
      inputTokens: total.inputTokens + usage.inputTokens,
      outputTokens: total.outputTokens + usage.outputTokens,
      cacheReadTokens: total.cacheReadTokens + usage.cacheReadTokens,
      cacheWriteTokens: total.cacheWriteTokens + usage.cacheWriteTokens,
    }),
    { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  );
}

function percent(rate: number): string {
  return `${Math.round(rate * 100)}%`;
}

export function loadBaseline(file: string): RunReport | null {
  if (!existsSync(file)) {
    return null;
  }
  return JSON.parse(readFileSync(file, "utf8")) as RunReport;
}

export function renderMarkdown(report: RunReport, baseline: RunReport | null): string {
  const before = new Map(baseline?.scenarios.map((scenario) => [scenario.id, scenario.passRate]) ?? []);
  const cost = estimateCost(report.model, report.usage);
  const lines = [
    `# unicorn agent eval`,
    "",
    `**${percent(report.passRate)}** of runs passed${baseline ? ` (baseline ${percent(baseline.passRate)})` : ""}. ` +
      `Model \`${report.model}\` at effort \`${report.effort}\`, judge \`${report.judgeModel}\`, ${report.trials} trial(s) per scenario, SOUL.md \`${report.soulSha}\`.`,
    "",
    `Pulled briefs before answering (SOUL.md session start): ${percent(report.briefsPulledRate)} of runs.`,
    `Tokens: ${report.usage.inputTokens} in, ${report.usage.cacheReadTokens} cached, ${report.usage.outputTokens} out` +
      (cost === null ? "." : `, about $${cost.toFixed(2)} for the agent (judge not included).`),
    "",
    "| Scenario | Category | Pass | Baseline | Failed checks |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const scenario of report.scenarios) {
    const failed = new Set<string>();
    for (const trial of scenario.trials) {
      trial.grade.checks.filter((check) => !check.pass).forEach((check) => failed.add(check.name));
      if (trial.grade.judge && !trial.grade.judge.pass) {
        failed.add(`judge: ${trial.grade.judge.reason}`);
      }
    }
    const previous = before.get(scenario.id);
    const marker = previous !== undefined && scenario.passRate < previous ? " ⬇" : "";
    lines.push(
      `| ${scenario.id} | ${scenario.category} | ${percent(scenario.passRate)}${marker} | ${previous === undefined ? "–" : percent(previous)} | ${[...failed].join("; ").replace(/\|/g, "\\|") || ""} |`,
    );
  }
  return lines.join("\n") + "\n";
}

export function writeReport(dir: string, report: RunReport, baseline: RunReport | null): { json: string; markdown: string } {
  mkdirSync(dir, { recursive: true });
  const json = path.join(dir, "report.json");
  const markdown = path.join(dir, "report.md");
  writeFileSync(json, JSON.stringify(report, (_key, value) => (value instanceof RegExp ? String(value) : value), 2));
  writeFileSync(markdown, renderMarkdown(report, baseline));
  return { json, markdown };
}
