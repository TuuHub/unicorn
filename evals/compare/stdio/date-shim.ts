// Imported first by every source server: their clocks must read the world's "now", not today.
// The Moodle, Ed and OnTrack code computes "overdue", "in 3 days" and the like from Date.now().
const at = process.env.COMPARE_AT;
if (at) {
  const RealDate = Date;
  const offset = new RealDate(at).getTime() - RealDate.now();
  class WorldDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as [string]));
    }
    static override now(): number {
      return RealDate.now() + offset;
    }
  }
  globalThis.Date = WorldDate as DateConstructor;
}
export {};
