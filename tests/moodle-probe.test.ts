import { describe, expect, it } from "vitest";
import { MoodleProbeError, parseSesskey } from "../src/moodle-probe";

describe("parseSesskey", () => {
  it("extracts the Moodle page context sesskey", () => {
    expect(parseSesskey('<script>M.cfg = {"sesskey":"fresh-key"};</script>')).toBe("fresh-key");
  });

  it("fails when the dashboard is not authenticated", () => {
    expect(() => parseSesskey("<html>Login</html>")).toThrowError(MoodleProbeError);
  });
});
