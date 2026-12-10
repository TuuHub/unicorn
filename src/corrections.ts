import { MEMORY_TARGETS, MemoryOperationError, screenEntry, writeMemory } from "./agent-memory";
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
  /** The user's local date (YYYY-MM-DD) for the rule's stamp; UTC's when not given. */
  today?: string;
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
    // The same rule again, not a rule that merely appears inside a longer one: "quizzes don't
    // count" is new even when "FIT2099 quizzes don't count" is already there.
    const lines = note.content ? note.content.split("\n") : [];
    if (lines.some((line) => sameRule(line, clipped))) {
      return "duplicate";
    }
    lines.push(`- [${options.today ?? now.toISOString().slice(0, 10)}] ${clipped}`);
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
  // Into NOTES first, out of CORRECTIONS second: if NOTES cannot take a rule, this throws before
  // anything is removed, so a rule is never in neither place. A retry after a conflicting write
  // finds the rule already in NOTES, which counts as moved.
  await moveToNotes(store, dropped, now);
  while (true) {
    try {
      await store.save(CORRECTIONS_DOMAIN, pending.join("\n"), expectedUpdatedAt);
      break;
    } catch (error) {
      if (error instanceof MemoryCapExceededError && pending.length > 1) {
        const next = pending.shift()!;
        await moveToNotes(store, [next], now);
        dropped.push(next);
        continue;
      }
      throw error;
    }
  }
  return dropped;
}

function sameRule(line: string, text: string): boolean {
  const normal = (value: string) => value.replace(/^- \[\d{4}-\d{2}-\d{2}\]\s*/, "").replace(/^-\s*/, "").replace(/\s+/g, " ").trim().toLowerCase();
  return normal(line) === normal(text);
}

async function moveToNotes(store: MemoryStore, rules: string[], now: Date): Promise<void> {
  for (const rule of rules) {
    const match = rule.match(/^- \[(\d{4}-\d{2}-\d{2})\]\s*(.*)$/);
    const said = match?.[1];
    const body = (match?.[2] ?? rule.replace(/^-\s*/, "")).trim();
    if (!body) continue;
    const content = `Standing rule${said ? ` (said ${said}` : " ("}${said ? ", " : ""}moved from CORRECTIONS when it filled up): ${body}`;
    // One at a time: a rule already in NOTES (a retried call) is a duplicate, not a failure.
    try {
      await writeMemory(store, "notes", [{ action: "add", content, importance: 5 }], {
        now,
        writer: { author: "user", via: "remember", reason: "CORRECTIONS was full" },
        // The user's own rule, screened when it was first remembered.
        trusted: true,
      });
    } catch (error) {
      if (error instanceof MemoryOperationError && error.code === "duplicate") continue;
      const why = error instanceof MemoryOperationError && error.code === "over_limit" ? "NOTES is full too" : error instanceof Error ? error.message : String(error);
      throw new MemoryOperationError(
        "over_limit",
        `CORRECTIONS is full, and its oldest rule could not be moved to NOTES (${why}). Nothing was changed. Merge or remove rules with memory({target:"corrections"}), or tidy NOTES with run_playbook({name:"consolidate"}), then call remember again.`,
      );
    }
  }
}
