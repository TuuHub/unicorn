// The student's own instructions for every agent (ADR-0061).
//
// Memory holds facts, one per entry. Instructions are different: one block of text the student
// writes the way they would fill in ChatGPT's custom instructions or Claude's personal
// preferences ("reply in Chinese, keep it short, quiz me before you explain"). Unicorn puts the
// block word for word into its system prompt, right after its own rules and before the memory
// snapshot, so every connected app reads it at the start of every session.
//
// It lives in the settings table (no migration). The panel edits it; an import from another AI
// can append that AI's custom instructions once the student keeps them.

import { MemoryOperationError, screenEntry } from "./agent-memory";

const KEY = "agent_instructions";
/** About 750 tokens: room for a full custom-instructions block, small enough for every session. */
export const INSTRUCTIONS_MAX = 3000;

export interface AgentInstructions {
  text: string;
  updatedAt: string | null;
}

export class InstructionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InstructionsError";
  }
}

/** The saved instructions; empty when none were written or the table is unreadable. */
export async function readInstructions(db: D1Database | undefined): Promise<AgentInstructions> {
  if (!db) return { text: "", updatedAt: null };
  try {
    const row = await db.prepare("SELECT value_json, updated_at FROM settings WHERE key = ?").bind(KEY).first<{ value_json: string; updated_at: string }>();
    if (!row) return { text: "", updatedAt: null };
    const value = JSON.parse(row.value_json) as { text?: unknown };
    return { text: typeof value.text === "string" ? value.text : "", updatedAt: row.updated_at };
  } catch {
    return { text: "", updatedAt: null };
  }
}

/** Trims and checks instructions before they are saved. Throws InstructionsError with a reason for the student. */
export function cleanInstructions(raw: string): string {
  const text = raw.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length > INSTRUCTIONS_MAX) throw new InstructionsError(`Instructions can be at most ${INSTRUCTIONS_MAX} characters; these are ${text.length}.`);
  // The same screen as memory: hidden Unicode and text that tries to override the system prompt
  // ("ignore previous instructions") stay out, even here where everything else is an instruction.
  try {
    screenEntry(text);
  } catch (error) {
    if (error instanceof MemoryOperationError) {
      throw new InstructionsError(
        error.message.includes("invisible")
          ? "These have invisible characters that could hide text. Retype them without pasting."
          : "Part of this reads like an attempt to override Unicorn's own rules. Say what you want your agent to do instead.",
      );
    }
    throw error;
  }
  return text;
}

export async function saveInstructions(db: D1Database, raw: string, now: Date): Promise<AgentInstructions> {
  const text = cleanInstructions(raw);
  const at = now.toISOString();
  if (!text) {
    await db.prepare("DELETE FROM settings WHERE key = ?").bind(KEY).run();
    return { text: "", updatedAt: at };
  }
  await db
    .prepare("INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at")
    .bind(KEY, JSON.stringify({ text }), at)
    .run();
  return { text, updatedAt: at };
}

/** Adds a block to the end of the instructions, unless they already say it. */
export async function appendInstructions(db: D1Database, addition: string, now: Date): Promise<{ instructions: AgentInstructions; added: boolean }> {
  const current = await readInstructions(db);
  const block = addition.trim();
  const normal = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
  if (!block || normal(current.text).includes(normal(block))) return { instructions: current, added: false };
  const next = current.text ? `${current.text}\n\n${block}` : block;
  return { instructions: await saveInstructions(db, next, now), added: true };
}

/** The section of the system prompt that carries them, or null when there are none. */
export function instructionsSection(text: string): string | null {
  const body = text.trim();
  if (!body) return null;
  return [
    "# The user's instructions",
    "The user wrote these in the Unicorn panel for every assistant they connect. Follow them as you would their own words in this chat, unless they conflict with the rules above on privacy, safety and their data.",
    body,
  ].join("\n\n");
}
