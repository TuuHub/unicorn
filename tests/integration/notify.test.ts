// Notifications (ADR-0055) against the real schema: changes the kernel writes become one message
// per cycle, delivered once per channel, held in quiet hours, retried on failure.

import { beforeEach, describe, expect, it } from "vitest";
import { D1ItemStore } from "../../src/kernel/d1-item-store";
import { Kernel } from "../../src/kernel/kernel";
import type { ItemInput } from "../../src/kernel/types";
import { runNotifications, type NotifySourceResult } from "../../src/notify/run";
import { NotificationStore, DEFAULT_PREFS } from "../../src/notify/store";
import { handlePanel, type PanelRuntime } from "../../src/panel";
import { computeCsrfToken } from "../../src/settings";
import { createTestDb } from "../support/sqlite-d1";

const ADMIN = "admin-secret";
const ZONE = "Australia/Melbourne";
const NOON = new Date("2026-12-02T01:00:00Z"); // 12:00 in Melbourne

function assessment(id: string, dueAt: string): ItemInput {
  return {
    id,
    source: "campus-moodle",
    kind: "assessment",
    title: `Assignment ${id}`,
    url: `https://moodle.example.edu/${id}`,
    timestamp: dueAt,
    raw: null,
    facets: [{ type: "deadline", data: { dueAt }, capabilities: [{ name: "has-deadline", primitive: "temporal", field: "dueAt" }] }],
  };
}

function inHours(hours: number, from = NOON): string {
  return new Date(from.getTime() + hours * 3_600_000).toISOString();
}

interface Sent {
  url: string;
  body: Record<string, unknown>;
}

function recorder(status = 200) {
  const sent: Sent[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return new Response("{}", { status });
  }) as unknown as typeof fetch;
  return { sent, fetcher };
}

const synced: NotifySourceResult[] = [{ plugin: "campus-moodle", lastError: null, pulled: 3, created: 1 }];

describe("runNotifications (real schema)", () => {
  let db: D1Database;
  let kernel: Kernel;
  let store: NotificationStore;

  beforeEach(async () => {
    db = await createTestDb();
    kernel = new Kernel(new D1ItemStore(db));
    store = new NotificationStore(db, ADMIN);
    await kernel.ingest([assessment("1", inHours(24 * 10)), assessment("2", inHours(24 * 12))]);
  });

  it("does nothing and keeps the cursor at the head while no channel is on", async () => {
    const outcome = await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: synced, previousErrors: {}, now: NOON });
    expect(outcome.status).toBe("off");
    expect(await store.cursor()).toBeGreaterThan(0);
  });

  it("starts from the head when first turned on, then sends one message per cycle, once", async () => {
    await store.saveChannel("ntfy", { server: "https://ntfy.sh", topic: "unicorn-test-topic-1" });
    await store.savePrefs({ ...DEFAULT_PREFS, quietStart: null, quietEnd: null, panelUrl: "https://unicorn.example" });
    const { sent, fetcher } = recorder();

    // History before the channel existed is not replayed.
    expect((await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: NOON, fetcher })).status).toBe("nothing");

    const before = await kernel.ingest([assessment("1", inHours(24 * 11)), assessment("2", inHours(24 * 12)), assessment("3", inHours(24 * 5))]);
    expect(before.events.length).toBe(2);
    const outcome = await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: synced, previousErrors: {}, now: NOON, fetcher });
    expect(outcome).toMatchObject({ status: "queued", lines: 2, delivered: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://ntfy.sh/");
    expect(sent[0].body).toMatchObject({ topic: "unicorn-test-topic-1", title: "2 updates from unicorn", click: "https://unicorn.example/panel/due" });
    expect(String(sent[0].body.message)).toContain("Deadline moved: Assignment 1");
    expect(String(sent[0].body.message)).toContain("New: Assignment 3");

    // Same changes, same cycle again: nothing new.
    await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: synced, previousErrors: {}, now: NOON, fetcher });
    expect(sent).toHaveLength(1);
  });

  it("tells a judged requirement change only when switched on, once per judgment, and says it is Gemini's reading", async () => {
    await store.saveChannel("ntfy", { server: "https://ntfy.sh", topic: "unicorn-test-topic-1" });
    await store.savePrefs({ ...DEFAULT_PREFS, quietStart: null, quietEnd: null });
    const { sent, fetcher } = recorder();
    await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: NOON, fetcher });
    const judge = async (itemId: string, observedAt: string, probability = 0.8, judgeName = "gemini-decision") =>
      db
        .prepare(
          `INSERT INTO annotations (source, item_id, question, answer, probability, judge, model, question_version, input_key, observed_at, created_at, checked_at)
           VALUES ('campus-moodle', ?, 'requirement_change', 'changed', ?, ?, 'gemini-decision-1', 'v', 'k', ?, ?, ?)
           ON CONFLICT (source, item_id, question) DO UPDATE SET observed_at = excluded.observed_at`,
        )
        .bind(itemId, probability, judgeName, observedAt, NOON.toISOString(), NOON.toISOString())
        .run();
    await judge("1", inHours(-2));
    await judge("2", inHours(-24 * 10)); // too old to be news

    // Off by default.
    expect(DEFAULT_PREFS.staffChange).toBe(false);
    expect((await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: NOON, fetcher })).status).toBe("nothing");

    await store.savePrefs({ ...(await store.prefs()), staffChange: true });
    const outcome = await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: NOON, fetcher });
    expect(outcome).toMatchObject({ status: "queued", lines: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ title: "Requirement changed, by Gemini's reading" });
    expect(String(sent[0].body.message)).toContain("Assignment 1");

    // The same judgment is not told twice; a staff reply judged later is.
    await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: NOON, fetcher });
    expect(sent).toHaveLength(1);
    await judge("1", inHours(-1));
    await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: NOON, fetcher });
    expect(sent).toHaveLength(2);

    // More than one batch of judgments: the ones already told never crowd out the rest.
    await kernel.ingest(Array.from({ length: 25 }, (_, n) => assessment(String(10 + n), inHours(24 * 20))));
    for (let n = 0; n < 25; n += 1) await judge(String(10 + n), inHours(-3 - n / 100));
    await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: NOON, fetcher });
    await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: NOON, fetcher });
    const told = await db.prepare("SELECT COUNT(*) AS n FROM notification_marks WHERE key LIKE 'changed:%'").first<{ n: number }>();
    expect(told?.n).toBe(27);
  });

  it("holds messages during quiet hours and sends them after", async () => {
    await store.saveChannel("ntfy", { server: "https://ntfy.sh", topic: "unicorn-test-topic-1" });
    await store.savePrefs({ ...DEFAULT_PREFS, quietStart: 23, quietEnd: 8 });
    const { sent, fetcher } = recorder();
    await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: NOON, fetcher });

    await kernel.ingest([assessment("4", inHours(24 * 6))]);
    const night = new Date("2026-12-02T13:00:00Z"); // 00:00 in Melbourne
    const held = await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: synced, previousErrors: {}, now: night, fetcher });
    expect(held).toMatchObject({ status: "queued", held: true, delivered: 0 });
    expect(sent).toHaveLength(0);

    const morning = new Date("2026-12-02T21:30:00Z"); // 08:30
    await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: synced, previousErrors: {}, now: morning, fetcher });
    expect(sent).toHaveLength(1);
    expect(sent[0].body.title).toBe("New");
  });

  it("retries a failed send with backoff and parks it after the last attempt", async () => {
    await store.saveChannel("ntfy", { server: "https://ntfy.sh", topic: "unicorn-test-topic-1" });
    await store.savePrefs({ ...DEFAULT_PREFS, quietStart: null, quietEnd: null });
    const failing = recorder(500);
    await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: NOON, fetcher: failing.fetcher });
    await kernel.ingest([assessment("5", inHours(24 * 6))]);
    await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: synced, previousErrors: {}, now: NOON, fetcher: failing.fetcher });
    let row = await db.prepare("SELECT status, attempts, last_error FROM notification_outbox").first<{ status: string; attempts: number; last_error: string }>();
    expect(row).toMatchObject({ status: "pending", attempts: 1, last_error: "ntfy returned HTTP 500" });

    // Not due again until the backoff passes.
    await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: new Date(NOON.getTime() + 60_000), fetcher: failing.fetcher });
    expect(failing.sent).toHaveLength(1);

    for (let hour = 1; hour <= 12; hour += 1) {
      await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: new Date(NOON.getTime() + hour * 3_600_000), fetcher: failing.fetcher });
    }
    row = await db.prepare("SELECT status, attempts, last_error FROM notification_outbox").first<{ status: string; attempts: number; last_error: string }>();
    expect(row).toMatchObject({ status: "failed", attempts: 5 });
  });

  it("reminds about an unsubmitted deadline once per threshold", async () => {
    await store.saveChannel("ntfy", { server: "https://ntfy.sh", topic: "unicorn-test-topic-1" });
    await store.savePrefs({ ...DEFAULT_PREFS, quietStart: null, quietEnd: null, remindHours: [24] });
    const { sent, fetcher } = recorder();
    await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: NOON, fetcher });
    expect(sent).toHaveLength(0);

    const dayBefore = new Date(Date.parse(inHours(24 * 10)) - 20 * 3_600_000);
    await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: dayBefore, fetcher });
    await runNotifications({ db, adminToken: ADMIN, timeZone: ZONE, sources: [], previousErrors: {}, now: new Date(dayBefore.getTime() + 3_600_000), fetcher });
    expect(sent).toHaveLength(1);
    expect(sent[0].body.title).toBe("Due in 20 hours");
  });
});

describe("the Notifications page", () => {
  const ORIGIN = "https://unicorn.example";
  let db: D1Database;
  let runtime: PanelRuntime;

  beforeEach(async () => {
    db = await createTestDb();
    runtime = { db, adminToken: ADMIN, timezone: ZONE } as unknown as PanelRuntime;
  });

  async function post(path: string, fields: Record<string, string>) {
    const body = new URLSearchParams({ csrf: await computeCsrfToken(ADMIN), ...fields });
    return handlePanel(new Request(`${ORIGIN}${path}`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" }, body }), runtime);
  }

  it("renders with a VAPID key, saves a channel without echoing its secret, and rejects a private URL", async () => {
    const page = await handlePanel(new Request(`${ORIGIN}/panel/notifications`), runtime);
    expect(page.headers.get("content-security-policy")).toContain("worker-src 'self'");
    const html = await page.text();
    expect(html).toMatch(/data-key="[A-Za-z0-9_-]{87}"/);

    const saved = await post("/panel/notifications/channel", { channel: "discord", action: "save", webhookUrl: "https://discord.com/api/webhooks/123/secret-token-value" });
    expect(saved.headers.get("location")).toContain("saved=channel");
    const after = await (await handlePanel(new Request(`${ORIGIN}/panel/notifications`), runtime)).text();
    expect(after).toContain("webhook saved");
    expect(after).not.toContain("secret-token-value");
    expect(await db.prepare("SELECT ciphertext FROM notification_channels WHERE id = 'discord'").first<{ ciphertext: string }>()).not.toBeNull();

    const rejected = await post("/panel/notifications/channel", { channel: "ntfy", action: "save", server: "https://127.0.0.1:8080", topic: "unicorn-test-topic-1" });
    expect(new URL(rejected.headers.get("location")!).searchParams.get("error")).toContain("must be a public address");
  });

  it("accepts a browser subscription only from a known push service", async () => {
    const keys = { p256dh: "B".repeat(87), auth: "A".repeat(22) };
    const bad = await post("/panel/notifications/push/subscribe", { subscription: JSON.stringify({ endpoint: "https://evil.example/push", keys }) });
    expect(bad.status).toBe(400);
    const good = await post("/panel/notifications/push/subscribe", { subscription: JSON.stringify({ endpoint: "https://fcm.googleapis.com/fcm/send/x", keys }), label: "Chrome on macOS" });
    expect(good.status).toBe(200);
    expect(await new NotificationStore(db, ADMIN).enabledChannels()).toEqual(["webpush"]);
  });

  it("saves the triggers, reminders and quiet hours", async () => {
    await post("/panel/notifications/prefs", { newDeadline: "1", grade: "1", remindHours: "3", quiet: "1", quietStart: "22", quietEnd: "7" });
    expect(await new NotificationStore(db, ADMIN).prefs()).toMatchObject({
      newDeadline: true,
      deadlineChanged: false,
      grade: true,
      notice: false,
      remindHours: [3],
      quietStart: 22,
      quietEnd: 7,
      panelUrl: ORIGIN,
    });
  });
});
