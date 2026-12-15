import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { D1BriefStore } from "../src/briefs";
import { labelStructure } from "../src/kernel/courses";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { Kernel } from "../src/kernel/kernel";
import { createDoorMcpServer, type DoorDeps } from "../src/mcp/door";
import {
  detectAskedSources,
  effectiveLastOkAt,
  formatLocalSyncTime,
  formatSyncFreshnessLine,
  type FreshnessSource,
} from "../src/mcp/door-freshness";
import { D1DoorRepository, type DoorRepository } from "../src/mcp/door-repository";
import type { ChangesPage, CourseView, ItemSummary } from "../src/mcp/door-contracts";
import { D1MemoryStore, type MemoryStore } from "../src/memory";
import { D1SettingsRepository, type SettingsRepository } from "../src/settings";
import { createTestDb } from "./support/sqlite-d1";

const NOW = new Date("2026-04-22T00:00:00.000Z"); // Wed 22 Apr 2026 10:00 Australia/Melbourne
const SYNC_9AM = "2026-04-21T23:00:00.000Z"; // Wed 22 Apr 2026 09:00 Australia/Melbourne
const SYNC_YESTERDAY_9AM = "2026-04-20T23:00:00.000Z"; // Tue 21 Apr 2026 09:00 Australia/Melbourne

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
  vi.restoreAllMocks();
});

function textOf(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content.find((entry) => entry.type === "text")?.text ?? "";
}

async function connect(deps: DoorDeps): Promise<Client> {
  const server = await createDoorMcpServer(deps);
  const client = new Client({ name: "door-freshness-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  closers.push(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

describe("door-freshness helpers", () => {
  it("detects explicitly asked sources without false positives on substrings", () => {
    expect(detectAskedSources("Ed labs")).toEqual(["campus-ed"]);
    expect(detectAskedSources("posted on EdStem or Moodle")).toEqual(["campus-ed", "campus-moodle"]);
    expect(detectAskedSources("OnTrack resubmissions")).toEqual(["campus-ontrack"]);
    expect(detectAskedSources("Canvas quiz")).toEqual(["campus-canvas"]);
    expect(detectAskedSources("Gmail receipt")).toEqual(["gmail"]);
    expect(detectAskedSources("3.1P", "task")).toEqual(["campus-ontrack"]);
    expect(detectAskedSources("receipt", "email")).toEqual(["gmail"]);
    // Words containing "ed" must not trigger campus-ed.
    expect(detectAskedSources("extended graded submitted edited")).toEqual([]);
  });

  it("uses lastOkAt rather than a failed lastSyncAt", () => {
    expect(effectiveLastOkAt({ lastSyncAt: SYNC_9AM, lastError: null })).toBe(SYNC_9AM);
    expect(effectiveLastOkAt({ lastSyncAt: SYNC_9AM, lastOkAt: SYNC_YESTERDAY_9AM, lastError: "pull:unauthorized" })).toBe(SYNC_YESTERDAY_9AM);
    expect(effectiveLastOkAt({ lastSyncAt: SYNC_9AM, lastError: "pull:unauthorized" })).toBeNull();
  });

  it("formats local wall time and falls back to UTC on invalid zones", () => {
    expect(formatLocalSyncTime(SYNC_9AM, "Australia/Melbourne")).toBe("Wed 22 Apr 09:00");
    expect(formatLocalSyncTime(SYNC_9AM, "Not/A_Zone")).toBe("Tue 21 Apr 23:00");
  });

  it("formats one-line freshness caveats for empty, scoped, failing, and missing-source cases", () => {
    const sources: FreshnessSource[] = [
      { id: "campus-ed", label: "Ed", configured: true, lastOkAt: SYNC_9AM, lastError: null, items: 120 },
      { id: "campus-moodle", label: "Moodle", configured: true, lastOkAt: SYNC_9AM, lastError: null, items: 30 },
      { id: "campus-ontrack", label: "OnTrack", configured: true, lastOkAt: SYNC_9AM, lastError: null, items: 9 },
    ];

    expect(formatSyncFreshnessLine(sources, "Australia/Melbourne", { courseSources: ["campus-ed", "campus-moodle"] })).toBe(
      "Last successful sync (Australia/Melbourne): Ed Wed 22 Apr 09:00, Moodle Wed 22 Apr 09:00 — anything posted after that is not in unicorn yet.",
    );

    const failing: FreshnessSource[] = [
      { id: "campus-ed", label: "Ed", configured: true, lastOkAt: SYNC_YESTERDAY_9AM, lastError: "pull:unauthorized", items: 120 },
      { id: "campus-moodle", label: "Moodle", configured: true, lastOkAt: SYNC_9AM, lastError: null, items: 30 },
    ];
    expect(formatSyncFreshnessLine(failing, "Australia/Melbourne")).toBe(
      "Last successful sync (Australia/Melbourne): Ed Tue 21 Apr 09:00 (failing: pull:unauthorized), Moodle Wed 22 Apr 09:00 — anything posted after that is not in unicorn yet.",
    );

    expect(formatSyncFreshnessLine(sources, "Australia/Melbourne", { missingSources: ["campus-ontrack"] })).toBe(
      "No OnTrack matches; last successful sync (Australia/Melbourne): OnTrack Wed 22 Apr 09:00 — anything posted after that is not in unicorn yet.",
    );

    expect(formatSyncFreshnessLine(sources, "Australia/Melbourne", { missingSources: ["campus-canvas"] })).toBe(
      "No Canvas matches (not connected to unicorn).",
    );

    expect(formatSyncFreshnessLine([], "Australia/Melbourne")).toBeNull();
  });
});

describe("door empty/no-match sync freshness caveats", () => {
  async function seedDoor(options: { edFailed?: boolean } = {}) {
    const db = await createTestDb();
    const settings = new D1SettingsRepository(db);
    await settings.save({ ...(await settings.get()), timezone: "Australia/Melbourne" });

    const kernel = new Kernel(new D1ItemStore(db), () => new Date(SYNC_9AM));
    await kernel.ingest([
      {
        id: "course:21001",
        source: "campus-ed",
        kind: "course",
        title: "FIT2004 Algorithms",
        timestamp: "2026-03-02T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { platform: "ed", code: "FIT2004", term: "S1 2026", status: "active" }, capabilities: [] }],
      },
      {
        id: "course:30101",
        source: "campus-moodle",
        kind: "course",
        title: "FIT2004 Algorithms",
        timestamp: "2026-03-02T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { platform: "moodle", code: "FIT2004", term: "S1 2026", status: "active" }, capabilities: [] }],
      },
      {
        id: "course:501",
        source: "campus-ontrack",
        kind: "course",
        title: "FIT2099 Object-oriented design",
        timestamp: "2026-03-02T00:00:00.000Z",
        raw: {},
        facets: [{ type: "course-identity", data: { platform: "ontrack", code: "FIT2099", term: "S1 2026", status: "active" }, capabilities: [] }],
      },
      {
        id: "thread:1",
        source: "campus-ed",
        kind: "thread",
        title: "Week 7 notes",
        body: "This week we cover dynamic programming. OnTrack resubmissions close Friday.",
        timestamp: "2026-04-19T23:15:00.000Z",
        raw: { type: "announcement" },
        facets: [
          { type: "course-membership", data: { course: "course:21001" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "author", data: { actor: "ed-user:1", authorRole: "admin" }, capabilities: [{ name: "has-author", primitive: "actor", field: "actor" }] },
        ],
      },
      {
        id: "assessment:1",
        source: "campus-moodle",
        kind: "assessment",
        title: "Assignment 2",
        timestamp: "2026-05-06T13:55:00.000Z",
        raw: {},
        facets: [
          { type: "course-membership", data: { course: "course:30101" }, capabilities: [{ name: "belongs-to-course", primitive: "relation", field: "course" }] },
          { type: "deadline", data: { dueAt: "2026-05-06T13:55:00.000Z" }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] },
          { type: "submission", data: { status: "not_submitted" }, capabilities: [{ name: "has-submission-status", primitive: "state", field: "status" }] },
        ],
      },
    ]);
    await labelStructure(db);

    const lastCycle = {
      at: SYNC_9AM,
      skipped: false,
      sources: [
        options.edFailed
          ? { plugin: "campus-ed", lastSyncAt: SYNC_9AM, lastOkAt: SYNC_YESTERDAY_9AM, failingSince: SYNC_9AM, lastError: "pull:unauthorized" }
          : { plugin: "campus-ed", lastSyncAt: SYNC_9AM, lastOkAt: SYNC_9AM, failingSince: null, lastError: null },
        { plugin: "campus-moodle", lastSyncAt: SYNC_9AM, lastOkAt: SYNC_9AM, failingSince: null, lastError: null },
        { plugin: "campus-ontrack", lastSyncAt: SYNC_9AM, lastOkAt: SYNC_9AM, failingSince: null, lastError: null },
      ],
    };
    await db
      .prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('last_cycle', ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at")
      .bind(JSON.stringify(lastCycle), SYNC_9AM)
      .run();

    const repo = new D1DoorRepository(db, () => NOW);
    const client = await connect({
      briefs: new D1BriefStore(db, () => NOW),
      memory: new D1MemoryStore(db, () => NOW),
      repo,
      settings,
      schedulerStatus: async () => ({ running: true }),
      now: () => NOW,
      db,
    });
    return { client, repo };
  }

  it("adds one short local-time freshness line on empty search_items, scoped to the course's sources", async () => {
    const { client } = await seedDoor();

    const empty = await client.callTool({ name: "search_items", arguments: { query: "Thursday labs zoom", course: "FIT2004" } });
    const text = textOf(empty);
    const structured = empty.structuredContent as Record<string, unknown>;

    expect(text).toContain('No items match "Thursday labs zoom".');
    expect(text).toContain(
      "Last successful sync (Australia/Melbourne): Ed Wed 22 Apr 09:00, Moodle Wed 22 Apr 09:00 — anything posted after that is not in unicorn yet.",
    );
    expect(text).not.toContain("OnTrack");
    expect(structured.syncNote).toBe(
      "Last successful sync (Australia/Melbourne): Ed Wed 22 Apr 09:00, Moodle Wed 22 Apr 09:00 — anything posted after that is not in unicorn yet.",
    );
  });

  it("flags when search_items returns hits from another source but none from the asked source", async () => {
    const { client } = await seedDoor();

    // Matches the Ed thread mentioning "OnTrack resubmissions", with zero OnTrack items.
    const result = await client.callTool({ name: "search_items", arguments: { query: "OnTrack resubmissions", course: "FIT2004" } });
    const text = textOf(result);
    const structured = result.structuredContent as Record<string, unknown>;

    expect(text).toContain("Week 7 notes");
    expect(text).toContain(
      "No OnTrack matches; last successful sync (Australia/Melbourne): OnTrack Wed 22 Apr 09:00 — anything posted after that is not in unicorn yet.",
    );
    expect(structured.syncNote).toContain("No OnTrack matches");
  });

  it("keeps normal non-empty search_items, course, changes_since, and upcoming results free of sync caveats", async () => {
    const { client, repo } = await seedDoor();
    const statusSpy = vi.spyOn(repo, "sourceStatus");

    const searchHit = await client.callTool({ name: "search_items", arguments: { query: "dynamic programming", course: "FIT2004" } });
    const courseHit = await client.callTool({ name: "course", arguments: { code: "FIT2004" } });
    const changesHit = await client.callTool({ name: "changes_since", arguments: { course: "FIT2004" } });
    const upcomingHit = await client.callTool({ name: "upcoming", arguments: { days: 30, course: "FIT2004" } });

    for (const res of [searchHit, courseHit, changesHit, upcomingHit]) {
      expect(textOf(res)).not.toContain("Last successful sync");
      expect((res.structuredContent as Record<string, unknown>).syncNote).toBeUndefined();
    }
    expect(statusSpy).not.toHaveBeenCalled();
  });

  it("adds freshness lines to empty course, empty changes_since, and empty upcoming results", async () => {
    const { client } = await seedDoor();

    const missingCourse = await client.callTool({ name: "course", arguments: { code: "FIT9999" } });
    expect(textOf(missingCourse)).toContain('No course matches "FIT9999".');
    expect(textOf(missingCourse)).toContain(
      "Last successful sync (Australia/Melbourne): Ed Wed 22 Apr 09:00, Moodle Wed 22 Apr 09:00, OnTrack Wed 22 Apr 09:00 — anything posted after that is not in unicorn yet.",
    );

    const emptyCourse = await client.callTool({ name: "course", arguments: { code: "FIT2099" } });
    expect(textOf(emptyCourse)).toContain("# FIT2099 (S1 2026) — FIT2099 Object-oriented design");
    expect(textOf(emptyCourse)).toContain(
      "Last successful sync (Australia/Melbourne): OnTrack Wed 22 Apr 09:00 — anything posted after that is not in unicorn yet.",
    );

    const emptyChanges = await client.callTool({ name: "changes_since", arguments: { course: "FIT2004", since: "2026-04-22" } });
    expect(textOf(emptyChanges)).toContain("No changes since cursor");
    expect(textOf(emptyChanges)).toContain(
      "Last successful sync (Australia/Melbourne): Ed Wed 22 Apr 09:00, Moodle Wed 22 Apr 09:00 — anything posted after that is not in unicorn yet.",
    );

    const emptyUpcoming = await client.callTool({ name: "upcoming", arguments: { days: 7, course: "FIT2004" } });
    expect(textOf(emptyUpcoming)).toContain("Nothing due in the next 7 days.");
    expect(textOf(emptyUpcoming)).toContain(
      "Last successful sync (Australia/Melbourne): Ed Wed 22 Apr 09:00, Moodle Wed 22 Apr 09:00 — anything posted after that is not in unicorn yet.",
    );
  });

  it("reports the last successful sync time (not the failed attempt) when a source is failing", async () => {
    const { client } = await seedDoor({ edFailed: true });

    const empty = await client.callTool({ name: "search_items", arguments: { query: "labs", course: "FIT2004" } });
    expect(textOf(empty)).toContain(
      "Last successful sync (Australia/Melbourne): Ed Tue 21 Apr 09:00 (failing: pull:unauthorized), Moodle Wed 22 Apr 09:00 — anything posted after that is not in unicorn yet.",
    );

    const status = await client.callTool({ name: "status", arguments: {} });
    expect(textOf(status)).toContain("Ed (campus-ed) — 2 items — last successful sync Tue 21 Apr 09:00 — last attempt Wed 22 Apr 09:00 — error: pull:unauthorized");
    expect(textOf(status)).toContain("Moodle (campus-moodle) — 2 items — last sync Wed 22 Apr 09:00");
  });

  it("reads courseSources and lastOkAt from D1DoorRepository", async () => {
    const { repo } = await seedDoor({ edFailed: true });

    expect((await repo.courseSources("FIT2004")).sort()).toEqual(["campus-ed", "campus-moodle"]);
    const status = await repo.sourceStatus();
    const ed = status.sources.find((source) => source.id === "campus-ed")!;
    expect(ed.lastSyncAt).toBe(SYNC_9AM);
    expect(ed.lastOkAt).toBe(SYNC_YESTERDAY_9AM);
    expect(ed.failingSince).toBe(SYNC_9AM);
    expect(ed.lastError).toBe("pull:unauthorized");
  });

  it("skips freshness call overhead on mock repositories with non-empty results", async () => {
    const sourceStatus = vi.fn().mockResolvedValue({
      sources: [{ id: "campus-ed", label: "Ed", lastSyncAt: SYNC_9AM, lastError: null, items: 5 }],
      latestCursor: "1",
      lastCycleAt: SYNC_9AM,
    });
    const sample: ItemSummary = {
      source: "campus-ed",
      itemId: "thread:1",
      kind: "thread",
      title: "Ed announcement",
      url: null,
      timestamp: SYNC_9AM,
      dueAt: null,
      state: null,
      course: "FIT2004",
      bucket: "course/FIT2004/general",
      topic: null,
      labeledBy: "structure",
      unlabeled: false,
      staff: true,
      snippet: "Hello",
    };
    const repo: DoorRepository = {
      changesSince: vi.fn().mockResolvedValue({ events: [], nextCursor: "1", hasMore: false, counts: {} } satisfies ChangesPage),
      course: vi.fn().mockResolvedValue({ query: "FIT2004", code: null, title: null, term: null, ambiguous: false, sources: [], buckets: [], unlabeled: [] } satisfies CourseView),
      life: vi.fn(),
      searchItems: vi.fn().mockResolvedValue([sample]),
      upcoming: vi.fn().mockResolvedValue([]),
      getPlan: vi.fn().mockResolvedValue(null),
      savePlan: vi.fn(),
      plannedSubjects: vi.fn().mockResolvedValue(new Set()),
      labelItems: vi.fn(),
      listKnownCourseCodes: vi.fn().mockResolvedValue([]),
      unlabeledItems: vi.fn().mockResolvedValue([]),
      sourceStatus,
    };
    const client = await connect({
      briefs: { list: vi.fn().mockResolvedValue([]), markRead: vi.fn(), insert: vi.fn(), prune: vi.fn(), exists: vi.fn(), latestByKind: vi.fn() } as unknown as D1BriefStore,
      memory: { get: vi.fn().mockResolvedValue({ domain: "corrections", content: "", updatedAt: "" }), list: vi.fn().mockResolvedValue([]), save: vi.fn() } as unknown as MemoryStore,
      repo,
      settings: { get: vi.fn().mockResolvedValue({ retentionDays: 180, syncEnabled: true, timezone: "Australia/Melbourne" }), save: vi.fn() } as unknown as SettingsRepository,
      schedulerStatus: async () => ({ running: true }),
      now: () => NOW,
    });

    // Query explicitly asks for Ed, and result includes campus-ed -> no freshness note, no sourceStatus call.
    const matched = await client.callTool({ name: "search_items", arguments: { query: "Ed announcement" } });
    expect(textOf(matched)).not.toContain("Last successful sync");
    expect(sourceStatus).not.toHaveBeenCalled();
  });
});
