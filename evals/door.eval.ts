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

const STEERING_CALLS: Array<[string, Record<string, unknown>]> = [
  ["upcoming", {}],
  ["upcoming", { days: 14 }],
  ["changes_since", {}],
  ["changes_since", { cursor: "$cycle1Cursor" }],
  ["course", { code: "COMP1511" }],
  ["course", { code: "FIT2004" }],
  ["search_items", { query: "Assignment 2" }],
  ["get_briefs", {}],
];

/** Next:, Memory: and standing-rule lines, and staff notice text, must all be in structuredContent. */
function expectGuidanceInStructured(result: Awaited<ReturnType<World["client"]["callTool"]>>, text: string): void {
  const structured = (result as { structuredContent?: unknown }).structuredContent;
  if (structured === undefined) return;
  const json = JSON.stringify(structured);
  const lines = text.split("\n").map((line) => line.trim());
  const rulesAt = lines.findIndex((line) => line.startsWith("## The student's own standing rules"));
  const steering = [
    ...lines.filter((line) => line.startsWith("Next: ")).map((line) => line.slice("Next: ".length)),
    ...lines.filter((line) => line.startsWith("Memory: ")),
    ...(rulesAt >= 0 ? lines.slice(rulesAt + 1).filter((line) => line.startsWith("- ")).map((line) => line.slice(2)) : []),
    // Staff text is quoted as the source's words in the text (ADR-0066); the structured field holds it bare.
    ...lines.filter((line) => line.startsWith("says: ")).map((line) => line.slice("says: ".length).replace(/^⟪|⟫$/g, "")),
  ];
  for (const line of steering) {
    expect(json, `structuredContent lacks: ${line}`).toContain(JSON.stringify(line).slice(1, -1));
  }
}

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
      expectGuidanceInStructured(result, text);
    });
  }

  // Claude Code gives the model structuredContent alone when a result has one (ADR-0068), so a
  // line that steers the agent and lives only in the text never reaches it there.
  it("carries every steering line of the text in the structured result too", async () => {
    const cold = await buildWorld({ profile: "cold" });
    try {
      for (const [client, calls] of [[world.client, STEERING_CALLS], [cold.client, STEERING_CALLS]] as const) {
        for (const [name, args] of calls) {
          const result = await client.callTool({ name, arguments: resolveArgs(args) });
          expectGuidanceInStructured(result, textOf(result));
        }
      }
    } finally {
      await cold.close();
    }
  });

  it("lists the tools the agent cases rely on", async () => {
    const names = (await world.client.listTools()).tools.map((tool) => tool.name);
    for (const name of ["changes_since", "upcoming", "course", "search", "memory", "plan", "briefs", "notes", "settings", "run_playbook"]) {
      expect(names).toContain(name);
    }
  });
});
