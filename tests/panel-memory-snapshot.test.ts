import { describe, expect, it } from "vitest";
import type { MemoryView } from "../src/agent-memory";
import type { MemoryItem } from "../src/memory";
import { buildStructuredMemory } from "../src/panel-api";

const NOW = new Date("2026-12-10T08:00:00Z");

function note(n: number, words: number): MemoryItem {
  return {
    id: `m_${n.toString(16).padStart(8, "0")}`,
    store: "notes",
    content: `Note ${n}: ${"revision detail ".repeat(words)}`.trim(),
    course: null,
    importance: n === 0 ? 5 : 3,
    expiresAt: null,
    evidence: null,
    stale: null,
    position: n,
    author: "agent",
    actor: "Claude",
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    lastUsedAt: null,
    useCount: 0,
  } as MemoryItem;
}

function notesView(items: MemoryItem[]): MemoryView {
  return { target: "notes", title: "NOTES", purpose: "", entries: items.map((i) => i.content), items, chars: 0, limit: 0, usagePercent: 0, updatedAt: null, writable: true };
}

describe("panel memory: what agents see at session start", () => {
  it("marks every note as in the snapshot while they fit", () => {
    const memory = buildStructuredMemory([notesView([note(0, 5), note(1, 5)])], [], NOW);
    expect(memory.stores[0]!.items.every((i) => i.inSnapshot)).toBe(true);
    expect(memory.atStart).toBe(2);
  });

  it("marks the notes past the snapshot budget as found by search, keeping the important one", () => {
    const items = Array.from({ length: 80 }, (_, n) => note(n, 60));
    const memory = buildStructuredMemory([notesView(items)], [], NOW);
    const shown = memory.stores[0]!.items.filter((i) => i.inSnapshot);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length).toBeLessThan(80);
    expect(memory.atStart).toBe(shown.length);
    expect(memory.stores[0]!.items.find((i) => i.id === "m_00000000")!.inSnapshot).toBe(true);
  });
});
