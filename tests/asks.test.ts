import { describe, expect, it } from "vitest";
import { askLibrary, catchUpAsk, decomposeAsk, planAsk } from "../src/asks";

const CTX = { today: "2026-12-11", courses: ["FIT2004", "FIT3171"] };

describe("panel prompts", () => {
  it("each name the connector, the date and what not to do, whatever app they open in", () => {
    for (const [label, prompt] of Object.entries(askLibrary(CTX))) {
      expect(prompt, label).toContain("Unicorn connector");
      expect(prompt, label).toContain("2026-12-11");
      expect(prompt.length, label).toBeGreaterThan(label.length * 4);
    }
    expect(catchUpAsk(CTX).prompt).toContain("FIT2004, FIT3171");
  });

  it("keep a plan on /me only once the student says yes", () => {
    for (const ask of [planAsk(CTX), decomposeAsk(null, CTX)]) {
      expect(ask.prompt).toContain("ask me whether to keep it");
      expect(ask.prompt).toContain("Only if I say yes");
      expect(ask.prompt).toContain('/me, section "This week"');
    }
  });

  it("name the assessment when the Overview knows which one", () => {
    const ask = decomposeAsk({ course: "FIT2004", title: "Assignment 2", dueAt: "2026-12-13T13:00:00Z" }, CTX);
    expect(ask.label).toBe("Break FIT2004 Assignment 2 into daily tasks.");
    expect(ask.prompt).toContain("Break FIT2004 Assignment 2 (due 2026-12-13) into daily tasks.");
    expect(ask.prompt).toContain("start at /FIT2004");
  });
});
