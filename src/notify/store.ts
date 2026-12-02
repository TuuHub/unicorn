// Where notification state lives (ADR-0055): preferences in `settings` (key 'notifications'),
// channel secrets encrypted in `notification_channels`, browser subscriptions in
// `push_subscriptions`, the cursor over `changes` in `settings` (key 'notify_cursor').

import { decryptFields, encryptFields } from "../sources";
import type { ChannelConfigs, ChannelId, SecretChannelId } from "./channels";
import { generateVapidKeys, type PushSubscriptionRecord, type VapidKeys } from "./webpush";

export const REMIND_HOURS = [72, 48, 24, 3] as const;
export type RemindHour = (typeof REMIND_HOURS)[number];

export interface NotificationPrefs {
  newDeadline: boolean; // an assessment or task with a due date appears
  deadlineChanged: boolean; // a due date moves
  grade: boolean; // a grade is released or changes
  notice: boolean; // teaching staff post
  syncProblem: boolean; // a source stops syncing (sign-in expired, token revoked)
  remindHours: RemindHour[]; // reminders before an unsubmitted deadline
  // Quiet hours in the user's timezone; messages wait in the outbox until they end. null = off.
  quietStart: number | null;
  quietEnd: number | null;
  // The panel's origin, captured when the user saves this page, so messages can link back.
  panelUrl: string | null;
}

export const DEFAULT_PREFS: NotificationPrefs = {
  newDeadline: true,
  deadlineChanged: true,
  grade: true,
  notice: true,
  syncProblem: true,
  remindHours: [48, 24],
  quietStart: 23,
  quietEnd: 8,
  panelUrl: null,
};

function hour(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 23 ? value : null;
}

export function parsePrefs(value: unknown): NotificationPrefs {
  const input = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const bool = (key: keyof NotificationPrefs) => (typeof input[key] === "boolean" ? (input[key] as boolean) : (DEFAULT_PREFS[key] as boolean));
  const remind = Array.isArray(input.remindHours)
    ? (REMIND_HOURS.filter((entry) => (input.remindHours as unknown[]).includes(entry)) as RemindHour[])
    : [...DEFAULT_PREFS.remindHours];
  const quietStart = "quietStart" in input ? hour(input.quietStart) : DEFAULT_PREFS.quietStart;
  const quietEnd = "quietEnd" in input ? hour(input.quietEnd) : DEFAULT_PREFS.quietEnd;
  return {
    newDeadline: bool("newDeadline"),
    deadlineChanged: bool("deadlineChanged"),
    grade: bool("grade"),
    notice: bool("notice"),
    syncProblem: bool("syncProblem"),
    remindHours: remind,
    // Quiet hours are a pair or nothing.
    quietStart: quietStart !== null && quietEnd !== null && quietStart !== quietEnd ? quietStart : null,
    quietEnd: quietStart !== null && quietEnd !== null && quietStart !== quietEnd ? quietEnd : null,
    panelUrl: typeof input.panelUrl === "string" && /^https?:\/\//.test(input.panelUrl) ? input.panelUrl : null,
  };
}

export interface ChannelSummary {
  id: ChannelId;
  configured: boolean;
  // A non-secret hint for the panel: the ntfy topic, the Telegram chat, the email recipient.
  hint: string | null;
  invalid?: boolean; // a row that no longer decrypts (ADMIN_TOKEN rotated)
}

const SECRET_CHANNELS: SecretChannelId[] = ["ntfy", "telegram", "discord", "email"];
const VAPID_ROW = "webpush-vapid";

export class NotificationStore {
  constructor(
    private readonly db: D1Database,
    private readonly adminToken: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async prefs(): Promise<NotificationPrefs> {
    const row = await this.db.prepare("SELECT value_json FROM settings WHERE key = 'notifications'").first<{ value_json: string }>();
    return parsePrefs(row ? JSON.parse(row.value_json) : null);
  }

  async savePrefs(prefs: NotificationPrefs): Promise<void> {
    await this.putSetting("notifications", parsePrefs(prefs));
  }

  async cursor(): Promise<number | null> {
    const row = await this.db.prepare("SELECT value_json FROM settings WHERE key = 'notify_cursor'").first<{ value_json: string }>();
    if (!row) return null;
    const value = JSON.parse(row.value_json);
    return typeof value === "number" ? value : null;
  }

  cursorStatement(seq: number): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES ('notify_cursor', ?, ?)
         ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .bind(JSON.stringify(seq), this.now().toISOString());
  }

  private async putSetting(key: string, value: unknown): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .bind(key, JSON.stringify(value), this.now().toISOString())
      .run();
  }

  // --- channels -------------------------------------------------------------------------------

  async configs(): Promise<{ configs: ChannelConfigs; invalid: SecretChannelId[] }> {
    const rows = await this.db.prepare("SELECT id, ciphertext, iv FROM notification_channels").all<{ id: string; ciphertext: string; iv: string }>();
    const configs: ChannelConfigs = {};
    const invalid: SecretChannelId[] = [];
    for (const row of rows.results) {
      if (!(SECRET_CHANNELS as string[]).includes(row.id)) continue;
      const fields = await decryptFields(row, this.adminToken);
      if (!fields) {
        invalid.push(row.id as SecretChannelId);
        continue;
      }
      (configs as Record<string, unknown>)[row.id] = fields;
    }
    return { configs, invalid };
  }

  async saveChannel<K extends SecretChannelId>(id: K, config: NonNullable<ChannelConfigs[K]>): Promise<void> {
    await this.putEncrypted(id, config as unknown as Record<string, string>);
  }

  async deleteChannel(id: SecretChannelId): Promise<void> {
    await this.db.prepare("DELETE FROM notification_channels WHERE id = ?").bind(id).run();
  }

  private async putEncrypted(id: string, fields: Record<string, string>): Promise<void> {
    const encrypted = await encryptFields(fields, this.adminToken);
    await this.db
      .prepare(
        `INSERT INTO notification_channels (id, ciphertext, iv, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, updated_at = excluded.updated_at`,
      )
      .bind(id, encrypted.ciphertext, encrypted.iv, this.now().toISOString())
      .run();
  }

  async summaries(): Promise<ChannelSummary[]> {
    const [{ configs, invalid }, subscriptions] = await Promise.all([this.configs(), this.subscriptions()]);
    const mask = (value: string) => (value.length > 6 ? `${value.slice(0, 3)}…${value.slice(-3)}` : value);
    return [
      { id: "webpush", configured: subscriptions.length > 0, hint: subscriptions.length ? `${subscriptions.length} browser${subscriptions.length === 1 ? "" : "s"}` : null },
      { id: "ntfy", configured: Boolean(configs.ntfy), hint: configs.ntfy ? `${new URL(configs.ntfy.server).host}/${configs.ntfy.topic}` : null, invalid: invalid.includes("ntfy") },
      { id: "telegram", configured: Boolean(configs.telegram), hint: configs.telegram ? `chat ${mask(configs.telegram.chatId)}` : null, invalid: invalid.includes("telegram") },
      { id: "discord", configured: Boolean(configs.discord), hint: configs.discord ? "webhook saved" : null, invalid: invalid.includes("discord") },
      { id: "email", configured: Boolean(configs.email), hint: configs.email ? configs.email.to : null, invalid: invalid.includes("email") },
    ];
  }

  async enabledChannels(): Promise<ChannelId[]> {
    return (await this.summaries()).filter((summary) => summary.configured).map((summary) => summary.id);
  }

  // --- web push -------------------------------------------------------------------------------

  // Generated on first use and kept: browsers bind a subscription to this public key, so
  // changing it would silently orphan every subscription.
  async vapid(subject: string): Promise<VapidKeys> {
    const existing = await this.loadVapid();
    if (existing) return existing;
    const keys = await generateVapidKeys(subject);
    await this.putEncrypted(VAPID_ROW, keys as unknown as Record<string, string>);
    return keys;
  }

  async loadVapid(): Promise<VapidKeys | null> {
    const row = await this.db.prepare("SELECT ciphertext, iv FROM notification_channels WHERE id = ?").bind(VAPID_ROW).first<{ ciphertext: string; iv: string }>();
    if (!row) return null;
    const fields = await decryptFields(row, this.adminToken);
    return fields?.publicKey && fields.privateKey ? { publicKey: fields.publicKey, privateKey: fields.privateKey, subject: fields.subject ?? "mailto:unicorn@invalid" } : null;
  }

  async subscriptions(): Promise<Array<PushSubscriptionRecord & { label: string | null; createdAt: string }>> {
    const rows = await this.db
      .prepare("SELECT endpoint, p256dh, auth, label, created_at FROM push_subscriptions ORDER BY created_at")
      .all<{ endpoint: string; p256dh: string; auth: string; label: string | null; created_at: string }>();
    return rows.results.map((row) => ({ endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth, label: row.label, createdAt: row.created_at }));
  }

  async addSubscription(subscription: PushSubscriptionRecord, label: string | null): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label`,
      )
      .bind(subscription.endpoint, subscription.p256dh, subscription.auth, label, this.now().toISOString())
      .run();
  }

  async removeSubscription(endpoint: string): Promise<void> {
    await this.db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(endpoint).run();
  }

  async touchSubscription(endpoint: string): Promise<void> {
    await this.db.prepare("UPDATE push_subscriptions SET last_ok_at = ? WHERE endpoint = ?").bind(this.now().toISOString(), endpoint).run();
  }
}
