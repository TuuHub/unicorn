import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { wrapSqliteD1 } from "../server/sqlite-d1";
import { D1ActivityLog } from "../src/activity";
import { D1DoorRepository } from "../src/mcp/door-repository";
import type { PanelRuntime } from "../src/panel";
import { setPlanItemStatus } from "../src/panel-campus";
import { checklistProgress, listChecklistItems, setChecklistStatus, toggleChecklistLine } from "../src/widgets/checklist.js";

const MIGRATIONS_DIR = path.join(import.meta.dirname, "..", "migrations");

function openDb(): D1Database {
  const raw = new DatabaseSync(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    raw.exec(readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
  }
  return wrapSqliteD1(raw);
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

describe("plan checklist status", () => {
  const plan = "# Week\n- [ ] Read spec\n- [/] Draft A2\n- [x] Quiz 8";

  it("reads [/] as started and not done", () => {
    expect(listChecklistItems(plan).map((item) => [item.status, item.checked])).toEqual([
      ["todo", false],
      ["doing", false],
      ["done", true],
    ]);
    expect(checklistProgress(plan)).toEqual({ done: 1, total: 3 });
  });

  it("rewrites only the marker of one line", () => {
    expect(setChecklistStatus(plan, 1, "doing")).toBe("# Week\n- [/] Read spec\n- [/] Draft A2\n- [x] Quiz 8");
    expect(setChecklistStatus(plan, 2, "done")).toBe("# Week\n- [ ] Read spec\n- [x] Draft A2\n- [x] Quiz 8");
    expect(setChecklistStatus(plan, 0, "done")).toBe(plan);
  });

  it("ticks a started task when toggled", () => {
    expect(toggleChecklistLine(plan, 2)).toBe("# Week\n- [ ] Read spec\n- [x] Draft A2\n- [x] Quiz 8");
  });
});

describe("POST /panel/plans/status", () => {
  async function setup() {
    const db = openDb();
    const repo = new D1DoorRepository(db);
    await repo.savePlan("weekly", "2026-W50", "# Week\n- [ ] Read spec\n- [ ] Draft A2");
    const runtime = { db, repo, activity: new D1ActivityLog(db) } as unknown as PanelRuntime;
    return { repo, runtime };
  }

  it("moves a task to Achieving and back to Planned", async () => {
    const { repo, runtime } = await setup();
    const started = await setPlanItemStatus(runtime, form({ kind: "weekly", subject: "2026-W50", line: "2", text: "Draft A2", status: "doing" }));
    expect(started.status).toBe(200);
    expect((await repo.getPlan("weekly", "2026-W50"))!.content).toBe("# Week\n- [ ] Read spec\n- [/] Draft A2");

    await setPlanItemStatus(runtime, form({ kind: "weekly", subject: "2026-W50", line: "2", text: "Draft A2", status: "todo" }));
    expect((await repo.getPlan("weekly", "2026-W50"))!.content).toBe("# Week\n- [ ] Read spec\n- [ ] Draft A2");
  });

  it("refuses a line an agent has rewritten since", async () => {
    const { repo, runtime } = await setup();
    const response = await setPlanItemStatus(runtime, form({ kind: "weekly", subject: "2026-W50", line: "1", text: "Read the old spec", status: "done" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ ok: false, reason: "mismatch" });
    expect((await repo.getPlan("weekly", "2026-W50"))!.content).toBe("# Week\n- [ ] Read spec\n- [ ] Draft A2");
  });

  it("rejects an unknown status", async () => {
    const { runtime } = await setup();
    const response = await setPlanItemStatus(runtime, form({ kind: "weekly", subject: "2026-W50", line: "1", text: "Read spec", status: "blocked" }));
    expect(response.status).toBe(400);
  });
});
