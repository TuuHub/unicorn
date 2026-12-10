// Type declarations for checklist.js — see that file for behavior notes.
// Kept by hand (the .js is the runtime source of truth, inlined verbatim into
// widget HTML by scripts/build-widgets.mjs); update both together.

export type ChecklistStatus = "todo" | "doing" | "done";

export interface ChecklistItem {
  line: number;
  checked: boolean;
  status: ChecklistStatus;
  text: string;
}

export interface ChecklistProgress {
  done: number;
  total: number;
}

export function listChecklistItems(markdown: string): ChecklistItem[];
export function toggleChecklistLine(markdown: string, lineIndex: number): string;
export function setChecklistStatus(markdown: string, lineIndex: number, status: ChecklistStatus): string;
export function checklistProgress(markdown: string): ChecklistProgress;
