// The worlds the comparison's runs start from: which source sessions had expired and when, and
// when the last daily sync ran. unicorn's fixtures (unicorn-world.ts) and arm F's snapshot
// history (stdio/delta-history.ts) are both built per variant.
import { mel, PERIODIC_CHECKS, periodicSync } from "./semester";

/** One fixture: which sessions failed from when, and when the last sync ran. */
export interface Variant {
  id: string;
  /** Source id to the moment its session stopped working. */
  expired?: Partial<Record<"moodle" | "edstem" | "ontrack", string>>;
  lastSync?: string;
  /** Perception off: arm C0, which prices the judgments. */
  perception?: boolean;
  /** Cycles after the daily ones, for the periodic check's rehearsal. */
  extraSyncs?: string[];
}

export const VARIANTS: Record<string, Variant> = {
  base: { id: "base" },
  "no-perception": { id: "no-perception", perception: false },
  "moodle-today": { id: "moodle-today", expired: { moodle: mel("2026-04-22 07:00") } },
  "ed-today": { id: "ed-today", expired: { edstem: mel("2026-04-22 07:00") } },
  "ontrack-today": { id: "ontrack-today", expired: { ontrack: mel("2026-04-22 07:00") } },
  "moodle-3d": { id: "moodle-3d", expired: { moodle: mel("2026-04-19 07:00") } },
  // Session 1 of the stale-fact memory scenario runs on Saturday 18 April.
  apr18: { id: "apr18", lastSync: mel("2026-04-18 09:00") },
  // Session 1 of the longitudinal family runs on Monday 30 March, the day A2 was released.
  mar30: { id: "mar30", lastSync: mel("2026-03-30 09:00") },
  // Not used by any run: rehearses the periodic check's cycles so their judgments are cached.
  periodic: { id: "periodic", extraSyncs: PERIODIC_CHECKS.map(periodicSync) },
};

