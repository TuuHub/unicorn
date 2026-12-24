import { describe, expect, it, vi } from "vitest";
import { Scheduler } from "../src/index";

describe("Scheduler", () => {
  it("starts and reports a persistent alarm", async () => {
    const storage = {
      setAlarm: vi.fn().mockResolvedValue(undefined),
      getAlarm: vi.fn().mockResolvedValue(1_800_000_000_000),
      deleteAlarm: vi.fn().mockResolvedValue(undefined),
    };
    const scheduler = new Scheduler({ storage } as unknown as DurableObjectState, {} as never);

    const start = await scheduler.fetch(new Request("https://scheduler/start", { method: "POST" }));
    const status = await scheduler.fetch(new Request("https://scheduler/status"));

    expect(start.status).toBe(200);
    expect(storage.setAlarm).toHaveBeenCalledOnce();
    await expect(status.json()).resolves.toEqual({ scheduled: true, nextAlarm: 1_800_000_000_000 });
  });

  it("sets the next hour's alarm even when a cycle fails", async () => {
    const alarms: number[] = [];
    const storage = { setAlarm: vi.fn(async (at: number) => void alarms.push(at)) };
    // No DB: the cycle fails and logs.
    const scheduler = new Scheduler({ storage } as unknown as DurableObjectState, {} as never);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const before = Date.now();
    await scheduler.alarm();
    expect(alarms.at(-1)! - before).toBeGreaterThanOrEqual(60 * 60 * 1000 - 1000);
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });

  it("is running while it checks the sites, though no alarm is set then", async () => {
    const during: unknown[] = [];
    let alarm: number | null = null;
    const storage = { getAlarm: async () => alarm, setAlarm: async (at: number) => void (alarm = at) };
    const scheduler: Scheduler = new Scheduler({ storage } as unknown as DurableObjectState, {
      get DB(): never {
        during.push(scheduler.fetch(new Request("https://scheduler/status")).then((answer) => answer.json()));
        throw new Error("no database");
      },
    } as never);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const status = async () => (await scheduler.fetch(new Request("https://scheduler/status"))).json();
    expect(await status()).toMatchObject({ scheduled: false });
    await scheduler.alarm();
    expect(await during[0]).toEqual({ scheduled: true, nextAlarm: null });
    expect(await status()).toMatchObject({ scheduled: true });
    errors.mockRestore();
  });
});
