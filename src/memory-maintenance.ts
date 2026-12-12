// Zero-LLM Sleep-Time Consolidation Trigger (ADR-0057+):
//
// Runs at the end of the hourly sync cycle. Inspects memory health (stale evidence entries,
// expired follow-ups, note growth past CONSOLIDATE_NOTES_THRESHOLD, unused old trivia) and
// files at most one idempotent weekly `consolidate` brief when maintenance is warranted.
// Connected agents (or scheduled Claude Code / OpenClaw routines) pick up the brief via
// `get_briefs` / SessionStart and execute `run_playbook({name:"consolidate"})`.

import { CONSOLIDATE_NOTES_THRESHOLD } from "./agent-memory";
import type { BriefStore } from "./briefs";
import type { MemoryHealth, MemoryItemStore } from "./memory";

export interface MaintenanceOutcome {
  status: "skipped" | "filed";
  reasons: string[];
  health: MemoryHealth;
}

function isoWeekKey(now: Date): string {
  const truncated = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayNumber = truncated.getUTCDay() || 7;
  truncated.setUTCDate(truncated.getUTCDate() + 4 - dayNumber);
  const yearStart = new Date(Date.UTC(truncated.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((truncated.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${truncated.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** Why memory needs a tidy-up, one line each; empty when it doesn't. Also a dream signal. */
export function maintenanceReasons(health: MemoryHealth): string[] {
  const reasons: string[] = [];
  if (health.staleCount > 0) {
    reasons.push(`${health.staleCount} entr${health.staleCount === 1 ? "y is" : "ies are"} MAY BE STALE (linked source changed)`);
  }
  if (health.expiredCount >= 3) {
    reasons.push(`${health.expiredCount} follow-ups have passed their expiry date`);
  }
  if (health.byStore.notes >= CONSOLIDATE_NOTES_THRESHOLD) {
    reasons.push(`NOTES has reached ${health.byStore.notes} entries (threshold ${CONSOLIDATE_NOTES_THRESHOLD})`);
  }
  if (health.unusedOldCount >= 5) {
    reasons.push(`${health.unusedOldCount} low-importance notes have not been used in over 30 days`);
  }
  return reasons;
}

export async function checkMemoryMaintenance(
  memory: MemoryItemStore,
  briefs: BriefStore,
  now: Date = new Date(),
): Promise<MaintenanceOutcome | null> {
  if (typeof memory.health !== "function") return null;
  const health = await memory.health(now);
  const reasons = maintenanceReasons(health);
  if (reasons.length === 0) {
    return { status: "skipped", reasons: [], health };
  }

  const week = isoWeekKey(now);
  // Only file a fresh brief if there is not already an unread consolidate brief for this week.
  const latest = await briefs.latestByKind("consolidate");
  if (latest && latest.subject === week) {
    return { status: "skipped", reasons, health };
  }

  const body = [
    "Memory maintenance recommended:",
    ...reasons.map((r) => `- ${r}`),
    "",
    'Agent: run `run_playbook({name:"consolidate"})` to verify stale entries, merge duplicates, and retire finished follow-ups in one batch.',
  ].join("\n");

  await briefs.insert({
    id: `consolidate:${week}`,
    kind: "consolidate",
    subject: week,
    title: `Memory tidy-up needed (${health.staleCount ? `${health.staleCount} stale` : `${health.byStore.notes} notes`})`,
    body,
  });
  return { status: "filed", reasons, health };
}
