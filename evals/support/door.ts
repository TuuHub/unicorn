import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

export type ToolResult = Awaited<ReturnType<Client["callTool"]>>;

export function textOf(result: ToolResult): string {
  const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
  return content
    .filter((entry) => entry.type === "text" && typeof entry.text === "string")
    .map((entry) => entry.text!)
    .join("\n");
}

/** Item references the door prints as `[source:itemId]`, in order of appearance. */
export function refsIn(text: string): string[] {
  return [...text.matchAll(/\[([a-z0-9-]+:[^\]\s]+)\]/g)].map((match) => match[1]!);
}

/** The last non-empty line, which ADR-0041 says is always a `Next:` line. */
export function lastLine(text: string): string {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  return lines[lines.length - 1] ?? "";
}
