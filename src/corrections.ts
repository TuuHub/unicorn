import { MEMORY_TARGETS, screenEntry, writeMemory } from "./agent-memory";
import { MemoryCapExceededError, MemoryConflictError, type MemoryStore } from "./memory";

// The corrections inbox: raw, dated, verbatim user feedback ("quiz 不算分",
// "stop pinging me about tutorials"), captured via the door's `remember` tool.
// Zero-LLM on the write path (ADR-0034) — the user's wording is stored as-is,
// for the client's own agent to read back via get_memory / list_corrections.
export const CORRECTIONS_DOMAIN = "corrections";
const MAX_CORRECTION_CHARS = 500;

export type CorrectionResult = "saved" | "duplicate" | "empty";

export interface RecordCorrectionOptions {
  /** Called with the older rules that moved to NOTES to make room. */
  onMoved?: (rules: string[]) => void;
}

export async function recordCorrection(
  store: MemoryStore,
  text: string,
  now = new Date(),
  options: RecordCorrectionOptions = {},
): Promise<CorrectionResult> {
  const clipped = text.trim().replace(/\s+/g, " ").slice(0, MAX_CORRECTION_CHARS);
  if (!clipped) {
    return "empty";
  }
  // Same prompt-injection and invisible-Unicode screen that `memory` enforces: corrections are
  // injected verbatim into every future session's instructions.
  screenEntry(clipped);
  // Two attempts: a concurrent write (e.g. consolidation) invalidates the first.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const note = await store.get(CORRECTIONS_DOMAIN);
    // A client can retry a tool call it didn't get a clean response for;
    // text-level dedupe absorbs the replay without needing request-id bookkeeping.
    if (note.content.includes(clipped)) {
      return "duplicate";
    }
    const lines = note.content ? note.content.split("\n") : [];
    lines.push(`- [${now.toISOString().slice(0, 10)}] ${clipped}`);
    try {
      const moved = await saveWithTrim(store, lines, now, note.updatedAt || undefined);
      if (moved.length > 0) options.onMoved?.(moved);
      return "saved";
    } catch (error) {
      if (error instanceof MemoryConflictError && attempt === 0) {
        continue;
      }
      throw error;
    }
  }
  throw new Error("Correction write conflicted twice.");
}

// A full inbox must never reject user input, and must never silently forget a rule the user
// stated either: these are the highest-importance facts unicorn keeps. The oldest rules that no
// longer fit move to NOTES at importance 5, which every snapshot pins near the top and
// memory_search still finds; CORRECTIONS keeps its own share of the context budget.
async function saveWithTrim(store: MemoryStore, lines: string[], now: Date, expectedUpdatedAt?: string): Promise<string[]> {
  const pending = [...lines];
  const limit = MEMORY_TARGETS.corrections.limit;
  const dropped: string[] = [];
  while (pending.length > 1 && pending.join("\n").length > limit) {
    dropped.push(pending.shift()!);
  }
  while (true) {
    try {
      await store.save(CORRECTIONS_DOMAIN, pending.join("\n"), expectedUpdatedAt);
      break;
    } catch (error) {
      if (error instanceof MemoryCapExceededError && pending.length > 1) {
        dropped.push(pending.shift()!);
        continue;
      }
      throw error;
    }
  }
  // After the save, so a conflicting concurrent write (retried by the caller) moves nothing twice.
  await moveToNotes(store, dropped, now);
  return dropped;
}

async function moveToNotes(store: MemoryStore, rules: string[], now: Date): Promise<void> {
  for (const rule of rules) {
    const match = rule.match(/^- \[(\d{4}-\d{2}-\d{2})\]\s*(.*)$/);
    const said = match?.[1];
    const body = (match?.[2] ?? rule.replace(/^-\s*/, "")).trim();
    if (!body) continue;
    const content = `Standing rule${said ? ` (said ${said}` : " ("}${said ? ", " : ""}moved from CORRECTIONS when it filled up): ${body}`;
    // One at a time: a rule already in NOTES (a retried call) is a duplicate, not a failure.
    await writeMemory(store, "notes", [{ action: "add", content, importance: 5 }], {
      now,
      writer: { author: "user", via: "remember", reason: "CORRECTIONS was full" },
    }).catch(() => undefined);
  }
}
