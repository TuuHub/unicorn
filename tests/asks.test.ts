import { describe, expect, it } from "vitest";
import { askLibrary, decomposePrompt, playbookAsks } from "../src/asks";
import { PLAYBOOKS } from "../src/playbooks";

const CTX = { today: "2026-12-11", courses: ["FIT2004", "FIT3171"] };

describe("panel prompts", () => {
  it("give every playbook a full prompt that names Unicorn, the playbook, a fallback and the date", () => {
    const asks = playbookAsks(CTX);
    for (const pb of PLAYBOOKS) {
      const ask = asks[pb.id];
      expect(ask, pb.id).toBeDefined();
      expect(ask!.prompt).toContain("Unicorn connector");
      expect(ask!.prompt).toContain(`"${pb.id}"`);
      expect(ask!.prompt).toContain("2026-12-11");
      expect(ask!.prompt.length).toBeGreaterThan(ask!.label.length * 4);
    }
    expect(asks["catch-up"]!.prompt).toContain("FIT2004, FIT3171");
    expect(asks["catch-up"]!.prompt).toContain("changes_since");
  });

  it("are found by the line on the chip, and a specific assignment gets its own", () => {
    const library = askLibrary(CTX);
    expect(library["Catch me up."]).toContain("Act now");
    expect(library["Catch me up."]).toContain("five short lines");
    expect(library["Plan my week."]).toContain("save_plan");
    expect(library["Find out who teaches each of my units and how to contact them."]).toContain('kind "staff"');
    const one = decomposePrompt({ course: "FIT2004", title: "Assignment 2", dueAt: "2026-12-13T13:00:00Z", ref: "campus-moodle:42" }, CTX);
    expect(one).toContain("Break FIT2004 Assignment 2 (due 2026-12-13) into daily tasks.");
    expect(one).toContain("campus-moodle:42");
  });
});
