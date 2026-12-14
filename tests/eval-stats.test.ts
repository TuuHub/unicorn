import { describe, expect, it } from "vitest";
import { summarise, wilson, type Row } from "../evals/agent/stats";

const row = (arm: string, id: string, pass: boolean, trial: number): Row => ({
  arm, id, category: "retrieval", trial, pass, checksPass: pass, judgePass: null, failed: pass ? [] : ["x"], judgeReason: null,
  tools: ["upcoming"], toolErrors: 0, cost: 0.01, judgeCost: 0.005, durationMs: 1, answer: "", error: null,
});

describe("agent eval statistics", () => {
  it("gives Wilson intervals that stay inside [0, 1]", () => {
    expect(wilson(0, 10).low).toBe(0);
    expect(wilson(10, 10).high).toBe(1);
    const mid = wilson(7, 10);
    expect(mid.low).toBeCloseTo(0.397, 2);
    expect(mid.high).toBeCloseTo(0.892, 2);
  });

  it("scores arms by mean scenario rate, flags scenarios no arm passes, and prices a round", () => {
    const rows: Row[] = [];
    for (let t = 0; t < 10; t += 1) {
      rows.push(row("a", "s1", true, t), row("a", "s2", t < 5, t), row("a", "dead", false, t));
      rows.push(row("b", "s1", true, t), row("b", "s2", t < 8, t), row("b", "dead", false, t));
    }
    const summary = summarise(rows, ["a", "b"], ["s1", "s2", "dead"]);
    expect(summary.arms[0]!.score).toBeCloseTo(0.5, 5);
    expect(summary.arms[1]!.score).toBeCloseTo(0.6, 5);
    expect(summary.arms[0]!.costPerRound).toBeCloseTo(0.045, 5);
    expect(summary.failEverywhere).toEqual(["dead"]);
    expect(summary.deltas[0]!.delta).toBeCloseTo(0.1, 5);
    expect(summary.deltas[0]!.margin).toBeGreaterThan(0.1);
  });
});
