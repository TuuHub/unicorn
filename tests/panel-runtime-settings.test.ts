import { describe, expect, it } from "vitest";
import { buildPanelRuntime } from "../src/index";
import type { Env } from "../src/runtime/cycle";
import { createTestDb } from "./support/sqlite-d1";

// The panel's first load reads settings in one D1 batch together with item
// counts and the Gmail token check. A bad column name in any of those
// statements fails the whole batch, and the runtime quietly falls back to the
// default settings. Run it against the real schema so that can't come back.
describe("buildPanelRuntime settings", () => {
  it("reads saved settings on the bootstrap path", async () => {
    const db = await createTestDb();
    await db
      .prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('app', ?, ?)")
      .bind(JSON.stringify({ timezone: "Asia/Shanghai", gradeScale: "percent", askClient: "gemini" }), new Date().toISOString())
      .run();
    const env = {
      DB: db,
      ADMIN_TOKEN: "test-admin-token-0000000000000000",
      HOSTED: "1",
      SCHEDULER: { idFromName: () => ({}), get: () => ({ fetch: async () => Response.json({ scheduled: true }) }) },
    } as unknown as Env;

    const runtime = await buildPanelRuntime(env, undefined, "https://unicorn.test", "/panel/api/bootstrap", { method: "GET" });

    expect(runtime.timezone).toBe("Asia/Shanghai");
    expect(runtime.gradeScale).toBe("percent");
    expect(runtime.askClient).toBe("gemini");
  });
});
