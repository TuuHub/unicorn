import { describe, expect, it, vi } from "vitest";
import { labelStructure } from "../src/kernel/courses";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { Kernel } from "../src/kernel/kernel";
import type { ItemInput } from "../src/kernel/types";
import { MoodlePlugin } from "../src/plugins/campus/moodle-plugin";
import { KeptLists } from "../src/pass/lists";
import { runCycle, type Env } from "../src/runtime/cycle";
import { createTestDb } from "./support/sqlite-d1";

describe("filing after a sync", () => {
  it("files a thread again when the assessment it was under is gone", async () => {
    const db = await createTestDb();
    const kernel = new Kernel(new D1ItemStore(db));
    await kernel.ingest([
      {
        source: "campus-moodle",
        id: "course:fit2004",
        kind: "course",
        title: "FIT2004",
        timestamp: "2026-08-01T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S2 2026", status: "active" }, capabilities: [] }],
      },
      {
        source: "campus-ed",
        id: "course:ed-fit2004",
        kind: "course",
        title: "FIT2004",
        timestamp: "2026-08-01T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S2 2026", status: "active" }, capabilities: [] }],
      },
      {
        source: "campus-moodle",
        id: "assessment:project",
        kind: "assessment",
        title: "Project",
        timestamp: "2026-08-05T00:00:00.000Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
        ],
      },
      {
        source: "campus-ed",
        id: "thread:proj-q",
        kind: "thread",
        title: "Project question",
        timestamp: "2026-09-01T00:00:00.000Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:ed-fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "discussion-category", data: { category: "Project" }, capabilities: [] },
        ],
      },
    ]);
    await labelStructure(db);
    const before = await db.prepare("SELECT bucket FROM items WHERE item_id = 'thread:proj-q'").first<{ bucket: string }>();
    expect(before?.bucket).toBe("course/FIT2004/project");

    // Archive the Project assessment; the cycle itself creates and updates nothing.
    await db
      .prepare("UPDATE items SET archived_at = '2026-10-01T00:00:00.000Z' WHERE item_id = 'assessment:project'")
      .run();

    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret" } as unknown as Env;
    const cycle = await runCycle(env, false, () => new Date("2026-10-02T00:00:00.000Z"));
    expect(cycle.labeled).toBeGreaterThanOrEqual(1);
    const after = await db.prepare("SELECT bucket FROM items WHERE item_id = 'thread:proj-q'").first<{ bucket: string }>();
    expect(after?.bucket).toBe("course/FIT2004/general");
  });

  it("files a thread again when a sync only removes an assessment", async () => {
    const db = await createTestDb();
    const kernel = new Kernel(new D1ItemStore(db));
    const moodleCourse: ItemInput = {
      source: "campus-moodle",
      id: "course:fit2004",
      kind: "course",
      title: "FIT2004",
      timestamp: "2026-08-01T00:00:00.000Z",
      raw: {},
      facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S2 2026", status: "active" }, capabilities: [] }],
    };
    const partA: ItemInput = {
      source: "campus-moodle",
      id: "assessment:part-a",
      kind: "assessment",
      title: "Project Part A",
      timestamp: "2026-08-05T00:00:00.000Z",
      raw: {},
      facets: [
        { type: "course-membership", data: { course: "course:fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
      ],
    };
    const partB: ItemInput = {
      source: "campus-moodle",
      id: "assessment:part-b",
      kind: "assessment",
      title: "Project Part B",
      timestamp: "2026-08-06T00:00:00.000Z",
      raw: {},
      facets: [
        { type: "course-membership", data: { course: "course:fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
      ],
    };
    await kernel.ingest([
      moodleCourse,
      partA,
      partB,
      {
        source: "campus-ed",
        id: "course:ed-fit2004",
        kind: "course",
        title: "FIT2004",
        timestamp: "2026-08-01T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { code: "FIT2004", term: "S2 2026", status: "active" }, capabilities: [] }],
      },
      {
        source: "campus-ed",
        id: "thread:ambiguous-proj",
        kind: "thread",
        title: "Project help",
        timestamp: "2026-09-01T00:00:00.000Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:ed-fit2004" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "discussion-category", data: { category: "Project" }, capabilities: [] },
        ],
      },
    ]);
    await labelStructure(db);
    // Initially ambiguous between "Project Part A" and "Project Part B" -> lands in general
    const before = await db.prepare("SELECT bucket FROM items WHERE item_id = 'thread:ambiguous-proj'").first<{ bucket: string }>();
    expect(before?.bucket).toBe("course/FIT2004/general");

    // Archive-only Moodle pull: omits Project Part A, keeps course + Project Part B unchanged (0 creates, 0 updates)!
    const pullSpy = vi.spyOn(MoodlePlugin.prototype, "pull").mockResolvedValue([moodleCourse, partB]);
    const completeSpy = vi.spyOn(MoodlePlugin.prototype, "complete").mockReturnValue(["course", "assessment"]);
    try {
      const env = {
        DB: db,
        ADMIN_TOKEN: "admin-secret",
        MCP_TOKEN: "mcp-secret",
        MOODLE_BASE_URL: "https://learning.example",
        MOODLE_SESSION: "valid-session",
      } as unknown as Env;
      const cycle = await runCycle(env, true, () => new Date("2026-10-02T00:00:00.000Z"));
      const moodleSource = cycle.sources.find((s) => s.plugin === "campus-moodle");
      expect(moodleSource).toMatchObject({ created: 0, updated: 0, archived: 1 });
      expect(cycle.labeled).toBeGreaterThanOrEqual(1);

      const after = await db.prepare("SELECT bucket FROM items WHERE item_id = 'thread:ambiguous-proj'").first<{ bucket: string }>();
      expect(after?.bucket).toBe("course/FIT2004/project-part-b");
    } finally {
      pullSpy.mockRestore();
      completeSpy.mockRestore();
    }
  });
});

describe("a site's first read", () => {
  it("is not a list of changes, and what comes after it is", async () => {
    const db = await createTestDb();
    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret", MOODLE_BASE_URL: "https://learning.example", MOODLE_SESSION: "valid-session" } as unknown as Env;
    const item = (id: string): ItemInput => ({ source: "campus-moodle", id: `assessment:${id}`, kind: "assessment", title: id, timestamp: "2026-08-05T00:00:00.000Z", raw: {}, facets: [] });
    const file = (id: string) => ({ fileId: id, source: "campus-moodle", itemId: "assessment:one", name: `${id}.pdf`, url: `https://learning.example/${id}.pdf`, mimeType: "application/pdf", bytes: new TextEncoder().encode(id), contentText: null });
    const pull = vi.spyOn(MoodlePlugin.prototype, "pull").mockResolvedValue([item("one")]);
    const files = vi.spyOn(MoodlePlugin.prototype, "files").mockReturnValue([file("brief")]);
    const moodle = async () => (await runCycle(env, true)).sources.find((source) => source.plugin === "campus-moodle")!;
    const ledger = async () => (await db.prepare("SELECT item_id, kind FROM changes ORDER BY seq").all<{ item_id: string; kind: string }>()).results;
    try {
      const first = await moodle();
      expect(first).toMatchObject({ created: 1, events: 0, since: first.lastSyncAt });
      expect(await ledger()).toEqual([]);

      pull.mockResolvedValue([item("one"), item("two")]);
      files.mockReturnValue([file("brief"), file("rubric")]);
      expect(await moodle()).toMatchObject({ created: 1, events: 1, since: first.since });
      expect(await ledger()).toEqual([
        { item_id: "assessment:two", kind: "assessment" },
        { item_id: "assessment:one", kind: "file" },
      ]);
    } finally {
      pull.mockRestore();
      files.mockRestore();
    }
  });
});

describe("the lists agents opened", () => {
  it("are out of date once the sync has read their site, and not when it couldn't", async () => {
    const db = await createTestDb();
    const env = { DB: db, ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret", MOODLE_BASE_URL: "https://learning.example", MOODLE_SESSION: "valid-session" } as unknown as Env;
    const pull = vi.spyOn(MoodlePlugin.prototype, "pull").mockRejectedValueOnce(new Error("down")).mockResolvedValue([]);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const site = vi.fn(async () => ({ units: [] }));
    const read = () => new KeptLists(db).read("moodle", "units", {}, site, String);
    try {
      await read();
      await runCycle(env, true);
      await read();
      expect(site).toHaveBeenCalledTimes(1);
      await runCycle(env, true);
      await read();
      expect(site).toHaveBeenCalledTimes(2);
    } finally {
      pull.mockRestore();
      quiet.mockRestore();
    }
  });
});

describe("a site that stops answering", () => {
  it("keeps the time of its last good read until it answers again", async () => {
    const env = { DB: await createTestDb(), ADMIN_TOKEN: "admin-secret", MCP_TOKEN: "mcp-secret", MOODLE_BASE_URL: "https://learning.example", MOODLE_SESSION: "valid-session" } as unknown as Env;
    const pull = vi.spyOn(MoodlePlugin.prototype, "pull").mockResolvedValue([]);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const moodle = async () => (await runCycle(env, true)).sources.find((source) => source.plugin === "campus-moodle")!;
    try {
      const good = await moodle();
      expect(good.lastGoodAt).toBeUndefined();
      pull.mockRejectedValue(new Error("down"));
      expect(await moodle()).toMatchObject({ lastError: expect.any(String), lastGoodAt: good.lastSyncAt });
      expect((await moodle()).lastGoodAt).toBe(good.lastSyncAt);
      pull.mockResolvedValue([]);
      expect(await moodle()).toMatchObject({ lastError: null });
    } finally {
      pull.mockRestore();
      quiet.mockRestore();
    }
  });
});
