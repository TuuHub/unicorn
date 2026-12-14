// Pass rates with their uncertainty, for the agent eval report (cli-runner.ts).
//
// A scenario's pass rate gets a Wilson 95% interval, which stays inside [0, 1] and is honest at
// 0/10 and 10/10. An arm's score is the mean of its scenario pass rates (each scenario counts the
// same however many runs it has), with a normal 95% interval from the per-scenario variances. The
// difference between two arms gets the same, so a gap is read against its own noise.

export interface Row {
  arm: string;
  id: string;
  category: string;
  trial: number;
  pass: boolean;
  checksPass: boolean;
  judgePass: boolean | null;
  failed: string[];
  judgeReason: string | null;
  tools: string[];
  toolErrors: number;
  /** ToolSearch calls (deferred and crowded arms only). */
  toolSearches?: number;
  cost: number;
  judgeCost: number;
  durationMs: number;
  answer: string;
  error: string | null;
}

export interface Cell {
  passes: number;
  runs: number;
  rate: number;
  low: number;
  high: number;
}

export interface ArmSummary {
  arm: string;
  score: number;
  /** Half-width of the 95% interval on `score`. */
  margin: number;
  runs: number;
  agentCost: number;
  judgeCost: number;
  /** Agent + judge cost of one run of every scenario, averaged over trials. */
  costPerRound: number;
  agentPerRound: number;
  judgePerRound: number;
  meanCalls: number;
  /** Runs that called another server's tool ("<server>:<tool>"), crowded arms only. */
  strayRuns: number;
  meanToolSearches: number;
  harnessErrors: number;
}

export interface Summary {
  arms: ArmSummary[];
  cells: Record<string, Record<string, Cell>>;
  /** Scenarios no arm passed even once. */
  failEverywhere: string[];
  /** Score differences against the first arm, with 95% margins. */
  deltas: Array<{ arm: string; vs: string; delta: number; margin: number }>;
  /** A few failure reasons per failing cell. */
  reasons: Record<string, Record<string, string[]>>;
}

const Z = 1.96;

export function wilson(passes: number, runs: number): { low: number; high: number } {
  if (runs === 0) return { low: 0, high: 1 };
  const p = passes / runs;
  const denominator = 1 + (Z * Z) / runs;
  const centre = (p + (Z * Z) / (2 * runs)) / denominator;
  const half = (Z * Math.sqrt((p * (1 - p)) / runs + (Z * Z) / (4 * runs * runs))) / denominator;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

/** Mean of scenario rates and the variance of that mean (binomial per scenario). */
function meanAndVariance(cells: Cell[]): { mean: number; variance: number } {
  const present = cells.filter((cell) => cell.runs > 0);
  if (present.length === 0) return { mean: 0, variance: 0 };
  const k = present.length;
  const mean = present.reduce((sum, cell) => sum + cell.rate, 0) / k;
  // A 0/n or n/n cell has zero sample variance; use a floor of one half-success so a perfect or
  // hopeless scenario still carries the uncertainty its run count leaves.
  const variance = present.reduce((sum, cell) => {
    const p = Math.min(Math.max(cell.rate, 0.5 / cell.runs), 1 - 0.5 / cell.runs);
    return sum + (p * (1 - p)) / cell.runs;
  }, 0) / (k * k);
  return { mean, variance };
}

export function summarise(rows: Row[], arms: string[], scenarios: string[]): Summary {
  const cells: Summary["cells"] = {};
  const reasons: Summary["reasons"] = {};
  for (const id of scenarios) {
    cells[id] = {};
    reasons[id] = {};
    for (const arm of arms) {
      const mine = rows.filter((row) => row.id === id && row.arm === arm);
      const passes = mine.filter((row) => row.pass).length;
      cells[id]![arm] = { passes, runs: mine.length, rate: mine.length ? passes / mine.length : 0, ...wilson(passes, mine.length) };
      const why = mine.filter((row) => !row.pass).map((row) => row.error ?? (row.failed.length ? row.failed.join("; ") : row.judgeReason ?? "failed"));
      if (why.length) reasons[id]![arm] = [...new Set(why)].slice(0, 3);
    }
  }
  const stats = new Map(arms.map((arm) => [arm, meanAndVariance(scenarios.map((id) => cells[id]![arm]!))]));
  const summaries = arms.map((arm) => {
    const mine = rows.filter((row) => row.arm === arm && scenarios.includes(row.id));
    const { mean, variance } = stats.get(arm)!;
    const agentCost = mine.reduce((sum, row) => sum + row.cost, 0);
    const judgeCost = mine.reduce((sum, row) => sum + row.judgeCost, 0);
    const trials = mine.length / Math.max(1, scenarios.length);
    return {
      arm,
      score: mean,
      margin: Z * Math.sqrt(variance),
      runs: mine.length,
      agentCost,
      judgeCost,
      costPerRound: trials > 0 ? (agentCost + judgeCost) / trials : 0,
      agentPerRound: trials > 0 ? agentCost / trials : 0,
      judgePerRound: trials > 0 ? judgeCost / trials : 0,
      meanCalls: mine.length ? mine.reduce((sum, row) => sum + row.tools.length, 0) / mine.length : 0,
      strayRuns: mine.filter((row) => row.tools.some((tool) => /^(moodle|edstem|ontrack):/.test(tool))).length,
      meanToolSearches: mine.length ? mine.reduce((sum, row) => sum + (row.toolSearches ?? 0), 0) / mine.length : 0,
      harnessErrors: mine.filter((row) => row.error).length,
    };
  });
  const first = arms[0]!;
  const deltas = arms.slice(1).map((arm) => {
    const a = stats.get(arm)!;
    const b = stats.get(first)!;
    return { arm, vs: first, delta: a.mean - b.mean, margin: Z * Math.sqrt(a.variance + b.variance) };
  });
  const failEverywhere = scenarios.filter((id) => arms.every((arm) => cells[id]![arm]!.runs > 0 && cells[id]![arm]!.passes === 0));
  return { arms: summaries, cells, failEverywhere, deltas, reasons };
}

const pct = (value: number) => `${Math.round(value * 100)}%`;
const pts = (value: number) => `${value >= 0 ? "+" : "−"}${Math.abs(Math.round(value * 100))}`;

export function renderStatsReport(
  summary: Summary,
  options: {
    trials: number;
    judge: string;
    baseline?: { cells?: Summary["cells"] };
    selfTest?: { agreed: number; total: number; misses: Array<{ scenario: string; expected: boolean; why: string; reason: string }> };
  },
): string {
  const arms = summary.arms.map((arm) => arm.arm);
  const self = options.selfTest;
  const lines = [
    "## Agent eval",
    "",
    `${options.trials} trials per scenario and arm; judge ${options.judge}. Score is the mean scenario pass rate with its 95% interval.`,
    ...(self
      ? [
          "",
          `Judge self-test: agrees on ${self.agreed} of ${self.total} answers with known verdicts.`,
          ...self.misses.map((miss) => `- ${miss.scenario}, expected ${miss.expected ? "pass" : "fail"} (${miss.why}): ${miss.reason.replace(/\n/g, " ").slice(0, 200)}`),
        ]
      : []),
    "",
    "| Arm | Score | Runs | Calls/run | ToolSearch/run | Runs that strayed | Cost per round (agent + judge) | Harness errors |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...summary.arms.map((arm) =>
      `| ${arm.arm} | ${pct(arm.score)} ± ${Math.round(arm.margin * 100)} | ${arm.runs} | ${arm.meanCalls.toFixed(1)} | ${arm.meanToolSearches.toFixed(1)} | ${arm.strayRuns} | $${arm.costPerRound.toFixed(2)} ($${arm.agentPerRound.toFixed(2)} + $${arm.judgePerRound.toFixed(2)}) | ${arm.harnessErrors} |`,
    ),
  ];
  if (summary.deltas.length) {
    lines.push("", ...summary.deltas.map((d) =>
      `- ${d.arm} vs ${d.vs}: ${pts(d.delta)} points ± ${Math.round(d.margin * 100)}${Math.abs(d.delta) <= d.margin ? " (within noise)" : ""}`,
    ));
  }
  lines.push(
    "",
    summary.failEverywhere.length
      ? `**Fails in every arm:** ${summary.failEverywhere.join(", ")}`
      : "No scenario fails in every arm.",
    "",
    `| Scenario | ${arms.join(" | ")} |`,
    `| --- | ${arms.map(() => "---").join(" | ")} |`,
  );
  for (const [id, byArm] of Object.entries(summary.cells)) {
    const cells = arms.map((arm) => {
      const cell = byArm[arm]!;
      const before = options.baseline?.cells?.[id]?.[arm];
      const drop = before && before.runs > 0 && cell.high < before.rate ? " ⬇" : "";
      return `${cell.passes}/${cell.runs} (${pct(cell.low)}–${pct(cell.high)})${drop}`;
    });
    lines.push(`| ${id} | ${cells.join(" | ")} |`);
  }
  const failing = Object.entries(summary.reasons).filter(([, byArm]) => Object.keys(byArm).length);
  if (failing.length) {
    lines.push("", "<details><summary>Why runs failed (up to three distinct reasons per cell)</summary>", "");
    for (const [id, byArm] of failing) {
      lines.push(`**${id}**`);
      for (const [arm, why] of Object.entries(byArm)) for (const reason of why) lines.push(`- ${arm}: ${reason.replace(/\n/g, " ").slice(0, 300)}`);
      lines.push("");
    }
    lines.push("</details>");
  }
  return `${lines.join("\n")}\n`;
}
