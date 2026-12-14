// Imported first by every source server: their clocks must read the world's "now", not today.
// The Moodle, Ed and OnTrack code computes "overdue", "in 3 days" and the like from Date.now().
const RealDate = Date;
let offset = 0;
class WorldDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(RealDate.now() + offset);
    else super(...(args as [string]));
  }
  static override now(): number {
    return RealDate.now() + offset;
  }
}

/** Moves the clock to `iso`; arm F's history builder calls it before each daily snapshot. */
export function setWorldNow(iso: string): void {
  offset = new RealDate(iso).getTime() - RealDate.now();
  globalThis.Date = WorldDate as DateConstructor;
}

if (process.env.COMPARE_AT) setWorldNow(process.env.COMPARE_AT);
