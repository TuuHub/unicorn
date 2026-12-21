import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
// @ts-expect-error: a plain JS script without type declarations.
import { OUT, skillModule } from "../scripts/build-skill.mjs";

it("serves the skill the plugin ships: run `npm run skill:build` after editing SKILL.md", () => {
  expect(readFileSync(OUT, "utf8")).toBe(skillModule());
});
