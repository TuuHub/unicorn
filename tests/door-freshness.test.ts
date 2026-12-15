import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { D1BriefStore } from "../src/briefs";
import { labelStructure } from "../src/kernel/courses";
import { D1ItemStore } from "../src/kernel/d1-item-store";
import { Kernel } from "../src/kernel/kernel";
import { buildInstructions, createDoorMcpServer, FAILING_SOURCE_LINE, type DoorDeps } from "../src/mcp/door";
import {
  detectAskedSources,
  effectiveFailingSince,
  effectiveLastOkAt,
  formatFailingSourcesWarning,
  formatLocalSyncTime,
  formatSyncFreshnessLine,
  isAuthSyncError,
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
const SYNC_SUN_9AM = "2026-04-18T23:00:00.000Z"; // Sun 19 Apr 2026 09:00 Australia/Melbourne
const SYNC_SAT_9AM = "2026-04-17T23:00:00.000Z"; // Sat 18 Apr 2026 09:00 Australia/Melbourne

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

  it("resolves effectiveFailingSince and classifies auth vs transient sync errors", () => {
    expect(effectiveFailingSince({ lastSyncAt: SYNC_9AM, lastError: null })).toBeNull();
    expect(effectiveFailingSince({ lastSyncAt: SYNC_9AM, failingSince: SYNC_SUN_9AM, lastError: "pull:http_303" })).toBe(SYNC_SUN_9AM);
    expect(effectiveFailingSince({ lastSyncAt: SYNC_9AM, lastError: "pull:unauthorized" })).toBe(SYNC_9AM);

    expect(isAuthSyncError("campus-ed", "pull:unauthorized")).toBe(true);
    expect(isAuthSyncError("campus-ontrack", "pull:unauthorized")).toBe(true);
    expect(isAuthSyncError("campus-moodle", "pull:http_303")).toBe(true);
    expect(isAuthSyncError("campus-moodle", "pull:session_expired")).toBe(true);
    expect(isAuthSyncError("campus-moodle", "pull:sesskey_missing")).toBe(true);
    expect(isAuthSyncError("campus-moodle", "pull:okta_mfa_required")).toBe(true);
    expect(isAuthSyncError("campus-ed", "pull:timeout")).toBe(false);
    expect(isAuthSyncError("campus-moodle", "pull:http_503")).toBe(false);
    expect(isAuthSyncError("campus-ed", "pull:http_303")).toBe(false);
  });

  it("formats one-line top warnings only for relevant failing sources", () => {
    const healthy: FreshnessSource[] = [
      { id: "campus-ed", label: "Ed", configured: true, lastOkAt: SYNC_9AM, failingSince: null, lastError: null, items: 10 },
    ];
    expect(formatFailingSourcesWarning(healthy, "Australia/Melbourne", ["campus-ed"])).toBeNull();

    const moodle3d: FreshnessSource[] = [
      { id: "campus-ed", label: "Ed", configured: true, lastOkAt: SYNC_9AM, failingSince: null, lastError: null, items: 10 },
      { id: "campus-moodle", label: "Moodle", configured: true, lastOkAt: SYNC_SAT_9AM, failingSince: SYNC_SUN_9AM, lastError: "pull:http_303", items: 30 },
    ];
    expect(formatFailingSourcesWarning(moodle3d, "Australia/Melbourne", ["campus-ed"])).toBeNull();
    expect(formatFailingSourcesWarning(moodle3d, "Australia/Melbourne", [])).toBeNull();
    expect(formatFailingSourcesWarning(moodle3d, "Australia/Melbourne", ["campus-moodle", "campus-ed"])).toBe(
      "Warning (Australia/Melbourne): Moodle sign-in expired (sync failing since Sun 19 Apr 09:00) — data from it is as of Sat 18 Apr 09:00 and may be out of date; ask the student to sign in again on the unicorn panel's Sources page.",
    );

    const transient: FreshnessSource[] = [
      { id: "campus-ed", label: "Ed", configured: true, lastOkAt: SYNC_YESTERDAY_9AM, failingSince: SYNC_9AM, lastError: "pull:timeout", items: 10 },
    ];
    expect(formatFailingSourcesWarning(transient, "Australia/Melbourne", ["campus-ed"])).toBe(
      "Warning (Australia/Melbourne): Ed sync failing since Wed 22 Apr 09:00 (pull:timeout) — data from it is as of Tue 21 Apr 09:00 and may be out of date; ask the student to check or sign in again on the unicorn panel's Sources page.",
    );

    const neverSynced: FreshnessSource[] = [
      { id: "campus-ontrack", label: "OnTrack", configured: true, lastOkAt: null, failingSince: SYNC_9AM, lastError: "pull:unauthorized", items: 0 },
    ];
    expect(formatFailingSourcesWarning(neverSynced, "Australia/Melbourne", ["campus-ontrack"])).toBe(
      "Warning (Australia/Melbourne): OnTrack sign-in expired (sync failing since Wed 22 Apr 09:00) — no successful sync recorded, so data from it may be out of date or missing; ask the student to sign in again on the unicorn panel's Sources page.",
    );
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
  async function seedDoor(options: { edFailed?: boolean; moodleFailed3d?: boolean; ontrackFailed?: boolean; withBrief?: boolean } = {}) {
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
        options.moodleFailed3d
          ? { plugin: "campus-moodle", lastSyncAt: SYNC_9AM, lastOkAt: SYNC_SAT_9AM, failingSince: SYNC_SUN_9AM, lastError: "pull:http_303" }
          : { plugin: "campus-moodle", lastSyncAt: SYNC_9AM, lastOkAt: SYNC_9AM, failingSince: null, lastError: null },
        options.ontrackFailed
          ? { plugin: "campus-ontrack", lastSyncAt: SYNC_9AM, lastOkAt: SYNC_YESTERDAY_9AM, failingSince: SYNC_9AM, lastError: "pull:unauthorized" }
          : { plugin: "campus-ontrack", lastSyncAt: SYNC_9AM, lastOkAt: SYNC_9AM, failingSince: null, lastError: null },
      ],
    };
    await db
      .prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('last_cycle', ?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at")
      .bind(JSON.stringify(lastCycle), SYNC_9AM)
      .run();

    const briefs = new D1BriefStore(db, () => NOW);
    if (options.withBrief) {
      await briefs.insert({
        id: "digest:2026-04-22",
        kind: "digest",
        subject: "2026-04-22",
        title: "unicorn daily digest — 2026-04-22",
        body: "## Due soon\n- Assignment 2 — due Wed 6 May",
      });
    }

    const repo = new D1DoorRepository(db, () => NOW);
    const client = await connect({
      briefs,
      memory: new D1MemoryStore(db, () => NOW),
      repo,
      settings,
      schedulerStatus: async () => ({ running: true }),
      now: () => NOW,
      db,
    });
    return { client, repo, db };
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
      expect(textOf(res)).not.toContain("Warning (");
      expect((res.structuredContent as Record<string, unknown>).syncNote).toBeUndefined();
      expect((res.structuredContent as Record<string, unknown>).syncWarning).toBeUndefined();
    }
    // D1DoorRepository checks failingSources via last_cycle only, never calling full sourceStatus().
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

  it("prepends one failing-source warning at the top of tool results touching a failing source", async () => {
    const { client, repo } = await seedDoor({ moodleFailed3d: true, withBrief: true });
    const expectedWarning =
      "Warning (Australia/Melbourne): Moodle sign-in expired (sync failing since Sun 19 Apr 09:00) — data from it is as of Sat 18 Apr 09:00 and may be out of date; ask the student to sign in again on the unicorn panel's Sources page.";

    const upcoming = await client.callTool({ name: "upcoming", arguments: { days: 30, course: "FIT2004" } });
    const course = await client.callTool({ name: "course", arguments: { code: "FIT2004" } });
    const search = await client.callTool({ name: "search_items", arguments: { query: "Assignment 2", course: "FIT2004" } });
    const changes = await client.callTool({ name: "changes_since", arguments: { course: "FIT2004" } });
    const briefs = await client.callTool({ name: "get_briefs", arguments: {} });
    const playbook = await client.callTool({ name: "run_playbook", arguments: { name: "weekly-plan" } });

    for (const res of [upcoming, course, search, changes, briefs, playbook]) {
      const text = textOf(res);
      expect(text.startsWith(`${expectedWarning}\n\n`)).toBe(true);
      // Appears once at the top, never repeated per item.
      expect(text.split("Warning (Australia/Melbourne):").length - 1).toBe(1);
      expect((res.structuredContent as Record<string, unknown>).syncWarning).toBe(expectedWarning);
    }

    const status = await client.callTool({ name: "status", arguments: {} });
    expect(textOf(status)).toContain(
      "Moodle (campus-moodle) — 2 items — last successful sync Sat 18 Apr 09:00 — last attempt Wed 22 Apr 09:00 — failing since Sun 19 Apr 09:00 — error: pull:http_303",
    );

    const failing = await repo.failingSources();
    expect(failing).toEqual([
      expect.objectContaining({
        id: "campus-moodle",
        lastOkAt: SYNC_SAT_9AM,
        failingSince: SYNC_SUN_9AM,
        lastError: "pull:http_303",
      }),
    ]);
  });

  it("omits failing-source warnings when a tool result does not touch the failing source", async () => {
    // OnTrack only belongs to FIT2099, not FIT2004.
    const { client } = await seedDoor({ ontrackFailed: true });

    const course2004 = await client.callTool({ name: "course", arguments: { code: "FIT2004" } });
    const upcoming2004 = await client.callTool({ name: "upcoming", arguments: { days: 30, course: "FIT2004" } });
    const search2004 = await client.callTool({ name: "search_items", arguments: { query: "Assignment 2", course: "FIT2004" } });
    const changes2004 = await client.callTool({ name: "changes_since", arguments: { course: "FIT2004" } });

    for (const res of [course2004, upcoming2004, search2004, changes2004]) {
      expect(textOf(res)).not.toContain("Warning (");
      expect((res.structuredContent as Record<string, unknown>).syncWarning).toBeUndefined();
    }

    // FIT2099, unscoped upcoming, and an OnTrack query DO surface the OnTrack warning at the top.
    const expectedOnTrack =
      "Warning (Australia/Melbourne): OnTrack sign-in expired (sync failing since Wed 22 Apr 09:00) — data from it is as of Tue 21 Apr 09:00 and may be out of date; ask the student to sign in again on the unicorn panel's Sources page.";
    const course2099 = await client.callTool({ name: "course", arguments: { code: "FIT2099" } });
    const searchOnTrack = await client.callTool({ name: "search_items", arguments: { query: "OnTrack resubmissions" } });
    const globalUpcoming = await client.callTool({ name: "upcoming", arguments: { days: 30 } });

    for (const res of [course2099, searchOnTrack, globalUpcoming]) {
      expect(textOf(res).startsWith(`${expectedOnTrack}\n\n`)).toBe(true);
      expect((res.structuredContent as Record<string, unknown>).syncWarning).toBe(expectedOnTrack);
    }
  });

  it("does not warn about a failing Ed source on an unscoped search that only returns Moodle items", async () => {
    const { client } = await seedDoor({ edFailed: true });

    const moodleOnly = await client.callTool({ name: "search_items", arguments: { query: "Assignment 2" } });
    expect(textOf(moodleOnly)).toContain("Assignment 2");
    expect(textOf(moodleOnly)).not.toContain("Warning (");
    expect((moodleOnly.structuredContent as Record<string, unknown>).syncWarning).toBeUndefined();

    const edHit = await client.callTool({ name: "search_items", arguments: { query: "dynamic programming" } });
    expect(textOf(edHit)).toMatch(
      /^Warning \(Australia\/Melbourne\): Ed sign-in expired \(sync failing since Wed 22 Apr 09:00\) — data from it is as of Tue 21 Apr 09:00 and may be out of date; ask the student to sign in again on the unicorn panel's Sources page\.\n\n/,
    );
  });

  it("falls back to sourceStatus on mock repositories and warns only when a returned source is failing", async () => {
    const sourceStatus = vi
      .fn()
      .mockResolvedValueOnce({
        sources: [{ id: "campus-ed", label: "Ed", lastSyncAt: SYNC_9AM, lastError: null, items: 5 }],
        latestCursor: "1",
        lastCycleAt: SYNC_9AM,
      })
      .mockResolvedValueOnce({
        sources: [{ id: "campus-ed", label: "Ed", lastSyncAt: SYNC_9AM, lastOkAt: SYNC_YESTERDAY_9AM, failingSince: SYNC_9AM, lastError: "pull:unauthorized", items: 5 }],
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

    const healthy = await client.callTool({ name: "search_items", arguments: { query: "Ed announcement" } });
    expect(textOf(healthy)).not.toContain("Last successful sync");
    expect(textOf(healthy)).not.toContain("Warning (");
    expect((healthy.structuredContent as Record<string, unknown>).syncWarning).toBeUndefined();

    const failing = await client.callTool({ name: "search_items", arguments: { query: "Ed announcement" } });
    expect(textOf(failing)).toMatch(/^Warning \(Australia\/Melbourne\): Ed sign-in expired/);
    expect((failing.structuredContent as Record<string, unknown>).syncWarning).toContain("Ed sign-in expired");
  });

  it("keeps the failing-source instruction inside the 2,048-character header and SOUL", () => {
    const instructions = buildInstructions([], NOW, [], { timeZone: "Australia/Melbourne" });
    expect(instructions.slice(0, 2048)).toContain(FAILING_SOURCE_LINE);
    expect(instructions).toContain("sign in again on the unicorn panel's Sources page");
  });
});
