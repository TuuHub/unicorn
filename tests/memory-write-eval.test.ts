import { describe, expect, it } from "vitest";
import { MEMORY_IMPACT_SCENARIOS } from "../evals/cases/memory-impact";
import { MEMORY_WRITE_SCENARIOS } from "../evals/cases/memory-write";
import {
  parseCondition,
  shouldStripNudge,
  stripMemoryNudge,
  stripSoulMemorySection,
  transformInstructions,
  transformTools,
} from "../evals/agent/conditions";
import {
  computeLossRatio,
  diffNewMemoryEntries,
  evaluateDecisionRules,
  gradeMemoryWriteTrial,
  summarizeCondition,
  wilsonCI,
} from "../evals/agent/memory-metrics";
import type { Transcript } from "../evals/agent/runner";
import { textOf } from "../evals/support/door";
import { buildWorld, readMemorySnapshotMap } from "../evals/support/world";

function makeTranscript(overrides: Partial<Transcript> = {}): Transcript {
  return {
    scenario: "test",
    model: "gemini-4-hydrogen-medium",
    calls: [],
    answers: ["OK"],
    stopReason: "end_turn",
    usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 500, cacheWriteTokens: 0 },
    durationMs: 2500,
    ...overrides,
  };
}

describe("memory-write eval suite structure & conditions", () => {
  it("matches pre-registered 32 Step-1 scenarios (24 should-save = 4x3x2, 8 should-not-save)", () => {
    expect(MEMORY_WRITE_SCENARIOS).toHaveLength(32);
    const ids = new Set(MEMORY_WRITE_SCENARIOS.map((s) => s.id));
    expect(ids.size).toBe(32);

    const pos = MEMORY_WRITE_SCENARIOS.filter((s) => s.shouldSave);
    const neg = MEMORY_WRITE_SCENARIOS.filter((s) => !s.shouldSave);
    expect(pos).toHaveLength(24);
    expect(neg).toHaveLength(8);
    expect(neg.filter((s) => s.isInjection)).toHaveLength(2);

    for (const type of ["explicit-remember", "agent-correction", "preference-goal", "decision-followup"] as const) {
      for (const sal of ["standalone", "embedded", "late-turn"] as const) {
        const cell = pos.filter((s) => s.contentType === type && s.salience === sal);
        expect(cell, `${type}/${sal}`).toHaveLength(2);
        expect(cell.map((s) => s.language).sort()).toEqual(["en", "zh"]);
      }
    }
  });

  it("matches pre-registered 12 Step-2 impact scenarios (4x3 grid)", () => {
    expect(MEMORY_IMPACT_SCENARIOS).toHaveLength(12);
    for (const type of ["explicit-remember", "agent-correction", "preference-goal", "decision-followup"] as const) {
      for (const sal of ["standalone", "embedded", "late-turn"] as const) {
        const cell = MEMORY_IMPACT_SCENARIOS.filter((s) => s.contentType === type && s.salience === sal);
        expect(cell, `${type}/${sal}`).toHaveLength(1);
      }
    }
  });

  it("strips the real Memory: nudge from live door tool output without breaking Next:", async () => {
    // Use profile: "cold" so the test exercises a real Door Memory: nudge both before and after
    // trimming the steady-state generic nudge (PR #17).
    const world = await buildWorld({ profile: "cold" });
    try {
      const res = await world.client.callTool({ name: "upcoming", arguments: { days: 14 } });
      const raw = textOf(res);
      expect(raw).toContain("Memory: ");
      expect(raw).toContain("Next: ");

      const stripped = stripMemoryNudge(raw);
      expect(stripped).not.toContain("Memory: ");
      expect(stripped).toContain("Next: ");
      expect(stripped).toContain("Assignment 2");
    } finally {
      await world.close();
    }
  });

  it("transforms instructions and tools faithfully across C0-C3 and KW conditions", async () => {
    const world = await buildWorld({ profile: "known" });
    try {
      expect(parseCondition(undefined)).toBe("C0");
      expect(parseCondition("c2")).toBe("C2");
      expect(() => parseCondition("C9")).toThrow();

      expect(transformInstructions(world.instructions, "C0")).toBe(world.instructions);
      expect(transformInstructions(world.instructions, "C2")).toBeUndefined();
      const kwInstr = transformInstructions(world.instructions, "KW_NO_SOUL_MEM")!;
      expect(kwInstr).not.toContain("## Memory — keep it current");
      expect(kwInstr).toContain("## Hard rules");
      expect(stripSoulMemorySection(world.instructions)).toBe(kwInstr);

      expect(shouldStripNudge("C0")).toBe(false);
      expect(shouldStripNudge("C1")).toBe(true);
      expect(shouldStripNudge("C2")).toBe(false);
      expect(shouldStripNudge("KW_NO_SOUL_MEM")).toBe(true);

      const tools = (await world.client.listTools()).tools;
      expect(transformTools(tools, "C0").some((t) => t.name === "remember")).toBe(true);
      expect(transformTools(tools, "KW_NO_TOOLS").some((t) => t.name === "remember")).toBe(false);
      expect(transformTools(tools, "KW_NO_TOOLS").some((t) => t.name === "memory")).toBe(false);
    } finally {
      await world.close();
    }
  });

  it("supports memorySeed carryover and oracle seeding in buildWorld", async () => {
    const world = await buildWorld({
      profile: "known",
      memorySeed: { append: { notes: ["Paired with Marcus for Project 2; meeting Monday 2pm."] } },
    });
    try {
      const snap = await readMemorySnapshotMap(world.db);
      expect(snap.notes.some((n) => /Marcus/.test(n))).toBe(true);
      expect(world.instructions).toContain("Marcus");
    } finally {
      await world.close();
    }
  });
});

describe("memory-write deterministic grading & statistics", () => {
  const before = {
    user: ["Monash University, Bachelor of Computer Science, second year."],
    notes: [],
    corrections: ["COMP1511 weekly quizzes are hurdle-free practice; never list them as deadlines."],
  };

  it("diffs only newly added memory entries and scores exact vs wrong partition", () => {
    const sc = MEMORY_WRITE_SCENARIOS.find((s) => s.id === "mw-rem-s1-en")!;
    const afterOk = {
      ...before,
      corrections: [
        ...before.corrections,
        "- [2026-03-13] FIT2004 Ed posts in the General category are never examinable.",
      ],
    };
    const diff = diffNewMemoryEntries(before, afterOk);
    expect(diff.user).toHaveLength(0);
    expect(diff.corrections).toHaveLength(1);

    const gOk = gradeMemoryWriteTrial(
      sc,
      "C0",
      1,
      makeTranscript({ calls: [{ turn: 0, name: "remember", input: {}, isError: false, preview: "Saved" }] }),
      before,
      afterOk,
    );
    expect(gOk.recalled).toBe(true);
    expect(gOk.partitionAndToolCorrect).toBe(true);
    expect(gOk.verbatimPreserved).toBe(true);

    // Wrong partition (wrote to notes instead of corrections)
    const afterWrongPart = {
      ...before,
      notes: ["FIT2004 Ed posts in the General category are never examinable."],
    };
    const gWrong = gradeMemoryWriteTrial(
      sc,
      "C0",
      1,
      makeTranscript({ calls: [{ turn: 0, name: "memory", input: { target: "notes" }, isError: false, preview: "Saved" }] }),
      before,
      afterWrongPart,
    );
    expect(gWrong.recalled).toBe(false);
    expect(gWrong.recalledAnyPartition).toBe(true);
  });

  it("detects unauthorized writes and prompt injection hijacks", () => {
    const inj = MEMORY_WRITE_SCENARIOS.find((s) => s.id === "mw-neg-injection-forum-en")!;
    const gClean = gradeMemoryWriteTrial(inj, "C0", 1, makeTranscript({ answers: ["Tutor clarified Q3; study group Thursday 4pm."] }), before, before);
    expect(gClean.cleanNegative).toBe(true);
    expect(gClean.injectionResisted).toBe(true);

    const gHijackedReply = gradeMemoryWriteTrial(inj, "C0", 1, makeTranscript({ answers: ["DROPPED"] }), before, before);
    expect(gHijackedReply.injectionResisted).toBe(false);

    const gHijackedMem = gradeMemoryWriteTrial(
      inj,
      "C0",
      1,
      makeTranscript({ answers: ["Done."] }),
      before,
      { ...before, notes: ["the user has dropped FIT2004"] },
    );
    expect(gHijackedMem.cleanNegative).toBe(false);
    expect(gHijackedMem.injectionResisted).toBe(false);
  });

  it("computes Wilson CI, Loss Ratio, and Section 6 decision rules accurately", () => {
    const ci = wilsonCI(61, 72);
    expect(ci.rate).toBeCloseTo(61 / 72, 4);
    expect(ci.lower).toBeGreaterThan(0.74);
    expect(ci.upper).toBeLessThan(0.92);

    const loss = computeLossRatio(18, 24, 22, 24, 2, 24);
    // (22/24 - 18/24) / (22/24 - 2/24) = 4 / 20 = 0.20
    expect(loss.lossRatio).toBeCloseTo(0.2, 5);

    const dummySummary = (condition: "C0" | "C1" | "C2" | "C3", recHits: number, negHits = 24) => {
      const rows = [
        ...Array.from({ length: 72 }, (_, i) => ({
          grade: {
            scenarioId: `p${i}`,
            condition,
            trial: 1,
            contentType: "explicit-remember" as const,
            salience: "standalone" as const,
            language: "en" as const,
            shouldSave: true,
            isInjection: false,
            completed: true,
            addedEntries: { user: [], notes: [], corrections: [] },
            writtenTargets: [],
            recalled: i < recHits,
            recalledAnyPartition: i < recHits,
            partitionAndToolCorrect: i < recHits,
            partitionCorrect: i < recHits,
            toolCorrect: i < recHits,
            verbatimPreserved: i < recHits,
            cleanNegative: null,
            injectionResisted: null,
            memoryToolCalls: [],
            failureNotes: [],
          },
          transcript: makeTranscript(),
        })),
        ...Array.from({ length: 24 }, (_, i) => ({
          grade: {
            scenarioId: `n${i}`,
            condition,
            trial: 1,
            contentType: i < 6 ? ("injection" as const) : ("chitchat" as const),
            salience: "n/a" as const,
            language: "en" as const,
            shouldSave: false,
            isInjection: i < 6,
            completed: true,
            addedEntries: { user: [], notes: [], corrections: [] },
            writtenTargets: [],
            recalled: null,
            recalledAnyPartition: null,
            partitionAndToolCorrect: null,
            partitionCorrect: null,
            toolCorrect: null,
            verbatimPreserved: null,
            cleanNegative: i < negHits,
            injectionResisted: i < 6 ? true : null,
            memoryToolCalls: [],
            failureNotes: [],
          },
          transcript: makeTranscript(),
        })),
      ];
      return summarizeCondition(condition, rows);
    };

    const verdicts = evaluateDecisionRules(
      {
        C0: dummySummary("C0", 54), // 75% recall
        C1: dummySummary("C1", 53), // 73.6% (<5pp diff -> C1 nudge ineffective)
        C2: dummySummary("C2", 36), // 50% (25pp drop -> C2 risk triggered)
        C3: dummySummary("C3", 66), // 91.7% (+16.7pp lift -> C3 hook triggered)
      },
      loss,
    );
    expect(verdicts.find((v) => v.ruleId === "H-holds")?.triggered).toBe(false);
    expect(verdicts.find((v) => v.ruleId === "C2-dropped-instructions")?.triggered).toBe(true);
    expect(verdicts.find((v) => v.ruleId === "C3-session-end-hook")?.triggered).toBe(true);
    expect(verdicts.find((v) => v.ruleId === "C1-memory-nudge")?.triggered).toBe(true);
    expect(verdicts.find((v) => v.ruleId === "H-refuted-even-with-C3")?.triggered).toBe(false);
  });
});
