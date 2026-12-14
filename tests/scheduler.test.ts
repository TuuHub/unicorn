import { describe, expect, it, vi } from "vitest";
import { Scheduler } from "../src/index";

describe("Scheduler", () => {
  it("starts and reports a persistent alarm", async () => {
    const storage = {
      setAlarm: vi.fn().mockResolvedValue(undefined),
      getAlarm: vi.fn().mockResolvedValue(1_800_000_000_000),
      deleteAlarm: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(true),
    };
    const scheduler = new Scheduler({ storage } as unknown as DurableObjectState, {} as never);

    const start = await scheduler.fetch(new Request("https://scheduler/start", { method: "POST" }));
    const status = await scheduler.fetch(new Request("https://scheduler/status"));

    expect(start.status).toBe(200);
    expect(storage.setAlarm).toHaveBeenCalledOnce();
    await expect(status.json()).resolves.toEqual({ scheduled: true, nextAlarm: 1_800_000_000_000 });
  });

  it("runs perception as its own alarm after the cycle, then keeps the hourly time", async () => {
    const values = new Map<string, unknown>();
    const alarms: number[] = [];
    const storage = {
      setAlarm: vi.fn(async (at: number) => void alarms.push(at)),
      get: vi.fn(async (key: string) => values.get(key)),
      put: vi.fn(async (key: string, value: unknown) => void values.set(key, value)),
      delete: vi.fn(async (key: string) => values.delete(key)),
    };
    // No DB: the cycle fails and logs, which is enough to see what the alarm schedules next.
    const env = { GEMINI_API_KEY: "k" } as never;
    const scheduler = new Scheduler({ storage } as unknown as DurableObjectState, env);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const before = Date.now();
    await scheduler.alarm();
    const nextCycle = values.get("perceive_next_cycle_at") as number;
    expect(nextCycle).toBeGreaterThanOrEqual(before + 60 * 60 * 1000);
    expect(alarms.at(-1)! - before).toBeLessThan(2 * 60 * 1000);

    await scheduler.alarm();
    expect(values.has("perceive_next_cycle_at")).toBe(false);
    expect(alarms.at(-1)).toBe(nextCycle);
    errors.mockRestore();
  });

  it("schedules the next cycle directly when perception is off", async () => {
    const alarms: number[] = [];
    const storage = { setAlarm: vi.fn(async (at: number) => void alarms.push(at)), get: vi.fn(async () => undefined), put: vi.fn(), delete: vi.fn() };
    const scheduler = new Scheduler({ storage } as unknown as DurableObjectState, {} as never);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const before = Date.now();
    await scheduler.alarm();
    expect(storage.put).not.toHaveBeenCalled();
    expect(alarms.at(-1)! - before).toBeGreaterThanOrEqual(60 * 60 * 1000 - 1000);
    errors.mockRestore();
  });
});
