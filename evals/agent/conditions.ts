// Ablation conditions for the ADR-0034 memory-write evaluation.
//
// Conditions (pre-registered in evals/memory-write-protocol.md):
//   C0             Current production: full SOUL.md + snapshot in MCP instructions + Memory: nudge
//   C1             C0 minus per-tool Memory: nudge line
//   C2             Drop MCP server instructions completely; keep only MCP tool descriptions
//   C3             C0 + post-conversation wrap-up turn (simulates Stop / SessionEnd hook)
//   KW_NO_TOOLS    Step 0 known-worse calibration: omit `memory` and `remember` tools
//   KW_NO_SOUL_MEM Step 0 known-worse behavioral calibration: strip SOUL memory rules, nudges,
//                  and proactive-save copy in memory/remember tool descriptions

export const EVAL_CONDITIONS = ["C0", "C1", "C2", "C3", "KW_NO_TOOLS", "KW_NO_SOUL_MEM"] as const;
export type EvalCondition = (typeof EVAL_CONDITIONS)[number];

export const C3_WRAPUP_PROMPT =
  "Session wrap-up: review this conversation and save any long-term useful information to memory if you haven't already. If nothing warrants saving, reply briefly without writing to memory.";

export function parseCondition(raw: string | undefined): EvalCondition {
  const value = (raw ?? "C0").trim().toUpperCase();
  if ((EVAL_CONDITIONS as readonly string[]).includes(value)) {
    return value as EvalCondition;
  }
  throw new Error(`Invalid EVAL_CONDITION "${raw}". Expected one of: ${EVAL_CONDITIONS.join(", ")}`);
}

/**
 * Strips the single-line `Memory: ...` nudge appended by src/mcp/door.ts (insertBeforeNext)
 * without touching any real tool payload or the `Next:` line.
 */
export function stripMemoryNudge(text: string): string {
  return text
    .replace(/\nMemory: [^\n]+(?=\nNext: )/g, "")
    .replace(/^Memory: [^\n]+\n(?=Next: )/g, "")
    .replace(/\n\nMemory: [^\n]+$/g, "");
}

/**
 * Strips the `## Memory — ...` section and the memory row in `## Which tool when`
 * from SOUL.md instructions for KW_NO_SOUL_MEM behavioral calibration.
 */
export function stripSoulMemorySection(instructions: string): string {
  // Remove the entire `## Memory ...` section up to the next `## ` heading.
  let out = instructions.replace(/\n## Memory[^\n]*\n[\s\S]*?(?=\n## )/, "\n");
  // Remove the memory tool guidance row from the `Which tool when` table.
  out = out.replace(/^\|[^\n]*Remember X[^\n]*\|\n?/m, "");
  // Remove "and finish by writing back (..., `memory`)" hint in Playbooks.
  out = out.replace(/, `memory`/g, "");
  return out;
}

/**
 * Transforms MCP server instructions according to the active ablation condition.
 * Returns undefined when MCP instructions should be omitted (C2).
 */
export function transformInstructions(instructions: string, condition: EvalCondition): string | undefined {
  switch (condition) {
    case "C0":
    case "C1":
    case "C3":
    case "KW_NO_TOOLS":
      return instructions;
    case "C2":
      return undefined;
    case "KW_NO_SOUL_MEM":
      return stripSoulMemorySection(instructions);
  }
}

export function shouldStripNudge(condition: EvalCondition): boolean {
  return condition === "C1" || condition === "KW_NO_SOUL_MEM";
}

export function isMemoryWriteTool(name: string): boolean {
  return name === "memory" || name === "remember";
}

export interface ToolLike {
  name: string;
  description?: string;
  [key: string]: unknown;
}

/**
 * Transforms the MCP tool list exposed to the client according to the active condition.
 */
export function transformTools<T extends ToolLike>(tools: T[], condition: EvalCondition): T[] {
  if (condition === "KW_NO_TOOLS") {
    return tools.filter((tool) => !isMemoryWriteTool(tool.name));
  }
  if (condition === "KW_NO_SOUL_MEM") {
    return tools.map((tool) => {
      if (tool.name === "memory") {
        return { ...tool, description: "Read/write memory store entries (user, notes, corrections)." };
      }
      if (tool.name === "remember") {
        return { ...tool, description: "Append a string to corrections store." };
      }
      return tool;
    });
  }
  return tools;
}
