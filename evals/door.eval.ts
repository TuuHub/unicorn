// Layer 1 of the eval workflow: deterministic door checks. `npm run eval`.
//
// Every case in evals/cases/door.ts calls the real door over the real schema, seeded with the
// eval world, and checks what a correct answer to the student's question must contain. These
// catch retrieval regressions (a missing item, a wrong order, a lost before/after) that unit
// tests with fake repositories cannot see.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DOOR_CASES, type DoorCase } from "./cases/door";
import { lastLine, refsIn, textOf } from "./support/door";
import { buildWorld, type World } from "./support/world";

let world: World;

beforeAll(async () => {
  world = await buildWorld();
});

afterAll(async () => {
  await world?.close();
});

function resolveArgs(args: DoorCase["args"]): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => [key, value === "$cycle1Cursor" ? world.cycle1Cursor : value]),
  );
}

describe("door", () => {
  for (const testCase of DOOR_CASES) {
    const run = testCase.knownGap ? it.fails : it;
    run(`${testCase.id}: ${testCase.question}`, async () => {
      const result = await world.client.callTool({ name: testCase.tool, arguments: resolveArgs(testCase.args) });
      const text = textOf(result);
      const refs = refsIn(text);
      const { expect: want } = testCase;

      expect(result.isError ?? false, text).toBe(false);
      for (const ref of want.refs ?? []) {
        expect(refs, `missing ${ref}\n${text}`).toContain(ref);
      }
      for (const ref of want.notRefs ?? []) {
        expect(refs, `unexpected ${ref}\n${text}`).not.toContain(ref);
      }
      if (want.refsInOrder) {
        expect(refs, text).toEqual(want.refsInOrder);
      }
      for (const pattern of want.text ?? []) {
        expect(text).toMatch(pattern);
      }
      for (const pattern of want.notText ?? []) {
        expect(text).not.toMatch(pattern);
      }
      // ADR-0041: every result ends with a concrete `Next:` line.
      expect(lastLine(text)).toMatch(want.next ?? /^Next: /);
    });
  }

  it("lists the tools the agent cases rely on", async () => {
    const names = (await world.client.listTools()).tools.map((tool) => tool.name);
    for (const name of ["changes_since", "upcoming", "course", "search_items", "memory", "remember", "run_playbook", "save_plan"]) {
      expect(names).toContain(name);
    }
  });
});
