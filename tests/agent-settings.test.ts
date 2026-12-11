import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { builtinSections, SettingsRegistry, type SourceState } from "../src/agent-settings";
import type { BriefStore } from "../src/briefs";
import { createDoorMcpServer, type DoorDeps } from "../src/mcp/door";
import type { DoorRepository } from "../src/mcp/door-repository";
import type { MemoryStore } from "../src/memory";
import { NotificationStore } from "../src/notify/store";
import { DEFAULT_BOARD, loadBoard } from "../src/panel-board";
import { D1ManifestStore } from "../src/plugins/declarative/store";
import { D1SettingsRepository, isValidTimeZone } from "../src/settings";
import { createTestDb } from "./support/sqlite-d1";

const SOURCES: SourceState[] = [
  { id: "ed", label: "Ed Discussion", connected: true, lastSyncAt: "2026-09-26T09:00:00.000Z", lastError: null },
  { id: "moodle", label: "Moodle", connected: true, lastSyncAt: "2026-09-26T09:00:00.000Z", lastError: null },
  { id: "canvas", label: "Canvas", connected: false, lastSyncAt: null, lastError: null },
  { id: "gmail", label: "Gmail", connected: false, lastSyncAt: null, lastError: null },
];

async function setup() {
  const db = await createTestDb();
  const settings = new D1SettingsRepository(db);
  const notifications = new NotificationStore(db, "admin-secret");
  const registry = new SettingsRegistry(builtinSections({ db, settings, isValidTimeZone, notifications, sourceStates: async () => SOURCES }));
  return { db, settings, notifications, registry };
}

describe("settings registry (ADR-0060)", () => {
  it("reads every section, with no secret in it", async () => {
    const { registry } = await setup();
    const all = await registry.read();
    expect(Object.keys(all).slice(0, 5)).toEqual(["general", "sources", "gmail", "notifications", "overview"]);
    expect(all.general).toEqual({ timezone: "Australia/Melbourne", gradeScale: "percent", askClient: null, syncEnabled: true, retentionDays: 180 });
    expect(all.sources!.moodle).toMatchObject({ enabled: true, connected: true });
    expect(all.notifications!.quietHours).toEqual({ start: 23, end: 8 });
    expect(all.notifications!.channels).toEqual({ webpush: false, ntfy: false, telegram: false, discord: false, email: false });
    expect(all.overview!.widgets).toEqual(DEFAULT_BOARD);
  });

  it("plans without saving, then saves only with the plan's token", async () => {
    const { registry, settings } = await setup();
    const changes = { general: { timezone: "Asia/Shanghai", gradeScale: "monash" } };
    const preview = await registry.apply(changes);
    expect(preview.applied).toBe(false);
    expect(preview.changes).toEqual([
      { setting: "general.timezone", from: "Australia/Melbourne", to: "Asia/Shanghai" },
      { setting: "general.gradeScale", from: "percent", to: "monash" },
    ]);
    expect(preview.token).toMatch(/^[0-9a-f]{12}$/);
    expect((await settings.get()).timezone).toBe("Australia/Melbourne");

    const wrong = await registry.apply(changes, "000000000000");
    expect(wrong).toMatchObject({ applied: false, stale: true });
    expect((await settings.get()).timezone).toBe("Australia/Melbourne");

    const saved = await registry.apply(changes, preview.token);
    expect(saved.applied).toBe(true);
    expect(saved.undo).toEqual({ general: { timezone: "Australia/Melbourne", gradeScale: "percent" } });
    expect(await settings.get()).toMatchObject({ timezone: "Asia/Shanghai", gradeScale: "monash" });
  });

  it("refuses a token once the settings moved under it", async () => {
    const { registry, settings } = await setup();
    const changes = { general: { retentionDays: 90 } };
    const preview = await registry.apply(changes);
    await settings.save({ ...(await settings.get()), retentionDays: 120 });
    const result = await registry.apply(changes, preview.token);
    expect(result).toMatchObject({ applied: false, stale: true });
    expect(result.changes[0]).toEqual({ setting: "general.retentionDays", from: 120, to: 90 });
    expect((await settings.get()).retentionDays).toBe(120);
  });

  it("checks every field the way the panel does, and names what is wrong", async () => {
    const { registry } = await setup();
    await expect(registry.plan({ general: { timezone: "Mars/Olympus" } })).rejects.toThrow(/general\.timezone: must be an IANA time zone/);
    await expect(registry.plan({ general: { retentionDays: 3 } })).rejects.toThrow(/general\.retentionDays/);
    await expect(registry.plan({ general: { colour: "pink" } })).rejects.toThrow(/general/);
    await expect(registry.plan({ nope: { a: 1 } })).rejects.toThrow(/Unknown section "nope"/);
    await expect(registry.plan({ notifications: { remindHours: [5] } })).rejects.toThrow(/72, 48, 24, 3/);
    await expect(registry.plan({ overview: { widgets: [{ id: "due" }, { id: "due" }] } })).rejects.toThrow(/once/);
    await expect(registry.plan({ gmail: { domains: ["not a domain"] } })).rejects.toThrow(/gmail\.domains/);
  });

  it("never takes a sign-in or a channel through an agent", async () => {
    const { registry } = await setup();
    await expect(registry.plan({ sources: { canvas: { connected: true } } })).rejects.toThrow(/sources\.\*\.connected is read-only.*panel/);
    await expect(registry.plan({ notifications: { channels: { ntfy: true } } })).rejects.toThrow(/notifications\.channels is read-only/);
    await expect(registry.plan({ sources: { gmail: { enabled: true } } })).rejects.toThrow(/Gmail is not connected/);
  });

  it("pauses and resumes sources, and lists an unconnected one on /settings when turned on", async () => {
    const { registry, settings } = await setup();
    const off = await registry.apply({ sources: { moodle: { enabled: false } } });
    await registry.apply({ sources: { moodle: { enabled: false } } }, off.token);
    expect((await settings.get()).disabledSources).toEqual(["moodle"]);

    const plan = await registry.apply({ sources: { moodle: { enabled: true }, canvas: { enabled: true } } });
    expect(plan.changes).toEqual([{ setting: "sources.moodle.enabled", from: false, to: true }]);
    expect(plan.warnings).toEqual([]);
    const canvas = await registry.apply({ sources: { canvas: { enabled: false } } });
    await registry.apply({ sources: { canvas: { enabled: false } } }, canvas.token);
    const back = await registry.apply({ sources: { canvas: { enabled: true } } });
    expect(back.warnings.join(" ")).toMatch(/Canvas is not signed in yet/);
    await registry.apply({ sources: { canvas: { enabled: true } } }, back.token);
    expect((await settings.get()).addedSources).toEqual(["canvas"]);
    await registry.apply({ sources: { moodle: { enabled: true } } }, (await registry.apply({ sources: { moodle: { enabled: true } } })).token);
    expect((await settings.get()).disabledSources).toEqual([]);
  });

  it("switches Gmail through its manifest", async () => {
    const db = await createTestDb();
    const settings = new D1SettingsRepository(db);
    const gmail = { ...SOURCES[3]!, connected: true };
    const registry = new SettingsRegistry(
      builtinSections({ db, settings, isValidTimeZone, notifications: new NotificationStore(db, "admin-secret"), sourceStates: async () => [...SOURCES.slice(0, 3), gmail] }),
    );
    const setEnabled = vi.spyOn(D1ManifestStore.prototype, "setEnabled").mockResolvedValue();
    const current = (await registry.read(["sources"])).sources!.gmail as { enabled: boolean };
    const plan = await registry.apply({ sources: { gmail: { enabled: !current.enabled } } });
    await registry.apply({ sources: { gmail: { enabled: !current.enabled } } }, plan.token);
    expect(setEnabled).toHaveBeenCalledWith("gmail", !current.enabled);
    expect((await settings.get()).disabledSources).toEqual([]);
    setEnabled.mockRestore();
  });

  it("changes notification rules and quiet hours, and warns when no channel is set up", async () => {
    const { registry, notifications } = await setup();
    const changes = { notifications: { grade: false, remindHours: [3, 72], quietHours: null } };
    const plan = await registry.apply(changes);
    expect(plan.changes).toEqual([
      { setting: "notifications.grade", from: true, to: false },
      { setting: "notifications.remindHours", from: [48, 24], to: [72, 3] },
      { setting: "notifications.quietHours", from: { start: 23, end: 8 }, to: null },
    ]);
    expect(plan.warnings.join(" ")).toMatch(/No notification channel/);
    await registry.apply(changes, plan.token);
    expect(await notifications.prefs()).toMatchObject({ grade: false, remindHours: [72, 3], quietStart: null, quietEnd: null });
  });

  it("rearranges the Overview board and resets it", async () => {
    const { registry, db } = await setup();
    const widgets = [
      { id: "plan", size: "l" },
      { id: "due", size: "m" },
    ];
    const plan = await registry.apply({ overview: { widgets } });
    await registry.apply({ overview: { widgets } }, plan.token);
    expect(await loadBoard(db)).toEqual(widgets);
    const reset = await registry.apply({ overview: { widgets: "default" } });
    await registry.apply({ overview: { widgets: "default" } }, reset.token);
    expect(await loadBoard(db)).toEqual(DEFAULT_BOARD);
  });

  it("says when there is nothing to change", async () => {
    const { registry } = await setup();
    const plan = await registry.apply({ general: { timezone: "Australia/Melbourne" } }, "anything");
    expect(plan).toMatchObject({ applied: false, changes: [], token: "" });
  });
});

describe("door get_settings / update_settings", () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  async function connect(agentSettings: DoorDeps["agentSettings"]) {
    const settings = agentSettings ? undefined : { get: vi.fn().mockResolvedValue({ timezone: "Australia/Melbourne" }), save: vi.fn() };
    const deps = {
      briefs: { list: vi.fn().mockResolvedValue([]) } as unknown as BriefStore,
      memory: { list: vi.fn().mockResolvedValue([]) } as unknown as MemoryStore,
      repo: { upcoming: vi.fn().mockResolvedValue([]) } as unknown as DoorRepository,
      settings: (settings ?? { get: vi.fn().mockResolvedValue({ timezone: "Australia/Melbourne" }), save: vi.fn() }) as never,
      schedulerStatus: vi.fn().mockResolvedValue({ running: true }),
      now: () => new Date("2026-09-26T10:00:00.000Z"),
      agentSettings,
      rpcMethod: "tools/call",
    } satisfies DoorDeps;
    const server = await createDoorMcpServer(deps);
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    closers.push(async () => {
      await client.close();
      await server.close();
    });
    return client;
  }

  const text = (result: Awaited<ReturnType<Client["callTool"]>>) => (result.content as Array<{ text: string }>)[0]!.text;

  it("reads settings with what each field accepts, and points at the panel for secrets", async () => {
    const { registry } = await setup();
    const client = await connect({ registry, panelUrl: "https://unicorn.example" });
    const result = await client.callTool({ name: "get_settings", arguments: { section: "general" } });
    expect(result.isError).toBeFalsy();
    expect(text(result)).toContain('"timezone": "Australia/Melbourne"');
    expect(text(result)).toContain("`gradeScale` (monash | melbourne | uk | us | percent)");
    expect(text(result)).toContain("https://unicorn.example/panel/settings");
  });

  it("plans first, saves with the token, and hands back the undo", async () => {
    const { registry, settings } = await setup();
    const client = await connect({ registry, panelUrl: null });
    const changes = { general: { syncEnabled: false } };
    const plan = await client.callTool({ name: "update_settings", arguments: { changes } });
    expect(text(plan)).toContain("Plan (nothing saved yet)");
    expect(text(plan)).toContain("general.syncEnabled: true → false");
    expect(text(plan)).toContain("Sync stops");
    expect((await settings.get()).syncEnabled).toBe(true);
    const token = (plan.structuredContent as { token: string }).token;

    const saved = await client.callTool({ name: "update_settings", arguments: { changes, confirm: token } });
    expect(text(saved)).toContain("Saved.");
    expect(text(saved)).toContain('update_settings({changes: {"general":{"syncEnabled":true}}})');
    expect((await settings.get()).syncEnabled).toBe(false);
  });

  it("returns a coded error for a bad change", async () => {
    const { registry } = await setup();
    const client = await connect({ registry, panelUrl: null });
    const result = await client.callTool({ name: "update_settings", arguments: { changes: { sources: { moodle: { connected: false } } } } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/^Error \(invalid_change\)/);
  });

  it("says so when the deployment has no settings hub", async () => {
    const client = await connect(undefined);
    const result = await client.callTool({ name: "get_settings", arguments: {} });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("settings_unavailable");
  });
});
