import { describe, expect, it } from "vitest";
import { unitName } from "../src/panel-campus";

describe("unitName", () => {
  it("drops the code and the term the unit page already shows", () => {
    expect(unitName("FIT3171 Databases - S2 2026", "FIT3171", "S2 2026")).toBe("Databases");
    expect(unitName("FIT3171 Databases", "FIT3171", "S2 2026")).toBe("Databases");
    expect(unitName("MAT1830: Discrete maths (S2 2026)", "MAT1830", "S2 2026")).toBe("Discrete maths");
  });

  it("leaves nothing when the title is only the code", () => {
    expect(unitName("FIT3171", "FIT3171", null)).toBe("");
    expect(unitName(null, "FIT3171", null)).toBe("");
  });
});
