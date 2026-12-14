// The notification step of the cycle (ADR-0055): read what changed since the cursor, compose one
// message, put it in the outbox for every configured channel, and deliver what is due. Enqueue,
// reminder marks and the cursor commit in one batch, so a cycle that dies halfway either did all
// of it or none of it; the outbox's idempotency key makes a rerun a no-op.

import { studentDeadlines } from "../deadline-marks";
import { isHandedIn } from "../panel-kit";
import { D1DoorRepository, JUDGED_CHANGE_THRESHOLD } from "../mcp/door-repository";
import { sendToChannel, type ChannelConfigs, type ChannelId, type NotificationMessage } from "./channels";
import { composeNotification, inQuietHours, landingPath, renderNotification, type ChangeInput, type DeadlineInput, type JudgedChangeInput, type SyncInput } from "./rules";
import { NotificationStore, type NotificationPrefs } from "./store";

export interface NotifySourceResult {
  plugin: string;
  lastError: string | null;
  pulled: number;
  created: number;
}

export interface NotifyInput {
  db: D1Database;
  adminToken: string;
  timeZone: string;
  sources: NotifySourceResult[];
  previousErrors: Record<string, string | null>;
  now: Date;
  fetcher?: typeof fetch;
}

export type NotifyOutcome = {
  status: "off" | "nothing" | "queued";
  lines: number;
  delivered: number;
  failed: number;
  held: boolean; // quiet hours: queued, not sent yet
};

const BATCH_LIMIT = 500;
const OUTBOX_RETENTION_DAYS = 30;
const MARK_RETENTION_DAYS = 60;
// Judged changes older than this are not news. Well inside MARK_RETENTION_DAYS, so a mark always
// outlives the judgment it stops from repeating; it also keeps the first judging of a backlog quiet.
const JUDGED_NEWS_DAYS = 7;

interface ChangeDbRow {
  seq: number;
  type: string;
  source: string;
  item_id: string;
  kind: string;
  title: string;
  before_json: string | null;
  after_json: string | null;
  course: string | null;
  grade: string | null;
}

function parseJson(value: string | null): unknown {
  if (value === null) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export async function runNotifications(input: NotifyInput): Promise<NotifyOutcome> {
  const { db, now } = input;
  const store = new NotificationStore(db, input.adminToken, () => now);
  const [prefs, channels, cursor, maxRow] = await Promise.all([
    store.prefs(),
    store.enabledChannels(),
    store.cursor(),
    db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM changes").first<{ seq: number }>(),
  ]);
  const maxSeq = maxRow?.seq ?? 0;

  // Nothing to send to: keep the cursor at the head, so turning a channel on later does not
  // replay the whole history as one message.
  if (channels.length === 0) {
    if (cursor !== maxSeq) await store.cursorStatement(maxSeq).run();
    return { status: "off", lines: 0, delivered: 0, failed: 0, held: false };
  }
  const from = cursor ?? maxSeq;

  const rows = await db
    .prepare(
      `SELECT c.seq, c.type, c.source, c.item_id, c.kind, c.title, c.before_json, c.after_json, i.course,
              CASE WHEN c.type = 'item.added' AND c.kind = 'grade'
                THEN (SELECT json_extract(f.data_json, '$.grade') FROM facets f WHERE f.source = c.source AND f.item_id = c.item_id AND f.type = 'grade' LIMIT 1)
              END AS grade
       FROM changes c LEFT JOIN items i ON i.source = c.source AND i.item_id = c.item_id
       WHERE c.seq > ?
       ORDER BY c.seq
       LIMIT ${BATCH_LIMIT}`,
    )
    .bind(from)
    .all<ChangeDbRow>();
  const changes: ChangeInput[] = rows.results.map((row) => ({
    seq: row.seq,
    type: row.type,
    source: row.source,
    itemId: row.item_id,
    kind: row.kind,
    title: row.title,
    course: row.course,
    before: parseJson(row.before_json),
    after: row.type === "item.added" && row.kind === "grade" ? row.grade : parseJson(row.after_json),
  }));
  const to = changes.length ? changes[changes.length - 1].seq : from;

  const synced = await new D1DoorRepository(db).upcoming({ days: 30, includeOverdue: false, now }).catch(() => []);
  // What the student hid, marked done, or covered with a habit they kept is not reminded about:
  // the panel and the reminders read the same list.
  const upcoming = await studentDeadlines(db, synced, now)
    .then((view) => view.shown)
    .catch(() => synced);
  const deadlines: DeadlineInput[] = upcoming
    .filter((item) => item.dueAt)
    .map((item) => ({ source: item.source, itemId: item.itemId, kind: item.kind, title: item.title, course: item.course, dueAt: item.dueAt!, handedIn: isHandedIn(item.state) }));
  const marks = new Set(
    (await db.prepare("SELECT key FROM notification_marks").all<{ key: string }>()).results.map((row) => row.key),
  );
  const sync: SyncInput[] = input.sources.map((source) => ({ plugin: source.plugin, error: source.lastError, previousError: input.previousErrors[source.plugin] ?? null }));
  const importedSources = new Set(input.sources.filter((source) => source.pulled > 0 && source.created === source.pulled).map((source) => source.plugin));

  const judgedChanges = prefs.staffChange ? await recentJudgedChanges(db, now) : [];

  const composed = composeNotification({ changes, deadlines, sync, prefs, marks, importedSources, judgedChanges, now, timeZone: input.timeZone });
  const statements: D1PreparedStatement[] = [];
  const at = now.toISOString();
  if (composed.lines.length > 0) {
    const rendered = renderNotification(composed.lines);
    const url = prefs.panelUrl ? new URL(landingPath(composed.lines), prefs.panelUrl).toString() : null;
    // The marks are part of the key: a post judged again says the same words in a cycle with no
    // new changes, and is still a new message.
    const key = await shortHash(`${from}-${to}\n${composed.marks.join("\n")}\n${rendered.title}\n${rendered.body}`);
    for (const channel of channels) {
      statements.push(
        db
          .prepare(
            `INSERT INTO notification_outbox (id, channel, title, body, url, next_attempt_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
          )
          .bind(`${key}:${channel}`, channel, rendered.title, rendered.body, url, at, at),
      );
    }
  }
  for (const mark of composed.marks) {
    statements.push(db.prepare("INSERT INTO notification_marks (key, created_at) VALUES (?, ?) ON CONFLICT (key) DO NOTHING").bind(mark, at));
  }
  if (to !== cursor) statements.push(store.cursorStatement(to));
  if (statements.length) await db.batch(statements);

  const held = inQuietHours(prefs, now, input.timeZone);
  const delivery = held ? { delivered: 0, failed: 0 } : await deliverOutbox(db, store, prefs, now, input.fetcher);

  await db.batch([
    db.prepare("DELETE FROM notification_outbox WHERE created_at < ? AND status != 'pending'").bind(daysAgo(now, OUTBOX_RETENTION_DAYS)),
    db.prepare("DELETE FROM notification_marks WHERE created_at < ?").bind(daysAgo(now, MARK_RETENTION_DAYS)),
  ]);

  return { status: composed.lines.length ? "queued" : "nothing", lines: composed.lines.length, held, ...delivery };
}

// Perception runs after the cycle (its own alarm step), so a post judged now is told in the next
// cycle's message. A database without migration 0026 has no judgments.
async function recentJudgedChanges(db: D1Database, now: Date): Promise<JudgedChangeInput[]> {
  try {
    const rows = await db
      .prepare(
        `SELECT a.source, a.item_id, a.observed_at, i.title, i.course
         FROM annotations a JOIN items i ON i.source = a.source AND i.item_id = a.item_id
         WHERE a.question = 'requirement_change' AND a.answer = 'changed' AND a.judge != 'student'
           AND a.probability >= ? AND a.observed_at >= ? AND i.archived_at IS NULL
           -- Already told (judgedChangeKey): skipped here, so the limit never fills with old news.
           AND NOT EXISTS (SELECT 1 FROM notification_marks m WHERE m.key = 'changed:' || a.source || ':' || a.item_id || ':' || a.observed_at)
         ORDER BY a.observed_at
         LIMIT 20`,
      )
      .bind(JUDGED_CHANGE_THRESHOLD, daysAgo(now, JUDGED_NEWS_DAYS))
      .all<{ source: string; item_id: string; observed_at: string; title: string; course: string | null }>();
    return rows.results.map((row) => ({ source: row.source, itemId: row.item_id, title: row.title, course: row.course, observedAt: row.observed_at }));
  } catch (error) {
    if (error instanceof Error && /no such table: annotations/i.test(error.message)) return [];
    throw error;
  }
}

function daysAgo(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString();
}

async function shortHash(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...digest.slice(0, 12)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// --- delivery -------------------------------------------------------------------------------------

const BACKOFF_MINUTES = [5, 15, 60, 240];
const MAX_ATTEMPTS = BACKOFF_MINUTES.length + 1;
// A row being sent is leased forward so an overlapping cycle (the hourly alarm and a "Sync now")
// skips it. If the process dies mid-send the lease lapses and the row is due again.
const LEASE_MS = 5 * 60_000;

interface OutboxRow {
  id: string;
  channel: ChannelId;
  title: string;
  body: string;
  url: string | null;
  attempts: number;
  next_attempt_at: string;
}

export async function deliverOutbox(
  db: D1Database,
  store: NotificationStore,
  prefs: NotificationPrefs,
  now: Date,
  fetcher?: typeof fetch,
): Promise<{ delivered: number; failed: number }> {
  const due = await db
    .prepare("SELECT id, channel, title, body, url, attempts, next_attempt_at FROM notification_outbox WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY created_at LIMIT 50")
    .bind(now.toISOString())
    .all<OutboxRow>();
  if (due.results.length === 0) return { delivered: 0, failed: 0 };

  const context = await sendContext(store, prefs, fetcher);
  const result = { delivered: 0, failed: 0 };
  const lease = new Date(now.getTime() + LEASE_MS).toISOString();
  for (const row of due.results) {
    const claimed = await db
      .prepare("UPDATE notification_outbox SET next_attempt_at = ? WHERE id = ? AND status = 'pending' AND next_attempt_at = ?")
      .bind(lease, row.id, row.next_attempt_at)
      .run();
    if (claimed.meta.changes !== 1) continue;
    try {
      await sendToChannel(row.channel, context.configs, { title: row.title, body: row.body, url: row.url }, context);
      await db.prepare("UPDATE notification_outbox SET status = 'sent', sent_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?").bind(now.toISOString(), row.id).run();
      result.delivered += 1;
    } catch (error) {
      const attempts = row.attempts + 1;
      const message = (error instanceof Error ? error.message : "send_failed").slice(0, 200);
      // A channel removed after the message was queued will never succeed; park it at once.
      const final = message === "not_configured" || attempts >= MAX_ATTEMPTS;
      const next = new Date(now.getTime() + (BACKOFF_MINUTES[attempts - 1] ?? 240) * 60_000).toISOString();
      await db
        .prepare("UPDATE notification_outbox SET status = ?, attempts = ?, last_error = ?, next_attempt_at = ? WHERE id = ?")
        .bind(final ? "failed" : "pending", attempts, message, next, row.id)
        .run();
      if (final) result.failed += 1;
    }
  }
  return result;
}

export async function sendContext(store: NotificationStore, prefs: NotificationPrefs, fetcher?: typeof fetch) {
  const [{ configs }, subscriptions, vapid] = await Promise.all([store.configs(), store.subscriptions(), store.loadVapid()]);
  return {
    configs: configs as ChannelConfigs,
    fetcher,
    subscriptions,
    vapid: vapid ?? undefined,
    onSubscriptionGone: (endpoint: string) => store.removeSubscription(endpoint),
    onSubscriptionOk: (endpoint: string) => store.touchSubscription(endpoint),
    prefs,
  };
}

// "Send a test" on the panel: straight to one channel, bypassing the outbox and quiet hours, so
// the user sees right away whether the settings work.
export async function sendTest(store: NotificationStore, channel: ChannelId, panelUrl: string | null, fetcher?: typeof fetch): Promise<void> {
  const prefs = await store.prefs();
  const context = await sendContext(store, prefs, fetcher);
  const message: NotificationMessage = {
    title: "unicorn test",
    body: "Notifications work. You'll hear about new and moved deadlines, grades, staff posts and reminders here.",
    url: panelUrl ? new URL("/panel/notifications", panelUrl).toString() : null,
  };
  await sendToChannel(channel, context.configs, message, context);
}

// ADR-0063: a message that cannot wait for the next cycle, such as an agent's reply to a note.
// It goes through the outbox like every other message (one row per channel, the same retries), is
// held during quiet hours, and is otherwise delivered now. `key` makes a repeat a no-op.
export async function notifyNow(input: {
  db: D1Database;
  adminToken: string;
  timeZone: string;
  now: Date;
  key: string;
  message: { title: string; body: string; path: string };
  fetcher?: typeof fetch;
}): Promise<"off" | "held" | "sent"> {
  const { db, now } = input;
  const store = new NotificationStore(db, input.adminToken, () => now);
  const [prefs, channels] = await Promise.all([store.prefs(), store.enabledChannels()]);
  if (!prefs.agentNote || channels.length === 0) return "off";
  const at = now.toISOString();
  const url = prefs.panelUrl ? new URL(input.message.path, prefs.panelUrl).toString() : null;
  await db.batch(
    channels.map((channel) =>
      db
        .prepare(
          `INSERT INTO notification_outbox (id, channel, title, body, url, next_attempt_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
        )
        .bind(`${input.key}:${channel}`, channel, input.message.title, input.message.body, url, at, at),
    ),
  );
  if (inQuietHours(prefs, now, input.timeZone)) return "held";
  await deliverOutbox(db, store, prefs, now, input.fetcher);
  return "sent";
}
